using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;

namespace ServerPanel.API.Services.Assistant;

public enum ZomboidIssueKind { NilIndex, NilCall, ArithmeticOnNil, RequireFailed, JavaException, Other }

/// <summary>One distinct problem: the same mod, the same file and line, the same kind of message.</summary>
public sealed record ZomboidIssue(
    string Mod, ZomboidIssueKind Kind, string Message, string? File, int? Line, string? Function,
    int Count, DateTimeOffset? FirstSeen, DateTimeOffset? LastSeen, IReadOnlyList<string> Stack);

public sealed record ZomboidModReport(string Mod, int Occurrences, IReadOnlyList<ZomboidIssue> Issues);

public sealed record ZomboidLogReport(
    int LinesRead, int ErrorBlocks, IReadOnlyList<ZomboidModReport> Mods, ZomboidModReport? Vanilla, IReadOnlyList<string> LoadedMods);

/// <summary>
/// Reads a Project Zomboid DebugLog and groups Lua errors by mod. It is deterministic on purpose: the model
/// only explains the result and never decides which mod is at fault. Formats come from real Build 42 logs.
/// </summary>
public static partial class ZomboidLogAnalyzer
{
    public const string VanillaName = "(vanilla)";
    public const string UnknownName = "(unknown)";
    public const int MaxLines = 200_000;
    private const int MaxStackFrames = 8;

    // [27-11-26 12:32:18.564] ERROR: General f:0 st:0 at Origin > text   (the year has two digits, the order is dd-MM-yy)
    [GeneratedRegex(@"^\[(?<ts>\d{2}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3})\] (?<level>[A-Z]+) *: (?<rest>.*)$")]
    private static partial Regex Header();

    [GeneratedRegex(@"^Lua\((?:\(MOD:(?<mod>[^)]+)\)|(?<vanilla>Vanilla))\)\.(?<fn>[^(\s]+)\((?<file>[^:()]+?)(?::(?<line>\d+))?\)\.?$")]
    private static partial Regex LuaFrame();

    [GeneratedRegex(@"at Lua\(\(MOD:(?<mod>[^)]+)\)\)\.(?<fn>\S+)\s*> require\(""(?<target>[^""]+)""\) failed")]
    private static partial Regex RequireFailed();

    [GeneratedRegex(@"loading (?<name>.+?)\.\s*$")]
    private static partial Regex ModLoading();

    [GeneratedRegex(@"\d{3,}")]
    private static partial Regex Digits();

    [GeneratedRegex(@"@[0-9a-f]+")]
    private static partial Regex ObjectIds();

    public static ZomboidLogReport Analyze(IEnumerable<string> lines)
    {
        var groups = new Dictionary<string, Builder>();
        var loaded = new List<string>();
        var read = 0;
        var blocks = 0;

        var pendingMessage = new StringBuilder();
        var inMessage = false;
        var inStack = false;
        var stack = new List<string>();
        DateTimeOffset? blockTime = null;
        string? lastStack = null;

        void Flush()
        {
            if (!inMessage && !inStack) return;
            inMessage = inStack = false;
            var message = pendingMessage.ToString().Trim();
            pendingMessage.Clear();
            if (message.Length == 0 && stack.Count == 0) { stack.Clear(); return; }
            // The game logs one error twice: first with its message, then again as a bare stack. Count it once.
            var stackKey = string.Join('\n', stack);
            var duplicate = message.Length == 0 && stackKey == lastStack;
            lastStack = stackKey;
            if (duplicate) { stack = []; return; }
            blocks++;
            Add(groups, message, stack, blockTime);
            stack = [];
        }

        foreach (var raw in lines)
        {
            if (++read > MaxLines) break;
            var line = raw.TrimEnd('\r');
            var header = Header().Match(line);

            if (header.Success)
            {
                var rest = header.Groups["rest"].Value;
                var level = header.Groups["level"].Value;

                // The message header and the stack header are two log lines of the same error: keep the message.
                if (inMessage && level == "ERROR" && rest.Contains("dumping Lua stack trace", StringComparison.Ordinal))
                {
                    inMessage = false;
                    inStack = true;
                    continue;
                }
                Flush();
                blockTime = ParseTime(header.Groups["ts"].Value);

                if (level == "ERROR" && rest.Contains("flushErrorMessage", StringComparison.Ordinal))
                {
                    if (rest.Contains("dumping Lua stack trace", StringComparison.Ordinal)) inStack = true;
                    else { inMessage = true; pendingMessage.Clear(); stack = []; }
                    continue;
                }
                if (level == "WARN")
                {
                    var require = RequireFailed().Match(rest);
                    if (require.Success)
                    {
                        var target = require.Groups["target"].Value;
                        Record(groups, require.Groups["mod"].Value, ZomboidIssueKind.RequireFailed, $"require(\"{target}\") failed",
                            null, null, require.Groups["fn"].Value, blockTime, []);
                    }
                    continue;
                }
                if (level == "LOG" && rest.StartsWith("Mod ", StringComparison.Ordinal))
                {
                    var loading = ModLoading().Match(rest);
                    if (loading.Success && !loaded.Contains(loading.Groups["name"].Value)) loaded.Add(loading.Groups["name"].Value);
                }
                continue;
            }

            if (inStack)
            {
                var text = line.Trim();
                if (text.Length == 0 || text.StartsWith("----", StringComparison.Ordinal) || text == "STACK TRACE") continue;
                if (text.StartsWith("Lua(", StringComparison.Ordinal)) stack.Add(text);
                continue;
            }
            if (inMessage)
            {
                var text = line.Trim();
                if (text.Length == 0 || text.StartsWith("----", StringComparison.Ordinal)) continue;
                if (pendingMessage.Length > 0) pendingMessage.Append(' ');
                pendingMessage.Append(text.Length > 300 ? text[..300] : text);
            }
        }
        Flush();

        var mods = new List<ZomboidModReport>();
        ZomboidModReport? vanilla = null;
        foreach (var group in groups.Values.GroupBy(b => b.Mod))
        {
            var issues = group.Select(b => b.Build()).OrderByDescending(i => i.Count).ToList();
            var report = new ZomboidModReport(group.Key, issues.Sum(i => i.Count), issues);
            if (group.Key == VanillaName) vanilla = report; else mods.Add(report);
        }
        mods.Sort((a, b) => b.Occurrences.CompareTo(a.Occurrences));
        return new ZomboidLogReport(read, blocks, mods, vanilla, loaded);
    }

    private static void Add(Dictionary<string, Builder> groups, string message, List<string> stack, DateTimeOffset? time)
    {
        // The first Lua frame that belongs to a mod is the closest thing to the cause. A bare vanilla stack is a game bug
        // or a mod that registered a bad callback, so it is reported separately and never blamed on a mod.
        var mod = VanillaName;
        string? file = null, function = null;
        int? lineNumber = null;
        foreach (var frame in stack)
        {
            var match = LuaFrame().Match(frame);
            if (!match.Success || !match.Groups["mod"].Success) continue;
            mod = match.Groups["mod"].Value;
            file = match.Groups["file"].Value;
            function = match.Groups["fn"].Value;
            lineNumber = match.Groups["line"].Success ? int.Parse(match.Groups["line"].Value, CultureInfo.InvariantCulture) : null;
            break;
        }
        if (mod == VanillaName && stack.Count == 0) mod = UnknownName;
        Record(groups, mod, Classify(message), message, file, lineNumber, function, time, stack.Take(MaxStackFrames).ToList());
    }

    private static void Record(Dictionary<string, Builder> groups, string mod, ZomboidIssueKind kind, string message,
        string? file, int? line, string? function, DateTimeOffset? time, IReadOnlyList<string> stack)
    {
        var normalized = ObjectIds().Replace(Digits().Replace(message, "N"), "@id");
        var key = string.Join('|', mod, kind, normalized, file, line);
        if (!groups.TryGetValue(key, out var builder))
            groups[key] = builder = new Builder(mod, kind, message, file, line, function, stack);
        builder.Count++;
        if (time is not null)
        {
            builder.First = builder.First is null || time < builder.First ? time : builder.First;
            builder.Last = builder.Last is null || time > builder.Last ? time : builder.Last;
        }
    }

    public static ZomboidIssueKind Classify(string message)
    {
        if (message.StartsWith("attempted index:", StringComparison.Ordinal)) return ZomboidIssueKind.NilIndex;
        if (message.Contains("tried to call nil", StringComparison.OrdinalIgnoreCase)) return ZomboidIssueKind.NilCall;
        if (message.Contains("attempt to perform arithmetic", StringComparison.OrdinalIgnoreCase)
            || message.Contains("non-numeric", StringComparison.OrdinalIgnoreCase)) return ZomboidIssueKind.ArithmeticOnNil;
        if (message.Contains("java.lang.", StringComparison.Ordinal)) return ZomboidIssueKind.JavaException;
        return ZomboidIssueKind.Other;
    }

    private static DateTimeOffset? ParseTime(string text) =>
        DateTimeOffset.TryParseExact(text, "dd-MM-yy HH:mm:ss.fff", CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var value) ? value : null;

    private sealed class Builder(string mod, ZomboidIssueKind kind, string message, string? file, int? line, string? function, IReadOnlyList<string> stack)
    {
        public string Mod { get; } = mod;
        public int Count;
        public DateTimeOffset? First, Last;
        public ZomboidIssue Build() => new(Mod, kind, message, file, line, function, Count, First, Last, stack);
    }

    public const string RecommendCheckDependencies = "check_dependencies";
    public const string RecommendUpdateOrRemove = "update_or_remove";
    public const string RecommendInvestigate = "investigate";

    /// <summary>
    /// A first, rule-based suggestion. Only missing files (<c>require</c> failures) point to a missing dependency; a mod
    /// that throws many Lua errors is flagged to be updated or removed. The panel never changes mods by itself.
    /// </summary>
    public static string Recommend(ZomboidModReport mod)
    {
        if (mod.Issues.All(issue => issue.Kind == ZomboidIssueKind.RequireFailed)) return RecommendCheckDependencies;
        return mod.Occurrences >= 100 ? RecommendUpdateOrRemove : RecommendInvestigate;
    }

    [GeneratedRegex(@"attempted index: (?<name>\w+) of non-table")]
    private static partial Regex IndexedName();

    [GeneratedRegex(@"tried to call nil in (?<name>\w+)", RegexOptions.IgnoreCase)]
    private static partial Regex CalledName();

    /// <summary>The API names the errors mention (the missing field or function, and the function that raised it), most frequent first.</summary>
    public static IReadOnlyList<string> SymbolsOf(ZomboidLogReport report, int max = 8) =>
        report.Mods.SelectMany(mod => mod.Issues)
            .SelectMany(issue => new[]
            {
                (Name: IndexedName().Match(issue.Message) is { Success: true } indexed ? indexed.Groups["name"].Value : null, issue.Count),
                (Name: CalledName().Match(issue.Message) is { Success: true } called ? called.Groups["name"].Value : null, issue.Count),
            })
            .Where(item => item.Name is { Length: > 0 }).GroupBy(item => item.Name!).OrderByDescending(group => group.Sum(item => item.Count))
            .Select(group => group.Key).Take(max).ToList();

    /// <summary>Compact text for the model. The numbers are exact; the model must not invent any.</summary>
    public static string ToPrompt(ZomboidLogReport report, int maxMods = 8, int maxIssues = 3)
    {
        var text = new StringBuilder();
        text.AppendLine($"Log analysis: {report.LinesRead} lines, {report.ErrorBlocks} error blocks, {report.Mods.Count} mods with errors.");
        foreach (var mod in report.Mods.Take(maxMods))
        {
            text.AppendLine($"- MOD \"{mod.Mod}\": {mod.Occurrences} occurrences");
            foreach (var issue in mod.Issues.Take(maxIssues))
                text.AppendLine($"    [{issue.Kind}] x{issue.Count} {issue.File}{(issue.Line is null ? "" : ":" + issue.Line)} {issue.Function} - {issue.Message}");
        }
        if (report.Vanilla is { } vanilla)
            text.AppendLine($"- Vanilla only (no mod frame): {vanilla.Occurrences} occurrences, not attributable to a mod.");
        return text.ToString();
    }
}
