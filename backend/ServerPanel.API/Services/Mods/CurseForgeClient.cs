using System.Globalization;
using System.Net;
using System.Text.Json;
using Microsoft.Extensions.Caching.Memory;

namespace ServerPanel.API.Services.Mods;

public sealed record CurseForgeMod(int Id, string Name, string Slug, string Summary, string? Logo, long Downloads,
    IReadOnlyList<string> Authors, string? Url);

public sealed record CurseForgeFile(int Id, int ModId, string DisplayName, string FileName, string Release, DateTime? Date,
    long Length, string? DownloadUrl, string? Sha1, IReadOnlyList<string> GameVersions);

public sealed record CurseForgeSearch(IReadOnlyList<CurseForgeMod> Items, int Index, int PageSize, int Total);

public sealed class CurseForgeException(int status, string message) : Exception(message)
{
    public int Status { get; } = status;
}

/// <summary>
/// Reads Minecraft Java mods from the CurseForge API. It needs an API key (<c>CurseForge:ApiKey</c>), which the
/// administrator gets from the CurseForge developer console; without one every call says it is not configured.
/// </summary>
public sealed class CurseForgeClient(IHttpClientFactory clients, IMemoryCache cache, IConfiguration configuration)
{
    private const int MinecraftGameId = 432;
    private const int ModClassId = 6;
    private const int PageSize = 20;

    public bool IsConfigured => !string.IsNullOrWhiteSpace(configuration["CurseForge:ApiKey"]);

    /// <summary>Loader ids used by CurseForge. Plugin servers (Paper, Spigot…) are not mod loaders.</summary>
    public static int? LoaderType(string? loader) => loader switch
    {
        "forge" => 1, "fabric" => 4, "quilt" => 5, "neoforge" => 6, _ => null
    };

    public static int SortField(string? sort) => sort switch { "updated" => 3, "name" => 4, "popularity" => 2, _ => 6 };

    public async Task<CurseForgeSearch> SearchAsync(string query, string version, int loaderType, int index, string? sort, CancellationToken token)
    {
        index = Math.Clamp(index, 0, 9980);
        query = query.Trim();
        if (query.Length > 100) throw new CurseForgeException(400, "The search is too long.");
        var key = $"cf:search:{version}:{loaderType}:{index}:{sort}:{query.ToLowerInvariant()}";
        return (await cache.GetOrCreateAsync(key, async entry =>
        {
            entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(3);
            var parameters = new Dictionary<string, string>
            {
                ["gameId"] = MinecraftGameId.ToString(CultureInfo.InvariantCulture), ["classId"] = ModClassId.ToString(CultureInfo.InvariantCulture),
                ["sortField"] = SortField(sort).ToString(CultureInfo.InvariantCulture), ["sortOrder"] = "desc",
                ["index"] = index.ToString(CultureInfo.InvariantCulture), ["pageSize"] = PageSize.ToString(CultureInfo.InvariantCulture),
                ["gameVersion"] = version, ["modLoaderType"] = loaderType.ToString(CultureInfo.InvariantCulture),
            };
            if (query.Length > 0) parameters["searchFilter"] = query;
            using var document = await GetAsync("/v1/mods/search", parameters, token);
            var root = document.RootElement;
            var items = root.TryGetProperty("data", out var data) && data.ValueKind == JsonValueKind.Array
                ? data.EnumerateArray().Where(item => item.ValueKind == JsonValueKind.Object).Select(ReadMod).Where(item => item.Id > 0).ToArray() : [];
            var total = items.Length;
            if (root.TryGetProperty("pagination", out var pagination) && pagination.TryGetProperty("totalCount", out var count) && count.TryGetInt32(out var parsed)) total = parsed;
            return new CurseForgeSearch(items, index, PageSize, total);
        }))!;
    }

    /// <summary>Files of a mod that are available and were built for exactly this Minecraft version and loader.</summary>
    public async Task<IReadOnlyList<CurseForgeFile>> FilesAsync(int modId, string version, int loaderType, CancellationToken token)
    {
        if (modId <= 0) throw new CurseForgeException(400, "Invalid mod.");
        var key = $"cf:files:{modId}:{version}:{loaderType}";
        return (await cache.GetOrCreateAsync<IReadOnlyList<CurseForgeFile>>(key, async entry =>
        {
            entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(3);
            using var document = await GetAsync($"/v1/mods/{modId}/files", new Dictionary<string, string>
            {
                ["gameVersion"] = version, ["modLoaderType"] = loaderType.ToString(CultureInfo.InvariantCulture), ["pageSize"] = "50",
            }, token);
            if (!document.RootElement.TryGetProperty("data", out var data) || data.ValueKind != JsonValueKind.Array) return [];
            return data.EnumerateArray().Where(item => item.ValueKind == JsonValueKind.Object && Bool(item, "isAvailable"))
                .Select(ReadFile).Where(file => file.Id > 0 && file.GameVersions.Contains(version, StringComparer.Ordinal))
                .OrderByDescending(file => file.Date).ToArray();
        }))!;
    }

    /// <summary>The address of a file whose author disabled third-party downloads in the file listing.</summary>
    public async Task<string?> DownloadUrlAsync(int modId, int fileId, CancellationToken token)
    {
        using var document = await GetAsync($"/v1/mods/{modId}/files/{fileId}/download-url", [], token);
        return document.RootElement.TryGetProperty("data", out var data) && data.ValueKind == JsonValueKind.String ? data.GetString() : null;
    }

    private async Task<JsonDocument> GetAsync(string route, Dictionary<string, string> query, CancellationToken token)
    {
        var apiKey = configuration["CurseForge:ApiKey"];
        if (string.IsNullOrWhiteSpace(apiKey)) throw new CurseForgeException(501, "CurseForge is not configured by the administrator.");
        var uri = query.Count == 0 ? route : route + "?" + string.Join('&', query.Select(pair => $"{Uri.EscapeDataString(pair.Key)}={Uri.EscapeDataString(pair.Value)}"));
        var client = clients.CreateClient("CurseForge");
        using var request = new HttpRequestMessage(HttpMethod.Get, uri);
        request.Headers.Add("x-api-key", apiKey);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(TimeSpan.FromSeconds(25));
        try
        {
            using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            if (!response.IsSuccessStatusCode)
            {
                throw response.StatusCode switch
                {
                    HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden => new CurseForgeException(502, "CurseForge rejected the configured API key."),
                    HttpStatusCode.NotFound => new CurseForgeException(404, "CurseForge did not find that mod."),
                    HttpStatusCode.TooManyRequests => new CurseForgeException(429, "CurseForge is rate limiting requests. Try again shortly."),
                    _ => new CurseForgeException(502, "CurseForge is temporarily unavailable.")
                };
            }
            if (response.Content.Headers.ContentLength > 4 * 1024 * 1024) throw new CurseForgeException(502, "CurseForge returned an unexpectedly large response.");
            return await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync(timeout.Token), cancellationToken: timeout.Token);
        }
        catch (Exception error) when (error is HttpRequestException or JsonException)
        {
            throw new CurseForgeException(502, "CurseForge is temporarily unavailable.");
        }
        catch (OperationCanceledException) when (!token.IsCancellationRequested)
        {
            throw new CurseForgeException(504, "CurseForge took too long to answer.");
        }
    }

    private static CurseForgeMod ReadMod(JsonElement item)
    {
        var authors = item.TryGetProperty("authors", out var list) && list.ValueKind == JsonValueKind.Array
            ? list.EnumerateArray().Select(author => Text(author, "name")).Where(name => name.Length > 0).Take(5).ToArray() : [];
        var logo = item.TryGetProperty("logo", out var image) && image.ValueKind == JsonValueKind.Object ? Text(image, "thumbnailUrl") : "";
        var site = item.TryGetProperty("links", out var links) && links.ValueKind == JsonValueKind.Object ? Text(links, "websiteUrl") : "";
        return new(Int(item, "id"), Truncate(Text(item, "name"), 120), Text(item, "slug"), Truncate(Text(item, "summary"), 400),
            Uri.TryCreate(logo, UriKind.Absolute, out var logoUri) && logoUri.Scheme == Uri.UriSchemeHttps ? logo : null,
            item.TryGetProperty("downloadCount", out var downloads) && downloads.TryGetInt64(out var count) ? count : 0, authors,
            Uri.TryCreate(site, UriKind.Absolute, out var siteUri) && siteUri.Scheme == Uri.UriSchemeHttps ? site : null);
    }

    private static CurseForgeFile ReadFile(JsonElement item)
    {
        string? sha1 = null;
        if (item.TryGetProperty("hashes", out var hashes) && hashes.ValueKind == JsonValueKind.Array)
            foreach (var hash in hashes.EnumerateArray())
                if (Int(hash, "algo") == 1 && Text(hash, "value") is { Length: 40 } value && value.All(char.IsAsciiHexDigit)) sha1 = value.ToLowerInvariant();
        var versions = item.TryGetProperty("gameVersions", out var list) && list.ValueKind == JsonValueKind.Array
            ? list.EnumerateArray().Select(version => version.GetString() ?? "").Where(version => version.Length > 0).ToArray() : [];
        var url = Text(item, "downloadUrl");
        return new(Int(item, "id"), Int(item, "modId"), Truncate(Text(item, "displayName"), 200), Text(item, "fileName"),
            Int(item, "releaseType") switch { 1 => "release", 2 => "beta", _ => "alpha" },
            item.TryGetProperty("fileDate", out var date) && date.TryGetDateTime(out var parsed) ? parsed : null,
            item.TryGetProperty("fileLength", out var length) && length.TryGetInt64(out var bytes) ? bytes : 0,
            url.Length > 0 ? url : null, sha1, versions);
    }

    private static string Text(JsonElement element, string name) =>
        element.ValueKind == JsonValueKind.Object && element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() ?? "" : "";

    private static int Int(JsonElement element, string name) =>
        element.ValueKind == JsonValueKind.Object && element.TryGetProperty(name, out var value) && value.TryGetInt32(out var number) ? number : 0;

    private static bool Bool(JsonElement element, string name) =>
        element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.True;

    private static string Truncate(string value, int length) => value.Length <= length ? value : value[..length];
}
