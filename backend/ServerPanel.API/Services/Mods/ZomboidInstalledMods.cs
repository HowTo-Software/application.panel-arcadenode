using System.Net;
using System.Text.Json;

namespace ServerPanel.API.Services.Mods;

public sealed record InstalledMod(string WorkshopId, string ModId, string? Name, IReadOnlyList<string> Require);

/// <summary>
/// Reads the mod.info of the Workshop mods present on a server's volume, so the panel knows each mod's real id, name and
/// requirements instead of guessing them from the Workshop description. The log names mods by their mod.info name, so
/// this is also how a log error is tied back to a Mod ID.
/// </summary>
public sealed class ZomboidInstalledMods(NodeFileClient nodes)
{
    // Where Workshop items land depends on the image; the first root that exists wins.
    private static readonly string[] Roots =
    [
        "steamapps/workshop/content/108600", "data/steamapps/workshop/content/108600",
        "Steam/steamapps/workshop/content/108600", "server/steamapps/workshop/content/108600",
    ];
    private const int MaximumItems = 300;
    private const int MaximumMods = 600;
    private const int MaximumInfoBytes = 64 * 1024;
    private const int Parallel = 8;

    public async Task<IReadOnlyList<InstalledMod>> ReadAsync(Guid nodeId, Guid serverId, CancellationToken token)
    {
        foreach (var root in Roots)
        {
            var (status, listing) = await nodes.ListAsync(nodeId, serverId, root, null, null, token);
            if (status != HttpStatusCode.OK || listing is null) continue;
            var items = Directories(listing).Where(ZomboidModIds.IsWorkshopId).Take(MaximumItems).ToList();
            var found = new List<InstalledMod>();
            using var gate = new SemaphoreSlim(Parallel);
            var tasks = items.Select(async item =>
            {
                await gate.WaitAsync(token);
                try { return await ReadItemAsync(nodeId, serverId, $"{root}/{item}", item, token); }
                finally { gate.Release(); }
            }).ToList();
            foreach (var mods in await Task.WhenAll(tasks)) found.AddRange(mods);
            return found.Take(MaximumMods).ToList();
        }
        return [];
    }

    private async Task<List<InstalledMod>> ReadItemAsync(Guid nodeId, Guid serverId, string itemPath, string workshopId, CancellationToken token)
    {
        var result = new List<InstalledMod>();
        var (status, listing) = await nodes.ListAsync(nodeId, serverId, $"{itemPath}/mods", null, null, token);
        if (status != HttpStatusCode.OK || listing is null) return result;
        foreach (var folder in Directories(listing).Where(SafeName).Take(50))
        {
            var (read, bytes) = await nodes.DownloadAsync(nodeId, serverId, $"{itemPath}/mods/{folder}/mod.info", token);
            if (read != HttpStatusCode.OK || bytes is null || bytes.Length > MaximumInfoBytes) continue;
            if (ZomboidModIds.ParseModInfoDetails(bytes) is { } info) result.Add(new(workshopId, info.Id, info.Name, info.Require));
        }
        return result;
    }

    private static bool SafeName(string name) => name.Length is > 0 and <= 128 && !name.Contains('/') && !name.Contains('\\') && !name.Contains("..") && !name.Any(char.IsControl);

    private static IEnumerable<string> Directories(byte[] listing)
    {
        using var document = JsonDocument.Parse(listing);
        if (!document.RootElement.TryGetProperty("entries", out var entries) || entries.ValueKind != JsonValueKind.Array) return [];
        return entries.EnumerateArray()
            .Where(entry => entry.TryGetProperty("isDirectory", out var dir) && dir.ValueKind == JsonValueKind.True)
            .Select(entry => entry.TryGetProperty("name", out var name) ? name.GetString() ?? "" : "")
            .Where(name => name.Length > 0).ToList();
    }
}
