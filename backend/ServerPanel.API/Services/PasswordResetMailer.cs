using System.Collections.Concurrent;
using System.Net;
using System.Net.Mail;
using System.Threading.Channels;
using Microsoft.EntityFrameworkCore;
using ServerPanel.API.Data;

namespace ServerPanel.API.Services;

public sealed class EmailOptions
{
    public string? Host { get; set; }
    /// <summary>587 with STARTTLS. Implicit TLS (465) is not supported.</summary>
    public int Port { get; set; } = 587;
    public bool Tls { get; set; } = true;
    public string? User { get; set; }
    public string? Password { get; set; }
    public string? From { get; set; }
    /// <summary>The panel's public address. The link never comes from the request, which the sender could forge.</summary>
    public string? PanelUrl { get; set; }
    public bool Enabled => !string.IsNullOrWhiteSpace(Host) && !string.IsNullOrWhiteSpace(From) && !string.IsNullOrWhiteSpace(PanelUrl);
}

public interface IMailTransport
{
    Task SendAsync(string recipient, string subject, string body, CancellationToken token);
}

public sealed class SmtpMailTransport(EmailOptions options) : IMailTransport
{
    public async Task SendAsync(string recipient, string subject, string body, CancellationToken token)
    {
        // SendMailAsync ignores SmtpClient.Timeout: without this a stuck mail server would hold the queue forever.
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(token);
        limit.CancelAfter(TimeSpan.FromSeconds(30));
        using var client = new SmtpClient(options.Host, options.Port) { EnableSsl = options.Tls };
        if (!string.IsNullOrEmpty(options.User)) client.Credentials = new NetworkCredential(options.User, options.Password);
        using var message = new MailMessage(options.From!, recipient, subject, body);
        await client.SendMailAsync(message, limit.Token);
    }
}

/// <summary>
/// Sends "forgot my password" messages after the request was already answered, so neither the answer nor its timing
/// tells whether an address has an account.
/// </summary>
public sealed class PasswordResetMailer(EmailOptions options, IMailTransport transport, IServiceScopeFactory scopes,
    ILogger<PasswordResetMailer> logger) : BackgroundService
{
    private static readonly TimeSpan PerAccount = TimeSpan.FromMinutes(5);
    private readonly Channel<string> _queue = Channel.CreateBounded<string>(new BoundedChannelOptions(100)
    { FullMode = BoundedChannelFullMode.DropWrite });
    private readonly ConcurrentDictionary<Guid, DateTime> _sent = new();

    public bool Enabled => options.Enabled;

    public void Request(string email)
    {
        if (Enabled) _queue.Writer.TryWrite(email);
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        await foreach (var email in _queue.Reader.ReadAllAsync(stoppingToken))
        {
            try { await SendAsync(email, stoppingToken); }
            catch (Exception error) when (error is not OperationCanceledException || !stoppingToken.IsCancellationRequested)
            {
                logger.LogWarning("Could not send a password reset message ({ErrorType}).", error.GetType().Name);
            }
        }
    }

    private async Task SendAsync(string email, CancellationToken token)
    {
        await using var scope = scopes.CreateAsyncScope();
        var user = await scope.ServiceProvider.GetRequiredService<PanelDbContext>().Users.AsNoTracking()
            .SingleOrDefaultAsync(row => row.Email == email && row.IsActive, token);
        if (user is null || (_sent.TryGetValue(user.Id, out var last) && DateTime.UtcNow - last < PerAccount)) return;
        _sent[user.Id] = DateTime.UtcNow;
        var link = scope.ServiceProvider.GetRequiredService<AccountAccess>().CreatePasswordLink(user, AccountAccess.EmailLinkLife);
        // In the fragment, the token is not sent to the web server and stays out of its logs.
        var address = $"{options.PanelUrl!.TrimEnd('/')}/reset-password#{link.Token}";
        await transport.SendAsync(user.Email, "ArcadeNode: nova senha / new password",
            $"Olá, {user.Username}.\n\nPara criar uma nova senha, abra o link abaixo em até 1 hora:\n{address}\n\n" +
            "Se não foi você que pediu, ignore esta mensagem: nada muda.\n\n---\n\n" +
            $"Hello, {user.Username}.\n\nTo set a new password, open the link above within 1 hour.\n" +
            "If you did not ask for it, ignore this message: nothing changes.\n", token);
    }
}
