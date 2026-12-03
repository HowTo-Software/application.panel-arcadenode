using System.Globalization;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;
using ServerPanel.API.Data;
using ServerPanel.API.Models;

namespace ServerPanel.API.Services;

public sealed record PanelSettingDefinition(string Key, int Default, int Min, int Max);

/// <summary>
/// Panel-wide settings kept in the database, validated against fixed bounds, and read through a short cache. Only the
/// settings declared here exist: a key that is not listed cannot be stored, and a stored value outside its bounds is ignored.
/// </summary>
public sealed class PanelSettings(IServiceScopeFactory scopes, IMemoryCache cache)
{
    public const string AuditRetentionDays = "audit.retentionDays";
    public const string SessionMinutes = "session.minutes";

    public static readonly IReadOnlyList<PanelSettingDefinition> Definitions =
    [
        new(AuditRetentionDays, 180, 7, 3650),
        new(SessionMinutes, 30, 5, 1440),
    ];

    private static readonly TimeSpan CacheTime = TimeSpan.FromSeconds(30);

    public static PanelSettingDefinition? Find(string key) => Definitions.FirstOrDefault(item => item.Key == key);

    public async Task<int> GetAsync(string key, CancellationToken token = default)
    {
        var definition = Find(key) ?? throw new ArgumentException("Unknown setting.", nameof(key));
        if (cache.TryGetValue("panel-setting:" + key, out int cached)) return cached;
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<PanelDbContext>();
        var stored = await db.PanelSettings.AsNoTracking().Where(row => row.Key == key).Select(row => row.Value).SingleOrDefaultAsync(token);
        var value = int.TryParse(stored, NumberStyles.None, CultureInfo.InvariantCulture, out var parsed) &&
            parsed >= definition.Min && parsed <= definition.Max ? parsed : definition.Default;
        cache.Set("panel-setting:" + key, value, CacheTime);
        return value;
    }

    public async Task SetAsync(string key, int value, Guid? userId, CancellationToken token = default)
    {
        var definition = Find(key) ?? throw new ArgumentException("Unknown setting.", nameof(key));
        if (value < definition.Min || value > definition.Max)
            throw new System.ComponentModel.DataAnnotations.ValidationException($"The value must be between {definition.Min} and {definition.Max}.");
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<PanelDbContext>();
        var row = await db.PanelSettings.SingleOrDefaultAsync(item => item.Key == key, token);
        if (row is null) db.PanelSettings.Add(row = new PanelSetting { Key = key });
        row.Value = value.ToString(CultureInfo.InvariantCulture);
        row.UpdatedAt = DateTime.UtcNow;
        row.UpdatedById = userId;
        await db.SaveChangesAsync(token);
        cache.Remove("panel-setting:" + key);
    }
}
