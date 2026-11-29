using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace ServerPanel.API.Services.Assistant;

public sealed record AssistantMessage(string Role, string Content);

/// <summary>What the assistant knows about a game, derived only from the image, egg name and environment.</summary>
public sealed record AssistantGame(string Game, string? Edition, string? Version, string? Loader, string? ZomboidServerName);

public static partial class AssistantGameDetector
{
    private static readonly string[] VersionVariables =
        ["MC_VERSION", "MINECRAFT_VERSION", "MINECRAFT_JAR_VERSION", "SERVER_VERSION", "VANILLA_VERSION", "BEDROCK_VERSION", "GAME_VERSION", "VERSION"];

    private static readonly string[] LoaderVariables = ["SERVER_TYPE", "MOD_LOADER", "MODLOADER", "LOADER_TYPE", "SERVER_SOFTWARE", "TYPE"];

    // Order matters: "neoforge" contains "forge".
    private static readonly string[] Loaders = ["neoforge", "fabric", "quilt", "forge", "paper", "purpur", "folia", "spigot", "bukkit", "vanilla"];

    public static AssistantGame Detect(string? dockerImage, string? eggName, IReadOnlyDictionary<string, string> environment)
    {
        var identity = $"{dockerImage} {eggName}".ToLowerInvariant();
        var loaderText = string.Join(' ', LoaderVariables.Select(name => environment.GetValueOrDefault(name) ?? "")).ToLowerInvariant();
        if (identity.Contains("zomboid", StringComparison.Ordinal))
        {
            var name = environment.GetValueOrDefault("SERVER_NAME");
            return new("project_zomboid", null, null, null, name is { Length: > 0 and <= 64 } && SafeName().IsMatch(name) ? name : "servertest");
        }
        if (identity.Contains("reforger", StringComparison.Ordinal) || identity.Contains("arma", StringComparison.Ordinal))
            return new("arma_reforger", null, null, null, null);

        var bedrock = environment.ContainsKey("BEDROCK_VERSION") || BedrockWord().IsMatch($"{identity} {loaderText}");
        if (identity.Contains("minecraft", StringComparison.Ordinal) || bedrock || Loaders.Any(loaderText.Contains))
        {
            string? version = null;
            foreach (var name in VersionVariables)
                if (Normalize(environment.GetValueOrDefault(name)) is { } found) { version = found; break; }
            var loader = bedrock ? null : Loaders.FirstOrDefault(item => $"{identity} {loaderText}".Contains(item, StringComparison.Ordinal));
            return new("minecraft", bedrock ? "bedrock" : "java", version, loader, null);
        }
        return new("other", null, null, null, null);
    }

    private static string? Normalize(string? version) =>
        version is not null && VersionPattern().Match(version.Trim()) is { Success: true } match ? match.Groups[1].Value : null;

    [GeneratedRegex(@"^(\d+\.\d+(?:\.\d+){0,2})(?:[-+._a-zA-Z0-9]*)?$")]
    private static partial Regex VersionPattern();

    [GeneratedRegex(@"^[A-Za-z0-9_.-]{1,64}$")]
    private static partial Regex SafeName();

    [GeneratedRegex(@"\b(bedrock|pocketmine|nukkit)\b")]
    private static partial Regex BedrockWord();
}

/// <summary>Removes secrets and control characters before text is placed in a prompt.</summary>
public static partial class AssistantRedactor
{
    public static bool IsSensitiveName(string name) => SensitiveName().IsMatch(name);

    public static string Redact(string? value, int limit)
    {
        if (string.IsNullOrEmpty(value)) return "";
        var text = SecretAssignment().Replace(value, "$1$2[redacted]");
        text = BearerToken().Replace(text, "Bearer [redacted]");
        text = UrlCredentials().Replace(text, "$1[redacted]@");
        text = KnownTokens().Replace(text, "[redacted]");
        return Sanitize(text, limit);
    }

    public static string Sanitize(string? value, int limit)
    {
        if (string.IsNullOrEmpty(value)) return "";
        var builder = new StringBuilder(Math.Min(value.Length, limit));
        foreach (var character in value)
        {
            if (builder.Length >= limit) break;
            if (character is '\n' or '\r' or '\t' || !char.IsControl(character)) builder.Append(character);
        }
        return builder.ToString().Trim();
    }

    [GeneratedRegex(@"(pass(?:word)?|token|secret|api[_-]?key|credential|auth|rcon)", RegexOptions.IgnoreCase)]
    private static partial Regex SensitiveName();

    [GeneratedRegex("""\b(pass(?:word)?|token|secret|api[_-]?key|credential|auth|rcon[_-]?pass(?:word)?)\s*([=:]|\s)\s*("[^"\r\n]*"|'[^'\r\n]*'|[^\s;]+)""", RegexOptions.IgnoreCase)]
    private static partial Regex SecretAssignment();

    [GeneratedRegex(@"\bBearer\s+[A-Za-z0-9._~+/=:-]{8,}", RegexOptions.IgnoreCase)]
    private static partial Regex BearerToken();

    [GeneratedRegex(@"(https?://)[^\s/@:]+:[^\s/@]+@", RegexOptions.IgnoreCase)]
    private static partial Regex UrlCredentials();

    [GeneratedRegex(@"\b(?:AIza[\w-]{20,}|sk-[\w-]{20,}|ghp_[\w-]{20,}|github_pat_[\w-]{20,}|glpat-[\w-]{20,}|eyJ[\w-]{10,}\.[\w-]{10,}\.[\w-]{10,})\b", RegexOptions.IgnoreCase)]
    private static partial Regex KnownTokens();
}

/// <summary>Keeps a prompt inside a character budget by dropping the oldest turns and trimming the middle of long text.</summary>
public static class AssistantPromptBudget
{
    private const int MessageOverhead = 32;
    private const string SystemMarker = "\n[older contextual details omitted to stay within limits]\n";
    private const string MessageMarker = "\n[middle of this message omitted to stay within limits]\n";

    public static (string System, IReadOnlyList<AssistantMessage> Messages) Compact(string system, IReadOnlyList<AssistantMessage> messages,
        int inputBudget = 20_000, int systemBudget = 12_000)
    {
        inputBudget = Math.Clamp(inputBudget, 8_000, 50_000);
        systemBudget = Math.Clamp(systemBudget, 4_000, inputBudget - 3_500);
        system = Trim(system, systemBudget, SystemMarker, 0.65);
        var usable = messages.Where(message => message.Role is "user" or "assistant" && !string.IsNullOrWhiteSpace(message.Content)).ToList();
        if (usable.Count == 0) return (system, []);

        var current = usable[^1] with { Content = Trim(usable[^1].Content, inputBudget - system.Length - MessageOverhead, MessageMarker, 0.7) };
        var selected = new List<AssistantMessage> { current };
        var remaining = inputBudget - system.Length - current.Content.Length - MessageOverhead;
        for (var index = usable.Count - 2; index >= 0; index--)
        {
            var cost = usable[index].Content.Length + MessageOverhead;
            if (cost > remaining) break;
            selected.Insert(0, usable[index]);
            remaining -= cost;
        }
        return (system, selected);
    }

    private static string Trim(string text, int limit, string marker, double headRatio)
    {
        if (text.Length <= limit) return text;
        var available = Math.Max(0, limit - marker.Length);
        var head = (int)Math.Floor(available * headRatio);
        return text[..head] + marker + text[^(available - head)..];
    }
}

/// <summary>
/// The selected model can be changed by an administrator without a restart. The choice is stored in a small JSON
/// file (next to the data-protection keys unless LocalAssistant:SettingsPath says otherwise); without a writable
/// location the configured model stays fixed.
/// </summary>
public sealed class AssistantSettingsStore(IConfiguration configuration)
{
    private readonly object _gate = new();
    private string? _cachedModel;
    private DateTime _cachedWriteTime;

    private string? Path => configuration["LocalAssistant:SettingsPath"] is { Length: > 0 } explicitPath ? explicitPath
        : configuration["Security:DataProtectionKeyDirectory"] is { Length: > 0 } directory ? System.IO.Path.Combine(directory, "assistant-settings.json") : null;

    public bool CanPersist => Path is not null;

    public string? SelectedModel
    {
        get
        {
            if (Path is not { } path) return null;
            lock (_gate)
            {
                try
                {
                    var stamp = File.Exists(path) ? File.GetLastWriteTimeUtc(path) : DateTime.MinValue;
                    if (stamp == _cachedWriteTime) return _cachedModel;
                    _cachedWriteTime = stamp;
                    _cachedModel = stamp == DateTime.MinValue ? null
                        : JsonSerializer.Deserialize<Stored>(File.ReadAllText(path))?.Model;
                }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException)
                {
                    _cachedModel = null;
                }
                return _cachedModel;
            }
        }
    }

    public bool TrySelect(string model)
    {
        if (Path is not { } path) return false;
        lock (_gate)
        {
            try
            {
                Directory.CreateDirectory(System.IO.Path.GetDirectoryName(path)!);
                var temporary = path + ".tmp";
                File.WriteAllText(temporary, JsonSerializer.Serialize(new Stored(model)));
                File.Move(temporary, path, overwrite: true);
                _cachedModel = model;
                _cachedWriteTime = File.GetLastWriteTimeUtc(path);
                return true;
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException)
            {
                return false;
            }
        }
    }

    private sealed record Stored(string Model);
}
