using System.Text;
using System.Text.RegularExpressions;

namespace ServerPanel.API.Services.Assistant;

public sealed record UmbrellaSymbol(string Name, string Kind, string Owner, string Detail, string File);

/// <summary>
/// A small index of the Umbrella EmmyLua stubs for the Project Zomboid API, read from a folder the operator points to
/// (<c>Umbrella:Path</c>). The stubs are not shipped with the panel: they stay on disk where the operator put them.
/// The index answers "what is this name in the game's API?" so the assistant can explain a Lua error from facts.
/// </summary>
public sealed partial class UmbrellaIndex(IConfiguration configuration, ILogger<UmbrellaIndex> logger)
{
    private const int MaxFiles = 6000;
    private const long MaxFileBytes = 2 * 1024 * 1024;
    private const int MaxPerName = 4;

    private readonly object _gate = new();
    private Dictionary<string, List<UmbrellaSymbol>>? _symbols;
    private DateTime _loadedAt;

    [GeneratedRegex(@"^---@class\s+(?:\(\w+\)\s*)?(?<name>[\w.]+)")] private static partial Regex ClassLine();
    [GeneratedRegex(@"^---@field\s+(?:(?:public|private|protected)\s+)?(?<name>\w+)\??\s+(?<type>.+?)\s*$")] private static partial Regex FieldLine();
    [GeneratedRegex(@"^function\s+(?:(?<owner>[\w.]+)[:.])?(?<name>\w+)\s*\((?<args>[^)]*)\)")] private static partial Regex FunctionLine();
    [GeneratedRegex(@"^---@(?:param|return)\b.*$")] private static partial Regex DocLine();

    public bool IsConfigured => !string.IsNullOrWhiteSpace(configuration["Umbrella:Path"]);

    /// <summary>The folder to read. When the updater manages the folder, <c>current.txt</c> names the version to use.</summary>
    internal static string ResolveRoot(string root)
    {
        try
        {
            var pointer = Path.Combine(root, UmbrellaUpdater.PointerFile);
            if (File.Exists(pointer))
            {
                var version = File.ReadAllText(pointer).Trim();
                var folder = Path.Combine(root, UmbrellaUpdater.VersionsFolder, version);
                if (UmbrellaUpdater.IsSha(version) && Directory.Exists(folder)) return folder;
            }
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
        return root;
    }

    /// <summary>The commit of the stubs in use, when the updater manages them.</summary>
    public string? Version
    {
        get
        {
            var root = configuration["Umbrella:Path"];
            if (string.IsNullOrWhiteSpace(root)) return null;
            var resolved = ResolveRoot(root);
            return resolved == root ? null : Path.GetFileName(resolved);
        }
    }

    /// <summary>Forgets what was read, so the next lookup reads the folder again (used after an update).</summary>
    public void Invalidate() { lock (_gate) { _symbols = null; } }

    private static void Add(Dictionary<string, List<UmbrellaSymbol>> index, UmbrellaSymbol symbol)
    {
        if (!index.TryGetValue(symbol.Name, out var list)) index[symbol.Name] = list = [];
        if (list.Count < 16) list.Add(symbol);
    }

    private Dictionary<string, List<UmbrellaSymbol>> Load()
    {
        lock (_gate)
        {
            // Rebuilt at most once an hour, so updating the stubs on disk is picked up without a restart.
            if (_symbols is not null && DateTime.UtcNow - _loadedAt < TimeSpan.FromHours(1)) return _symbols;
            var index = new Dictionary<string, List<UmbrellaSymbol>>(StringComparer.Ordinal);
            var root = configuration["Umbrella:Path"];
            if (!string.IsNullOrWhiteSpace(root) && Directory.Exists(root)) root = ResolveRoot(root);
            if (!string.IsNullOrWhiteSpace(root) && Directory.Exists(root))
            {
                var count = 0;
                foreach (var path in Directory.EnumerateFiles(root, "*.lua", SearchOption.AllDirectories))
                {
                    if (++count > MaxFiles) break;
                    try
                    {
                        if (new FileInfo(path).Length > MaxFileBytes) continue;
                        Parse(index, File.ReadLines(path, Encoding.UTF8), Path.GetRelativePath(root, path).Replace('\\', '/'));
                    }
                    catch (Exception error) when (error is IOException or UnauthorizedAccessException)
                    {
                        logger.LogWarning("Skipped an Umbrella file ({ErrorType}).", error.GetType().Name);
                    }
                }
            }
            _symbols = index;
            _loadedAt = DateTime.UtcNow;
            return index;
        }
    }

    internal static void Parse(Dictionary<string, List<UmbrellaSymbol>> index, IEnumerable<string> lines, string file)
    {
        string owner = "";
        var doc = new List<string>();
        foreach (var raw in lines)
        {
            var line = raw.TrimEnd();
            if (ClassLine().Match(line) is { Success: true } cls)
            {
                owner = cls.Groups["name"].Value;
                Add(index, new(owner.Split('.')[^1], "class", owner, line.Length > 160 ? line[..160] : line, file));
                doc.Clear();
            }
            else if (FieldLine().Match(line) is { Success: true } field)
                Add(index, new(field.Groups["name"].Value, "field", owner, $"{owner}.{field.Groups["name"].Value}: {field.Groups["type"].Value}", file));
            else if (DocLine().IsMatch(line)) { if (doc.Count < 8) doc.Add(line); }
            else if (FunctionLine().Match(line) is { Success: true } function)
            {
                var name = function.Groups["name"].Value;
                var fnOwner = function.Groups["owner"].Success ? function.Groups["owner"].Value : "";
                var detail = $"{(fnOwner.Length > 0 ? fnOwner + ":" : "")}{name}({function.Groups["args"].Value})";
                if (doc.Count > 0) detail += " | " + string.Join(" ", doc.Select(item => item.Replace("---@", "")));
                Add(index, new(name, "function", fnOwner.Length > 0 ? fnOwner : owner, detail.Length > 300 ? detail[..300] : detail, file));
                doc.Clear();
            }
            else if (line.Length == 0 || !line.StartsWith("---", StringComparison.Ordinal)) doc.Clear();
        }
    }

    public IReadOnlyList<UmbrellaSymbol> Lookup(string name) =>
        Load().TryGetValue(name, out var list) ? list.Take(MaxPerName).ToList() : [];

    /// <summary>What the API stubs say about the names an error mentions. Names the stubs do not know are listed as unknown.</summary>
    public string Describe(IEnumerable<string> names, int maxNames = 8)
    {
        if (!IsConfigured) return "";
        var text = new StringBuilder();
        foreach (var name in names.Where(item => item.Length is > 0 and <= 80).Distinct(StringComparer.Ordinal).Take(maxNames))
        {
            var found = Lookup(name);
            if (found.Count == 0) { text.AppendLine($"- {name}: not found in the Umbrella API stubs"); continue; }
            text.AppendLine($"- {name}:");
            foreach (var symbol in found) text.AppendLine($"    [{symbol.Kind}] {symbol.Detail} ({symbol.File})");
        }
        return text.ToString();
    }
}
