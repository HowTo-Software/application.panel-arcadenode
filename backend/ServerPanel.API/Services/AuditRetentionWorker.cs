using Microsoft.EntityFrameworkCore;
using ServerPanel.API.Data;

namespace ServerPanel.API.Services;

/// <summary>Deletes audit rows older than the configured retention, once a day and in small batches.</summary>
public sealed class AuditRetentionWorker(IServiceScopeFactory scopes, PanelSettings settings, ILogger<AuditRetentionWorker> logger) : BackgroundService
{
    private const int Batch = 5000;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        // A short delay lets the application finish starting before the first pass.
        try { await Task.Delay(TimeSpan.FromMinutes(2), stoppingToken); } catch (OperationCanceledException) { return; }
        while (!stoppingToken.IsCancellationRequested)
        {
            try { await PurgeAsync(stoppingToken); }
            catch (Exception error) when (error is not OperationCanceledException)
            {
                logger.LogWarning("Audit retention pass failed ({ErrorType}).", error.GetType().Name);
            }
            try { await Task.Delay(TimeSpan.FromHours(24), stoppingToken); } catch (OperationCanceledException) { return; }
        }
    }

    public async Task<int> PurgeAsync(CancellationToken token)
    {
        var days = await settings.GetAsync(PanelSettings.AuditRetentionDays, token);
        var cutoff = DateTime.UtcNow.AddDays(-days);
        var total = 0;
        while (true)
        {
            await using var scope = scopes.CreateAsyncScope();
            var db = scope.ServiceProvider.GetRequiredService<PanelDbContext>();
            var ids = await db.AuditLogs.Where(log => log.Timestamp < cutoff).OrderBy(log => log.Timestamp).Select(log => log.Id).Take(Batch).ToListAsync(token);
            if (ids.Count == 0) return total;
            total += await db.AuditLogs.Where(log => ids.Contains(log.Id)).ExecuteDeleteAsync(token);
            if (ids.Count < Batch) return total;
        }
    }
}
