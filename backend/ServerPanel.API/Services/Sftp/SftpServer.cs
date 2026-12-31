using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;
using System.Security.Claims;
using System.Security.Cryptography;
using Microsoft.DevTunnels.Ssh;
using Microsoft.DevTunnels.Ssh.Events;
using Microsoft.DevTunnels.Ssh.Messages;
using Microsoft.EntityFrameworkCore;
using ServerPanel.API.Data;
using ServerPanel.API.Security;

namespace ServerPanel.API.Services.Sftp;

public sealed class SftpOptions
{
    public bool Enabled { get; set; }
    public int Port { get; set; } = 2022;
    /// <summary>What people type into their SFTP program. Empty shows the panel's own host name.</summary>
    public string? PublicHost { get; set; }
    public int? PublicPort { get; set; }
    public string? HostKeyPath { get; set; }
}

/// <summary>
/// The panel's SFTP server. The user name is <c>account.serverIdentifier</c> and the password is the panel password.
/// Only the "sftp" subsystem exists: no shell, no commands and no port forwarding.
/// </summary>
public sealed class SftpServer(SftpOptions options, IServiceScopeFactory scopes, NodeFileClient nodes, ILogger<SftpServer> logger)
    : BackgroundService
{
    private const int MaxConnections = 100;
    private const int MaxPerAddress = 10;
    private static readonly TimeSpan SignInTime = TimeSpan.FromSeconds(60);
    private static readonly TimeSpan IdleTime = TimeSpan.FromMinutes(20);
    private readonly ConcurrentDictionary<IPAddress, int> _addresses = new();
    private int _connections;

    /// <summary>The port in use, once listening. Tests start the server on port 0.</summary>
    public int BoundPort { get; private set; }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        if (!options.Enabled) return;
        TcpListener listener;
        IKeyPairHolder key;
        try
        {
            key = new IKeyPairHolder(LoadHostKey());
            listener = new TcpListener(IPAddress.Any, options.Port);
            listener.Start();
        }
        catch (Exception error) when (error is IOException or SocketException or UnauthorizedAccessException or CryptographicException)
        {
            // SFTP is optional: the panel keeps running without it.
            logger.LogError(error, "SFTP could not start on port {Port}.", options.Port);
            return;
        }
        BoundPort = ((IPEndPoint)listener.LocalEndpoint).Port;
        logger.LogInformation("SFTP listening on port {Port}.", BoundPort);
        try
        {
            while (!stoppingToken.IsCancellationRequested)
            {
                var client = await listener.AcceptTcpClientAsync(stoppingToken);
                var address = (client.Client.RemoteEndPoint as IPEndPoint)?.Address ?? IPAddress.None;
                if (Volatile.Read(ref _connections) >= MaxConnections || _addresses.GetValueOrDefault(address) >= MaxPerAddress)
                {
                    client.Dispose();
                    continue;
                }
                Interlocked.Increment(ref _connections);
                _addresses.AddOrUpdate(address, 1, (_, count) => count + 1);
                _ = ServeAsync(client, address, key, stoppingToken);
            }
        }
        catch (OperationCanceledException)
        {
            logger.LogDebug("SFTP listener accept loop canceled.");
        }
        finally
        {
            listener.Stop();
            listener.Dispose();
        }
    }

    private sealed record IKeyPairHolder(Microsoft.DevTunnels.Ssh.Algorithms.IKeyPair Key);

    private async Task ServeAsync(TcpClient client, IPAddress address, IKeyPairHolder key, CancellationToken stoppingToken)
    {
        using var lifetime = CancellationTokenSource.CreateLinkedTokenSource(stoppingToken);
        lifetime.CancelAfter(SignInTime);
        SftpIdentity? identity = null;
        var attempts = 0;
        try
        {
            using var _ = client;
            using var session = new SshServerSession(SshSessionConfiguration.Default, new System.Diagnostics.TraceSource("sftp"))
            {
                Credentials = new SshServerCredentials(key.Key)
            };
            session.Authenticating += (_, e) => e.AuthenticationTask = AuthenticateAsync(e);

            async Task<ClaimsPrincipal?> AuthenticateAsync(SshAuthenticatingEventArgs request)
            {
                if (request.AuthenticationType != SshAuthenticationType.ClientPassword || ++attempts > 4) return null;
                identity = await SignInAsync(request.Username ?? "", request.Password ?? "", address.ToString(), lifetime.Token);
                return identity is null ? null : new ClaimsPrincipal(new ClaimsIdentity("sftp"));
            }

            // Subscribed before the channel opens: a client may send its subsystem request right away.
            // The stream is created before the request is accepted, so the first packet after it is not lost.
            var requested = new TaskCompletionSource<SshStream>(TaskCreationOptions.RunContinuationsAsynchronously);
            session.ChannelOpening += (_, opening) =>
            {
                var opened = opening.Channel;
                opened.Request += (_, e) =>
                {
                    e.IsAuthorized = identity is not null && !requested.Task.IsCompleted && e.RequestType == "subsystem" &&
                        e.Request.ConvertTo<SubsystemRequest>().Name == "sftp" && requested.TrySetResult(new SshStream(opened));
                };
            };

            await session.ConnectAsync(client.GetStream(), lifetime.Token);
            using var channel = await session.AcceptChannelAsync(lifetime.Token);
            if (identity is null) return;

            using var stream = await requested.Task.WaitAsync(lifetime.Token);
            lifetime.CancelAfter(IdleTime);
            var files = new NodeSftpFiles(scopes, nodes, identity);
            await new SftpSubsystem(new IdleStream(stream, () => lifetime.CancelAfter(IdleTime)), files, logger).RunAsync(lifetime.Token);
            await channel.CloseAsync(CancellationToken.None);
        }
        catch (OperationCanceledException error) { logger.LogDebug(error, "SFTP connection ended."); }
        catch (SocketException error) { logger.LogDebug(error, "SFTP connection ended."); }
        catch (ObjectDisposedException error) { logger.LogDebug(error, "SFTP connection ended."); }
        catch (SshConnectionException error) { logger.LogDebug(error, "SFTP connection ended."); }
        finally
        {
            Interlocked.Decrement(ref _connections);
            if (_addresses.AddOrUpdate(address, 0, (_, count) => count - 1) <= 0)
                ((ICollection<KeyValuePair<IPAddress, int>>)_addresses).Remove(new(address, 0));
        }
    }

    private async Task<SftpIdentity?> SignInAsync(string login, string password, string address, CancellationToken token)
    {
        var dot = login.LastIndexOf('.');
        if (dot <= 0 || dot == login.Length - 1 || password.Length == 0) return null;
        try
        {
            await using var scope = scopes.CreateAsyncScope();
            var user = await scope.ServiceProvider.GetRequiredService<IAuthService>()
                .VerifyPasswordAsync(login[..dot], password, address);
            if (user is null) return null;
            var db = scope.ServiceProvider.GetRequiredService<PanelDbContext>();
            var identifier = login[(dot + 1)..];
            var server = await db.Servers.AsNoTracking().Where(row => row.Identifier == identifier)
                .Select(row => new { row.Id, row.OwnerId }).SingleOrDefaultAsync(token);
            if (server is null) return null;
            var actor = new ClaimsPrincipal(new ClaimsIdentity(
                [new Claim(ClaimTypes.NameIdentifier, user.Id.ToString()), new Claim(ClaimTypes.Role, user.Role.ToString())], "sftp"));
            var access = await scope.ServiceProvider.GetRequiredService<ServerAccess>().ResolveAsync(actor, server.Id, server.OwnerId, token);
            if (!ServerAccess.Allows(access, Models.ServerPermission.FileList)) return null;
            return new SftpIdentity(user.Id, user.Username, user.SecurityStamp.ToString(), server.Id, address);
        }
        catch (Exception error) when (error is not OperationCanceledException)
        {
            logger.LogWarning(error, "SFTP sign-in failed.");
            return null;
        }
    }

    private Microsoft.DevTunnels.Ssh.Algorithms.IKeyPair LoadHostKey()
    {
        var path = options.HostKeyPath;
        var rsa = RSA.Create(3072);
        if (string.IsNullOrWhiteSpace(path))
        {
            logger.LogWarning("SFTP has no place to keep its host key: clients will see a new key after every restart.");
        }
        else if (File.Exists(path)) rsa.ImportFromPem(File.ReadAllText(path));
        else
        {
            var settings = new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write };
            if (!OperatingSystem.IsWindows()) settings.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
            using var writer = new StreamWriter(new FileStream(path, settings));
            writer.Write(rsa.ExportRSAPrivateKeyPem());
        }
        return new Microsoft.DevTunnels.Ssh.Algorithms.Rsa.KeyPair(rsa);
    }

    /// <summary>Reports every request the client sends, so only idle connections are closed.</summary>
    private sealed class IdleStream(Stream inner, Action activity) : Stream
    {
        public override bool CanRead => true;
        public override bool CanWrite => true;
        public override bool CanSeek => false;
        public override long Length => throw new NotSupportedException();
        public override long Position { get => throw new NotSupportedException(); set => throw new NotSupportedException(); }
        public override void Flush() => inner.Flush();
        public override Task FlushAsync(CancellationToken token) => inner.FlushAsync(token);
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override int Read(byte[] buffer, int offset, int count) => inner.Read(buffer, offset, count);
        public override void Write(byte[] buffer, int offset, int count) => inner.Write(buffer, offset, count);
        public override async ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken token = default)
        {
            var count = await inner.ReadAsync(buffer, token);
            if (count > 0) activity();
            return count;
        }
        public override ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken token = default) => inner.WriteAsync(buffer, token);
    }

    private sealed class SubsystemRequest : ChannelRequestMessage
    {
        public string Name { get; private set; } = "";

        protected override void OnRead(ref Microsoft.DevTunnels.Ssh.IO.SshDataReader reader)
        {
            base.OnRead(ref reader);
            Name = reader.ReadString(System.Text.Encoding.UTF8);
        }
    }
}
