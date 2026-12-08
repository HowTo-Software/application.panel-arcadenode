using ServerPanel.API.Data;
using ServerPanel.API.Models;
using System.Diagnostics;
using System.Security.Claims;
using ServerPanel.API.Diagnostics;
using ServerPanel.API.Security.ApiKeys;

namespace ServerPanel.API.Middleware;

/// <summary>
/// Records mutating HTTP requests (POST, PUT, PATCH, DELETE) to the AuditLog table
/// so administrators have a trail of who changed what and when. Read requests and
/// request/response bodies are intentionally not persisted (bodies may contain
/// credentials). Audit failures never interrupt the request.
/// </summary>
public class AuditLogMiddleware
{
    private readonly RequestDelegate _next;
    private readonly IServiceScopeFactory _scopes;
    private readonly ILogger<AuditLogMiddleware> _logger;

    public AuditLogMiddleware(RequestDelegate next, ILogger<AuditLogMiddleware> logger, IServiceScopeFactory scopes)
    {
        _next = next;
        _logger = logger;
        _scopes = scopes;
    }

    public async Task InvokeAsync(HttpContext context)
    {
        // Reads made with an API key are recorded too: a key can read data without anyone being signed in.
        if (!IsAuditableMethod(context.Request.Method) && !ApiKeyDefaults.IsApiKey(context.User))
        {
            await _next(context);
            return;
        }

        var stopwatch = Stopwatch.StartNew();
        try
        {
            await _next(context);
        }
        catch (Exception ex)
        {
            context.Items["AuditStatus"] = ApiExceptionHandler.Describe(ex).Status;
            throw;
        }
        finally
        {
            stopwatch.Stop();
            await WriteAuditLogAsync(context, stopwatch.ElapsedMilliseconds);
        }
    }

    private static bool IsAuditableMethod(string method) =>
        HttpMethods.IsPost(method) ||
        HttpMethods.IsPut(method) ||
        HttpMethods.IsPatch(method) ||
        HttpMethods.IsDelete(method);

    private async Task WriteAuditLogAsync(HttpContext context, long durationMs)
    {
        try
        {
            await using var scope = _scopes.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<PanelDbContext>();

            Guid? userId = null;
            if (Guid.TryParse(context.User.FindFirst(ClaimTypes.NameIdentifier)?.Value, out var parsed))
            {
                userId = parsed;
            }

            userId ??= context.Items["AuditUserId"] as Guid?;
            db.AuditLogs.Add(new AuditLog
            {
                Timestamp = DateTime.UtcNow,
                UserId = userId,
                Username = Truncate(AuditName(context), 100),
                Method = context.Request.Method,
                Path = Truncate(context.Request.Path.Value ?? string.Empty, 2048),
                StatusCode = context.Items["AuditStatus"] as int? ?? context.Response.StatusCode,
                IpAddress = context.Connection.RemoteIpAddress?.ToString(),
                UserAgent = Truncate(context.Request.Headers.UserAgent.ToString(), 512),
                ServerId = ServerIdOf(context.Request.Path.Value),
                DurationMs = durationMs
            });

            await db.SaveChangesAsync();
        }
        catch (Exception ex)
        {
            DiagnosticLog.Write(_logger, DiagnosticPoints.AuditWrite, ex);
        }
    }

    /// <summary>Requests made with an API key are recorded with the key's public identifier, so they can be told apart from a session.</summary>
    private static string AuditName(HttpContext context)
    {
        var name = context.User.FindFirst(ClaimTypes.Name)?.Value ?? context.Items["AuditUsername"] as string ?? string.Empty;
        return context.User.FindFirst("api_key_identifier")?.Value is { Length: > 0 } key ? $"{name} [key:{key}]" : name;
    }

    /// <summary>Reads the server id from <c>/api/servers/{id}/...</c> (or the same path under another prefix).</summary>
    internal static Guid? ServerIdOf(string? path)
    {
        if (path is null) return null;
        var parts = path.Split('/', StringSplitOptions.RemoveEmptyEntries);
        var at = Array.FindIndex(parts, part => part.Equals("servers", StringComparison.OrdinalIgnoreCase));
        return at >= 0 && at + 1 < parts.Length && Guid.TryParse(parts[at + 1], out var id) ? id : null;
    }

    private static string Truncate(string value, int maxLength) =>
        value.Length <= maxLength ? value : value[..maxLength];
}

/// <summary>
/// Extension method to register the audit logging middleware in the pipeline.
/// </summary>
public static class AuditLogMiddlewareExtensions
{
    public static IApplicationBuilder UseAuditLogging(this IApplicationBuilder builder)
    {
        return builder.UseMiddleware<AuditLogMiddleware>();
    }
}
