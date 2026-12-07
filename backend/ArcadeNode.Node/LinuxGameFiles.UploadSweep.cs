using System.Globalization;
using Microsoft.Win32.SafeHandles;

namespace ArcadeNode.Node;

public sealed partial class LinuxGameFiles
{
    private const int SweepScanBudget = 250_000;

    /// <summary>
    /// Removes upload staging files (the sparse data file and its .meta) that nobody has written to since <paramref name="cutoff"/>:
    /// uploads the user abandoned. They hold real disk space, are hidden from listings and cannot be deleted from the panel.
    /// A session whose lock is held right now is skipped. Returns how many files were removed.
    /// </summary>
    public int SweepAbandonedUploads(DateTimeOffset cutoff, CancellationToken token)
    {
        var removed = 0;
        var scanned = 0;
        var directories = new Stack<string>();
        directories.Push(".");
        while (directories.TryPop(out var relativeDirectory))
        {
            token.ThrowIfCancellationRequested();
            using var directory = Resolve(relativeDirectory);
            if ((Describe(directory, StatType).Mode & FileTypeMask) != DirectoryType) continue;
            foreach (var entry in Enumerate(directory))
            {
                token.ThrowIfCancellationRequested();
                if (++scanned > SweepScanBudget) return removed;
                if (entry.IsLink) continue;
                if (entry.IsDirectory)
                {
                    if (!GameArchiveExtraction.IsStagingName(entry.Name)) directories.Push(relativeDirectory == "." ? entry.Name : relativeDirectory + "/" + entry.Name);
                    continue;
                }
                if (!entry.Name.StartsWith(GameArchiveExtraction.UploadSessionPrefix, StringComparison.Ordinal)) continue;
                if (IsSessionBusy(entry.Name)) continue;
                try
                {
                    using var file = Resolve(directory, entry.Name, noFollow: true);
                    var info = Describe(file, StatType | StatLinks | StatModificationTime);
                    if ((info.Mode & FileTypeMask) != RegularFileType || info.Links != 1) continue;
                    if (DateTimeOffset.FromUnixTimeSeconds(info.ModifiedSeconds) >= cutoff) continue;
                    if (UnlinkNative(directory, entry.Name, 0) == 0) removed++;
                }
                catch (IOException) { /* it vanished or changed under us: the next pass looks again */ }
            }
        }
        return removed;
    }

    private bool IsSessionBusy(string stagedName)
    {
        var id = stagedName[GameArchiveExtraction.UploadSessionPrefix.Length..];
        if (id.EndsWith(".meta", StringComparison.Ordinal)) id = id[..^5];
        return _sessionLocks.TryGetValue(id, out var gate) && gate.CurrentCount == 0;
    }

    /// <summary>The server ids that have a managed data directory under this root (<c>arcadenode-{id:N}-data</c>).</summary>
    internal IReadOnlyList<Guid> ListManagedVolumeIds()
    {
        var ids = new List<Guid>();
        foreach (var entry in Enumerate(_root))
        {
            const string prefix = "arcadenode-";
            const string suffix = "-data";
            if (!entry.IsDirectory || entry.IsLink || !entry.Name.StartsWith(prefix, StringComparison.Ordinal) || !entry.Name.EndsWith(suffix, StringComparison.Ordinal)) continue;
            var text = entry.Name[prefix.Length..^suffix.Length];
            if (Guid.TryParseExact(text, "N", out var id)) ids.Add(id);
            if (ids.Count >= 10_000) break;
        }
        return ids;
    }
}
