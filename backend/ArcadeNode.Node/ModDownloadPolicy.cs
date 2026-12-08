using System.Text.RegularExpressions;

namespace ArcadeNode.Transfers;

/// <summary>
/// What the panel may ask a node to download into a game volume. The panel and the node both apply it: the panel
/// to give a clear answer, the node because it must never trust the caller with an arbitrary URL.
/// </summary>
internal static partial class ModDownloadPolicy
{
    public const long MaximumBytes = 256L * 1024 * 1024;
    public const string Directory = "mods";
    public const int TimeoutSeconds = 300;

    private static readonly string[] TrustedHosts = ["edge.forgecdn.net", "mediafiles.forgecdn.net", "media.forgecdn.net"];

    /// <summary>HTTPS on the default port, a CurseForge CDN host, no credentials. Redirects are never followed.</summary>
    public static bool IsTrustedUrl(string? url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var uri) && uri.Scheme == Uri.UriSchemeHttps && uri.IsDefaultPort &&
        uri.UserInfo.Length == 0 && uri.Fragment.Length == 0 && TrustedHosts.Contains(uri.Host, StringComparer.OrdinalIgnoreCase);

    /// <summary>A plain .jar or .zip name with no path, no leading dot and a conservative character set.</summary>
    public static bool IsValidFileName(string? name) => name is { Length: > 0 and <= 200 } && FileName().IsMatch(name);

    [GeneratedRegex(@"^[A-Za-z0-9][A-Za-z0-9._+\-\[\]() ]*\.(?:jar|zip)\z", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant)]
    private static partial Regex FileName();
}
