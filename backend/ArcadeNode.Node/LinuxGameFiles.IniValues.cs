using System.Text;
using System.Text.RegularExpressions;

namespace ArcadeNode.Node;

/// <summary>
/// Targeted reads and writes of <c>Key=Value</c> lines in a game's .ini file. Unlike the 8 KiB text editor this
/// can handle a full Project Zomboid server.ini (long mod lists included) and changes only the named keys.
/// </summary>
public sealed partial class LinuxGameFiles
{
    private const int MaximumIniBytes = 1024 * 1024;
    private const int MaximumIniValueCharacters = 16 * 1024;
    private const int MaximumIniKeys = 8;

    [GeneratedRegex("^[A-Za-z][A-Za-z0-9_]{0,63}$")]
    private static partial Regex IniKey();

    private static void RequireIniPath(string relativePath)
    {
        if (!relativePath.EndsWith(".ini", StringComparison.OrdinalIgnoreCase))
            throw new ArgumentException("Only .ini files can be edited by key.", nameof(relativePath));
    }

    private static string ReadIniText(FileStream file)
    {
        if (file.Length > MaximumIniBytes) throw new ArgumentException("The .ini file is too large.");
        var bytes = new byte[(int)file.Length];
        file.ReadExactly(bytes);
        // Strict UTF-8: a file in another encoding must not be silently corrupted by a rewrite.
        return new UTF8Encoding(false, true).GetString(bytes).TrimStart('﻿');
    }

    /// <summary>
    /// Returns the value of each requested key (<c>null</c> when the file does not set it) and the SHA-256 of the
    /// text, which a later <see cref="SetIniValuesAsync"/> can pass to detect that the file changed in between.
    /// </summary>
    public async Task<(Dictionary<string, string?> Values, string Sha256)> ReadIniValuesAsync(string relativePath, IReadOnlyCollection<string> keys, CancellationToken token)
    {
        RequireIniPath(relativePath);
        if (keys.Count is < 1 or > MaximumIniKeys || keys.Any(key => !IniKey().IsMatch(key)))
            throw new ArgumentException("Choose up to eight valid keys.", nameof(keys));
        token.ThrowIfCancellationRequested();
        await using var file = OpenRead(relativePath);
        var text = ReadIniText(file);
        var lines = text.Split('\n');
        var found = new Dictionary<string, string?>(StringComparer.Ordinal);
        foreach (var key in keys)
        {
            var prefix = new Regex($@"^\s*{Regex.Escape(key)}\s*=(.*)$");
            string? value = null;
            foreach (var line in lines)
            {
                if (prefix.Match(line.TrimEnd('\r')) is { Success: true } match) { value = match.Groups[1].Value.Trim(); break; }
            }
            found[key] = value;
        }
        return (found, Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(Encoding.UTF8.GetBytes(text))));
    }

    /// <summary>
    /// Sets the given keys, adding a line when a key is missing and leaving every other line untouched. Returns
    /// <c>false</c> when <paramref name="expectedSha256"/> no longer matches the file (it changed since it was read).
    /// </summary>
    public async Task<bool> SetIniValuesAsync(string relativePath, IReadOnlyDictionary<string, string> values, string? expectedSha256,
        CancellationToken token)
    {
        RequireIniPath(relativePath);
        if (values.Count is < 1 or > MaximumIniKeys || values.Any(pair => !IniKey().IsMatch(pair.Key) ||
            pair.Value.Length > MaximumIniValueCharacters || pair.Value.Any(character => character is '\r' or '\n' or '\0')))
            throw new ArgumentException("Choose up to eight valid keys with single-line values.", nameof(values));
        if (expectedSha256 is not null && (expectedSha256.Length != 64 || !expectedSha256.All(char.IsAsciiHexDigit)))
            throw new ArgumentException("Invalid checksum.", nameof(expectedSha256));

        await _edits.WaitAsync(token);
        try
        {
            string text;
            await using (var current = OpenRead(relativePath))
            {
                text = ReadIniText(current);
                if (expectedSha256 is not null &&
                    !Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(Encoding.UTF8.GetBytes(text)))
                        .Equals(expectedSha256, StringComparison.OrdinalIgnoreCase))
                    return false;
            }

            var eol = text.Contains("\r\n", StringComparison.Ordinal) ? "\r\n" : "\n";
            var lines = text.Split('\n').Select(line => line.TrimEnd('\r')).ToList();
            foreach (var (key, value) in values)
            {
                var prefix = new Regex($@"^\s*{Regex.Escape(key)}\s*=");
                var index = lines.FindIndex(line => prefix.IsMatch(line));
                if (index >= 0) lines[index] = $"{key}={value}";
                else
                {
                    // Keep a trailing newline at the end of the file when the new line is appended.
                    var at = lines.Count > 0 && lines[^1].Length == 0 ? lines.Count - 1 : lines.Count;
                    lines.Insert(at, $"{key}={value}");
                }
            }
            var content = new UTF8Encoding(false).GetBytes(string.Join(eol, lines));
            if (content.Length > MaximumIniBytes) throw new ArgumentException("The .ini file would become too large.");
            return await PublishAsync(relativePath, (file, cancellation) => file.WriteAsync(content, cancellation).AsTask(),
                replacing: true, token);
        }
        finally { _edits.Release(); }
    }
}
