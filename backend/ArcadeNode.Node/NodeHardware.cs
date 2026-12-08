using System.Globalization;
using System.Text.RegularExpressions;

namespace ArcadeNode.Node;

/// <summary>
/// What the machine really has, read from the kernel: CPU model, sockets, physical and logical cores, memory,
/// load and the free space of the volumes that hold game data. The panel compares it with what it has reserved,
/// so an administrator sees the real headroom instead of only the numbers typed into a node record.
/// </summary>
internal static partial class NodeHardware
{
    public sealed record Cpu(string? Model, int LogicalCores, int? PhysicalCores, int? Sockets, double? Mhz);
    public sealed record Memory(long TotalBytes, long AvailableBytes);
    public sealed record Disk(string Path, long TotalBytes, long FreeBytes);
    public sealed record Snapshot(Cpu Cpu, Memory? Memory, double[]? Load, IReadOnlyList<Disk> Disks, string? OperatingSystem, string? Kernel,
        DateTime SampledAt);

    public static Snapshot Read(IEnumerable<string> volumePaths)
    {
        var cpu = ParseCpuInfo(TryRead("/proc/cpuinfo") ?? "");
        return new Snapshot(
            cpu.LogicalCores == 0 ? cpu with { LogicalCores = Environment.ProcessorCount } : cpu,
            ParseMemInfo(TryRead("/proc/meminfo") ?? ""),
            ParseLoad(TryRead("/proc/loadavg") ?? ""),
            Disks(volumePaths),
            ParseOsRelease(TryRead("/etc/os-release") ?? "") ?? TryRead("/proc/sys/kernel/ostype")?.Trim(),
            TryRead("/proc/sys/kernel/osrelease")?.Trim(),
            DateTime.UtcNow);
    }

    /// <summary>Handles x86 (physical id / core id) and Arm (no topology fields; only the logical count is reliable).</summary>
    public static Cpu ParseCpuInfo(string text)
    {
        var logical = 0;
        string? model = null;
        double? mhz = null;
        var sockets = new HashSet<string>(StringComparer.Ordinal);
        var cores = new HashSet<(string Socket, string Core)>();
        var socket = "0";
        foreach (var raw in text.Split('\n'))
        {
            var colon = raw.IndexOf(':');
            if (colon < 0) continue;
            var key = raw[..colon].Trim();
            var value = raw[(colon + 1)..].Trim();
            switch (key)
            {
                case "processor": logical++; break;
                case "model name" or "Model Name" or "cpu model" or "Hardware" or "Model": model ??= value.Length == 0 ? null : value; break;
                case "cpu MHz": if (double.TryParse(value, NumberStyles.Float, CultureInfo.InvariantCulture, out var parsed) && parsed > 0) mhz = Math.Max(mhz ?? 0, parsed); break;
                case "physical id": socket = value; sockets.Add(value); break;
                case "core id": cores.Add((socket, value)); break;
            }
        }
        return new Cpu(model, logical, cores.Count > 0 ? cores.Count : null, sockets.Count > 0 ? sockets.Count : null, mhz is null ? null : Math.Round(mhz.Value));
    }

    public static Memory? ParseMemInfo(string text)
    {
        long? total = null, available = null, free = null;
        foreach (var match in MemLine().Matches(text).Cast<Match>())
        {
            var bytes = long.Parse(match.Groups[2].Value, CultureInfo.InvariantCulture) * 1024;
            switch (match.Groups[1].Value)
            {
                case "MemTotal": total = bytes; break;
                case "MemAvailable": available = bytes; break;
                case "MemFree": free = bytes; break;
            }
        }
        return total is { } t ? new Memory(t, Math.Min(t, available ?? free ?? 0)) : null;
    }

    public static double[]? ParseLoad(string text)
    {
        var parts = text.Split(' ', StringSplitOptions.RemoveEmptyEntries);
        if (parts.Length < 3) return null;
        var values = parts.Take(3).Select(part => double.TryParse(part, NumberStyles.Float, CultureInfo.InvariantCulture, out var load) ? load : double.NaN).ToArray();
        return values.Any(double.IsNaN) ? null : values;
    }

    public static string? ParseOsRelease(string text)
    {
        var line = text.Split('\n').FirstOrDefault(item => item.StartsWith("PRETTY_NAME=", StringComparison.Ordinal));
        return line is null ? null : line["PRETTY_NAME=".Length..].Trim().Trim('"');
    }

    private static IReadOnlyList<Disk> Disks(IEnumerable<string> volumePaths)
    {
        var result = new List<Disk>();
        foreach (var path in volumePaths.Distinct(StringComparer.Ordinal))
        {
            try
            {
                var drive = new DriveInfo(path);
                if (drive.TotalSize > 0) result.Add(new Disk(path, drive.TotalSize, drive.AvailableFreeSpace));
            }
            catch (Exception error) when (error is IOException or ArgumentException or UnauthorizedAccessException) { }
        }
        return result;
    }

    private static string? TryRead(string path)
    {
        try { return File.Exists(path) ? File.ReadAllText(path) : null; }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException) { return null; }
    }

    [GeneratedRegex(@"^(\w+):\s+(\d+)\s*kB", RegexOptions.Multiline)]
    private static partial Regex MemLine();
}
