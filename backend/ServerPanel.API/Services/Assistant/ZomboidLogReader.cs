using System.Net;
using System.Text;
using System.Text.Json;

namespace ServerPanel.API.Services.Assistant;

public sealed record ZomboidLogRead(HttpStatusCode Status, string? File, ZomboidLogReport? Report, bool Partial);

/// <summary>Finds the newest DebugLog of a server on its node, reads the end of it and analyzes it.</summary>
public sealed class ZomboidLogReader(NodeFileClient nodes)
{
    private static readonly string[] LogFolders = ["Zomboid/Logs", "Logs"];

    /// <summary>The end of the log is enough: recent errors are what matter, and real logs reach tens of MiB.</summary>
    public const int TailBytes = 3 * 1024 * 1024;

    public async Task<ZomboidLogRead> ReadLatestAsync(Guid nodeId, Guid serverId, CancellationToken token)
    {
        foreach (var folder in LogFolders)
        {
            var (status, listing) = await nodes.ListAsync(nodeId, serverId, folder, null, null, token);
            if (status == HttpStatusCode.NotFound || listing is null) continue;
            var newest = Newest(listing);
            if (newest is null) continue;
            var (read, bytes) = await nodes.TailAsync(nodeId, serverId, $"{folder}/{newest}", TailBytes, token);
            if (bytes is null) return new(read, newest, null, false);
            // A tail starts in the middle of a line when the file is longer than the window.
            var partial = bytes.Length >= TailBytes;
            return new(HttpStatusCode.OK, newest, ZomboidLogAnalyzer.Analyze(Lines(bytes, partial)), partial);
        }
        return new(HttpStatusCode.NotFound, null, null, false);
    }

    /// <summary>The newest DebugLog by file name: they start with the date and time.</summary>
    private static string? Newest(byte[] listing)
    {
        using var document = JsonDocument.Parse(listing);
        if (!document.RootElement.TryGetProperty("entries", out var entries) || entries.ValueKind != JsonValueKind.Array) return null;
        return entries.EnumerateArray()
            .Where(entry => entry.TryGetProperty("isDirectory", out var dir) && dir.ValueKind == JsonValueKind.False)
            .Select(entry => entry.TryGetProperty("name", out var name) ? name.GetString() ?? "" : "")
            .Where(name => name.Contains("DebugLog", StringComparison.OrdinalIgnoreCase) && name.EndsWith(".txt", StringComparison.OrdinalIgnoreCase))
            .OrderByDescending(name => name, StringComparer.Ordinal).FirstOrDefault();
    }

    private static IEnumerable<string> Lines(byte[] bytes, bool dropFirst)
    {
        using var reader = new StreamReader(new MemoryStream(bytes), Encoding.UTF8);
        if (dropFirst) reader.ReadLine();
        while (reader.ReadLine() is { } line) yield return line;
    }
}
