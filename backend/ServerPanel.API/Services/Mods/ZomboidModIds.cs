using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace ServerPanel.API.Services.Mods;

/// <summary>
/// Finds Project Zomboid Mod IDs. A Workshop item number is not what the game loads: <c>Mods=</c> in server.ini
/// needs the mod's own id (from its mod.info), and one Workshop item can contain several mods. Sources, from most to
/// least authoritative: mod.info files, structured Steam metadata, then "Mod ID: X" lines in the item description.
/// </summary>
public static partial class ZomboidModIds
{
    private const int MaximumFollowLines = 10;
    private const int MaximumIdWords = 8;
    private const string Label = @"Mod[ _-]*IDs?";
    // "(B42)", "[Build 41]", "for B42" or "'s" between the label and the colon.
    private const string Qualifier = @"(?:'s)?\s*(?:\([^()\r\n]{0,30}\)|\[[^\[\]\r\n]{0,30}\]|(?:for\s+)?(?:b|build)\s*\d[\w.]*)?\s*";
    private const string BlockBbCode = @"h[1-6]|hr|list|olist|\*|quote|code|table|tr|th|td|p|spoiler";
    private const string InlineBbCode = @"b|i|u|s|strike|noparse|url|img|color|size|previewyoutube|emoticon";
    private static readonly HashSet<string> Placeholders = new(StringComparer.OrdinalIgnoreCase)
        { "none", "n/a", "na", "tbd", "same", "see below", "below", "above", "-", "?" };
    private const RegexOptions Options = RegexOptions.IgnoreCase | RegexOptions.CultureInvariant;
    private static readonly TimeSpan Timeout = TimeSpan.FromMilliseconds(250);

    /// <summary>The characters a Mod ID may use. Semicolons separate ids in server.ini, so they are not allowed.</summary>
    public static bool IsValidModId(string? value) =>
        value is { Length: > 0 and <= 128 } && !value.Any(character => character == ';' || char.IsControl(character) ||
            char.GetUnicodeCategory(character) is System.Globalization.UnicodeCategory.LineSeparator or System.Globalization.UnicodeCategory.ParagraphSeparator);

    public static bool IsWorkshopId(string? value) => value is { Length: > 0 and <= 20 } && value.All(char.IsAsciiDigit);

    /// <summary>Reads <c>id=</c> lines from the text of a mod.info file.</summary>
    public static IReadOnlyList<string> ParseModInfo(byte[] content)
    {
        string text;
        if (content.Length >= 2 && content[0] == 0xFF && content[1] == 0xFE) text = Encoding.Unicode.GetString(content, 2, content.Length - 2);
        else if (content.Length >= 2 && content[0] == 0xFE && content[1] == 0xFF) text = Encoding.BigEndianUnicode.GetString(content, 2, content.Length - 2);
        else text = Encoding.UTF8.GetString(content).TrimStart('﻿');
        return ParseModInfo(text);
    }

    /// <summary>What a mod.info file declares: its id, display name and the mods it requires.</summary>
    public sealed record ModInfo(string Id, string? Name, IReadOnlyList<string> Require);

    /// <summary>Reads the first <c>id=</c>, the <c>name=</c> and the <c>require=</c> list of a mod.info file. Null without a valid id.</summary>
    public static ModInfo? ParseModInfoDetails(byte[] content)
    {
        string text;
        if (content.Length >= 2 && content[0] == 0xFF && content[1] == 0xFE) text = Encoding.Unicode.GetString(content, 2, content.Length - 2);
        else if (content.Length >= 2 && content[0] == 0xFE && content[1] == 0xFF) text = Encoding.BigEndianUnicode.GetString(content, 2, content.Length - 2);
        else text = Encoding.UTF8.GetString(content).TrimStart('\uFEFF');
        var id = ParseModInfo(text).FirstOrDefault();
        if (id is null) return null;
        string? Value(string key) => Regex.Match(text, $@"^[ \t]*{key}[ \t]*=[ \t]*([^\r\n]+?)[ \t]*\r?$", Options | RegexOptions.Multiline, Timeout) is { Success: true } match ? match.Groups[1].Value : null;
        var name = Value("name");
        if (name is { Length: > 200 }) name = name[..200];
        var require = Normalize((Value("require") ?? "").Split(',', ';'));
        return new(id, name, require);
    }

    public static IReadOnlyList<string> ParseModInfo(string content) =>
        Normalize(Regex.Matches(content, @"^[ \t]*id[ \t]*=[ \t]*([^\r\n]+?)[ \t]*\r?$", Options | RegexOptions.Multiline, Timeout)
            .Select(match => match.Groups[1].Value));

    /// <summary>Reads Mod IDs from structured Steam metadata or key/value tags.</summary>
    public static IReadOnlyList<string> FromSteamMetadata(string? metadata, IEnumerable<KeyValuePair<string, string>> tags)
    {
        var values = new List<string>();
        if (!string.IsNullOrWhiteSpace(metadata))
        {
            try { values.AddRange(MetadataValues(JsonDocument.Parse(metadata).RootElement)); }
            catch (JsonException) { values.AddRange(FromDescription(metadata)); }
        }
        values.AddRange(tags.Where(tag => IdKey().IsMatch(tag.Key)).Select(tag => tag.Value));
        return Normalize(values.SelectMany(value => value.Split(';', ',')));
    }

    private static IEnumerable<string> MetadataValues(JsonElement element)
    {
        if (element.ValueKind != JsonValueKind.Object) yield break;
        foreach (var property in element.EnumerateObject())
        {
            if (IdKey().IsMatch(property.Name))
            {
                if (property.Value.ValueKind == JsonValueKind.Array)
                    foreach (var item in property.Value.EnumerateArray())
                    {
                        if (item.ValueKind is JsonValueKind.String or JsonValueKind.Number) yield return item.ToString();
                    }
                else if (property.Value.ValueKind is JsonValueKind.String or JsonValueKind.Number) yield return property.Value.ToString();
            }
            else
            {
                foreach (var nested in MetadataValues(property.Value)) yield return nested;
            }
        }
    }

    /// <summary>
    /// Reads Mod ID declarations from a Workshop description (BBCode or HTML). Labels at the start of a line
    /// ("Mod ID: X", "Mod IDs (B42): A; B", or a "Mod ID" heading followed by one id per line) are trusted first.
    /// Inline mentions such as "Requires Foo (Mod ID: Foo)" usually describe dependencies, so they are used only when
    /// the description has no line-level label at all.
    /// </summary>
    public static IReadOnlyList<string> FromDescription(string? description)
    {
        if (string.IsNullOrWhiteSpace(description)) return [];
        var lines = DescriptionText(description).Split('\n').Select(line => line.TrimEnd('\r')).ToArray();
        var values = new List<string>();
        var labelled = new Regex($@"^[\s\p{{P}}\p{{S}}]*{Label}\b{Qualifier}[:=]\s*(.*)$", Options, Timeout);
        var bare = new Regex($@"^[\s\p{{P}}\p{{S}}]*{Label}[\s\p{{P}}\p{{S}}]*$", Options, Timeout);

        for (var index = 0; index < lines.Length; index++)
        {
            var line = lines[index].Trim();
            string value;
            if (labelled.Match(line) is { Success: true } match) value = match.Groups[1].Value.Trim();
            else if (bare.IsMatch(line)) value = "";
            else continue;

            // The ids are listed on the following lines.
            if (value.Length == 0) values.AddRange(FollowingIds(lines, index + 1));
            else values.AddRange(SplitValue(value));
        }

        if (values.Count == 0)
        {
            var inline = new Regex($@"\b{Label}\s*[:=]\s*([^\s;,|()\[\]]+(?:\s*[;,]\s*[^\s;,|()\[\]]+)*)", Options, Timeout);
            foreach (Match match in inline.Matches(string.Join('\n', lines)))
                values.AddRange(SplitValue(match.Groups[1].Value));
        }
        return Normalize(values.Where(LooksLikeModId));
    }

    private static string DescriptionText(string description)
    {
        var text = Regex.Replace(description, @"<br\s*/?\s*>|</?(?:div|p|li|ul|ol|h[1-6]|tr|td|th|table|blockquote|pre)\b[^>]*>", "\n", Options, Timeout);
        text = Regex.Replace(text, "<[^>]*>", "", RegexOptions.None, Timeout);
        text = Regex.Replace(text, $@"\[/?(?:{BlockBbCode})(?:=[^\]\r\n]*)?\]", "\n", Options, Timeout);
        text = Regex.Replace(text, $@"\[/?(?:{InlineBbCode})(?:=[^\]\r\n]*)?\]", "", Options, Timeout);
        return WebUtility.HtmlDecode(text);
    }

    private static IEnumerable<string> FollowingIds(string[] lines, int start)
    {
        var values = new List<string>();
        var stop = new Regex($@"^[\s\p{{P}}\p{{S}}]*(?:{Label}\b|[\p{{L}}\p{{N}} ]{{2,30}}:)", Options, Timeout);
        for (int index = start, taken = 0; index < lines.Length && taken < MaximumFollowLines; index++)
        {
            var line = lines[index].Trim();
            if (line.Length == 0)
            {
                if (values.Count > 0) break;
                continue;
            }
            // Stop at the next "Something:" label (Workshop ID, Map Folder, Requirements...).
            if (stop.IsMatch(line)) break;
            values.AddRange(SplitValue(line));
            taken++;
        }
        return values;
    }

    private static IEnumerable<string> SplitValue(string value)
    {
        // "Mod ID: Foo / Workshop ID: 123" or "Mod ID: Foo | Workshop ID: 123".
        value = Regex.Replace(value, @"(?:^|[\s/|,;-]+)Workshop[ _-]*IDs?\b.*$", "", Options, Timeout);
        foreach (var raw in Regex.Split(value, @"\s*[;,|]\s*|\s+/\s+", RegexOptions.None, Timeout))
        {
            var part = raw.Trim();
            // Strip only a matching pair of quotes: ids such as "'87Trucks" keep their apostrophe.
            part = Regex.Replace(part, "^([\"`“‘])(.+)(?:\\1|”|’)$", "$2", RegexOptions.None, Timeout);
            // "Foo (B42)" or "Foo - build 41" qualifiers; "Arsenal(26)GunFighter" stays intact.
            part = Regex.Replace(part, @"\s+\((?:[^()]*)\)$", "", RegexOptions.None, Timeout);
            part = Regex.Replace(part, @"\s+[-–—]\s+(?:b(?:uild)?\s*4\d[\w.]*|for\s.+)$", "", Options, Timeout);
            part = part.TrimEnd(' ', '\t', '.', ':');
            if (part.Length > 0) yield return part;
        }
    }

    private static bool LooksLikeModId(string value)
    {
        value = value.Trim();
        if (value.Length == 0 || value.Length > 128 || Placeholders.Contains(value)) return false;
        if (Regex.IsMatch(value, @"://|^www\.|\bsteamcommunity\.com\b", Options, Timeout)) return false;
        return Regex.Split(value, @"\s+").Length <= MaximumIdWords;
    }

    private static IReadOnlyList<string> Normalize(IEnumerable<string> values) =>
        values.Select(value => value.Trim().TrimStart('\\')).Where(IsValidModId).Distinct(StringComparer.Ordinal).ToArray();

    [GeneratedRegex(@"^(?:mod[ _-]?)?ids?$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex IdKey();
}
