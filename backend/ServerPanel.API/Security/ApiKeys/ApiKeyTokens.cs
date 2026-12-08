using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using ServerPanel.API.Models;

namespace ServerPanel.API.Security.ApiKeys;

/// <summary>The parts of the panel an application key can be granted. Personal keys are not split by resource.</summary>
public static class ApiResources
{
    public const string Servers = "servers";
    public const string Nodes = "nodes";
    public const string Users = "users";
    public const string Eggs = "eggs";
    public const string Migrations = "migrations";
    public const string Audit = "audit";
    /// <summary>Ordering and managing servers on behalf of customers (the sales site). Reaches only what the key itself created.</summary>
    public const string Provisioning = "provisioning";
    /// <summary>Reading one's own profile with a personal key.</summary>
    public const string Account = "account";

    public static readonly IReadOnlyList<string> Grantable = [Servers, Nodes, Users, Eggs, Migrations, Audit, Provisioning];
}

/// <summary>Token format: <c>anp_&lt;identifier&gt;.&lt;secret&gt;</c> (personal) or <c>ana_&lt;identifier&gt;.&lt;secret&gt;</c> (application).</summary>
public static class ApiKeyTokens
{
    public const string PersonalPrefix = "anp_";
    public const string ApplicationPrefix = "ana_";
    private const int IdentifierLength = 16;
    private const int SecretBytes = 32;
    private const string IdentifierAlphabet = "abcdefghjkmnpqrstuvwxyz23456789";

    public sealed record Parsed(ApiKeyKind Kind, string Identifier, string Secret);
    public sealed record Created(string Token, string Identifier, string TokenHash);

    public static Created Generate(ApiKeyKind kind)
    {
        var identifier = new string(Enumerable.Range(0, IdentifierLength)
            .Select(_ => IdentifierAlphabet[RandomNumberGenerator.GetInt32(IdentifierAlphabet.Length)]).ToArray());
        var secret = Base64Url(RandomNumberGenerator.GetBytes(SecretBytes));
        var prefix = kind == ApiKeyKind.Application ? ApplicationPrefix : PersonalPrefix;
        return new($"{prefix}{identifier}.{secret}", identifier, Hash(secret));
    }

    /// <summary>Splits a token without touching the database. Anything malformed returns <c>null</c>.</summary>
    public static Parsed? TryParse(string? token)
    {
        if (string.IsNullOrEmpty(token) || token.Length > 128) return null;
        ApiKeyKind kind;
        if (token.StartsWith(PersonalPrefix, StringComparison.Ordinal)) kind = ApiKeyKind.Personal;
        else if (token.StartsWith(ApplicationPrefix, StringComparison.Ordinal)) kind = ApiKeyKind.Application;
        else return null;
        var rest = token[4..];
        var dot = rest.IndexOf('.');
        if (dot != IdentifierLength) return null;
        var identifier = rest[..dot];
        var secret = rest[(dot + 1)..];
        if (identifier.Any(character => !IdentifierAlphabet.Contains(character)) || secret.Length != 43 ||
            secret.Any(character => !(char.IsAsciiLetterOrDigit(character) || character is '-' or '_'))) return null;
        return new(kind, identifier, secret);
    }

    public static string Hash(string secret) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(secret)));

    public static bool Matches(string secret, string expectedHash) =>
        expectedHash.Length == 64 && CryptographicOperations.FixedTimeEquals(
            Encoding.ASCII.GetBytes(Hash(secret)), Encoding.ASCII.GetBytes(expectedHash));

    private static string Base64Url(byte[] bytes) => Convert.ToBase64String(bytes).TrimEnd('=').Replace('+', '-').Replace('/', '_');
}

/// <summary>IP allow-list entries: a single address or a CIDR range, IPv4 or IPv6.</summary>
public static class ApiKeyIpList
{
    private const int MaximumEntries = 20;

    /// <summary>Validates and normalizes user input. Returns <c>null</c> when an entry is not an address or range.</summary>
    public static string[]? Normalize(IEnumerable<string>? entries)
    {
        var list = (entries ?? []).Select(entry => entry.Trim()).Where(entry => entry.Length > 0).Distinct(StringComparer.Ordinal).ToArray();
        if (list.Length > MaximumEntries) return null;
        var normalized = new List<string>();
        foreach (var entry in list)
        {
            if (entry.Length > 64) return null;
            if (entry.Contains('/'))
            {
                if (!IPNetwork.TryParse(entry, out var network)) return null;
                normalized.Add(network.ToString());
            }
            else
            {
                if (!IPAddress.TryParse(entry, out var address)) return null;
                normalized.Add(address.ToString());
            }
        }
        return normalized.ToArray();
    }

    public static bool Allows(string? json, IPAddress? address)
    {
        var entries = Parse(json);
        if (entries.Length == 0) return true;
        if (address is null) return false;
        if (address.IsIPv4MappedToIPv6) address = address.MapToIPv4();
        foreach (var entry in entries)
        {
            if (entry.Contains('/'))
            {
                if (IPNetwork.TryParse(entry, out var network) && network.Contains(address)) return true;
            }
            else if (IPAddress.TryParse(entry, out var single) && single.Equals(address)) return true;
        }
        return false;
    }

    public static string[] Parse(string? json)
    {
        if (string.IsNullOrWhiteSpace(json)) return [];
        try { return JsonSerializer.Deserialize<string[]>(json) ?? []; }
        catch (JsonException) { return []; }
    }
}

public static class ApiKeyPermissions
{
    public static Dictionary<string, ApiAccessLevel> Parse(string? json)
    {
        var result = new Dictionary<string, ApiAccessLevel>(StringComparer.Ordinal);
        if (string.IsNullOrWhiteSpace(json)) return result;
        try
        {
            foreach (var (resource, level) in JsonSerializer.Deserialize<Dictionary<string, string>>(json) ?? [])
            {
                if (ApiResources.Grantable.Contains(resource) && Enum.TryParse<ApiAccessLevel>(level, ignoreCase: true, out var parsed) &&
                    parsed != ApiAccessLevel.None && Enum.IsDefined(parsed))
                    result[resource] = parsed;
            }
        }
        catch (JsonException) { }
        return result;
    }

    /// <summary>Validates what a SuperAdmin submitted. Unknown resources or levels are rejected, not ignored.</summary>
    public static Dictionary<string, ApiAccessLevel>? Validate(IReadOnlyDictionary<string, string>? requested)
    {
        if (requested is null || requested.Count == 0) return null;
        var result = new Dictionary<string, ApiAccessLevel>(StringComparer.Ordinal);
        foreach (var (resource, level) in requested)
        {
            if (!ApiResources.Grantable.Contains(resource) || !Enum.TryParse<ApiAccessLevel>(level, ignoreCase: true, out var parsed) ||
                !Enum.IsDefined(parsed)) return null;
            if (parsed != ApiAccessLevel.None) result[resource] = parsed;
        }
        return result.Count == 0 ? null : result;
    }

    public static string Serialize(Dictionary<string, ApiAccessLevel> permissions) =>
        JsonSerializer.Serialize(permissions.ToDictionary(pair => pair.Key, pair => pair.Value.ToString().ToLowerInvariant()));

    /// <summary>Compact claim value, for example <c>servers:2,nodes:1</c>.</summary>
    public static string ToClaim(Dictionary<string, ApiAccessLevel> permissions) =>
        string.Join(',', permissions.Select(pair => $"{pair.Key}:{(int)pair.Value}"));

    public static ApiAccessLevel FromClaim(string? claim, string resource)
    {
        foreach (var part in (claim ?? "").Split(',', StringSplitOptions.RemoveEmptyEntries))
        {
            var pieces = part.Split(':');
            if (pieces.Length == 2 && pieces[0] == resource && int.TryParse(pieces[1], out var level) && Enum.IsDefined((ApiAccessLevel)level))
                return (ApiAccessLevel)level;
        }
        return ApiAccessLevel.None;
    }
}
