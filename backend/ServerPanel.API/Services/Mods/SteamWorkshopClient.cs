using System.Globalization;
using System.Net;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Caching.Memory;

namespace ServerPanel.API.Services.Mods;

public sealed record WorkshopItem(string WorkshopId, string Name, string? Image, string Description, IReadOnlyList<string> Tags,
    long? Subscriptions, double? Score, string? CreatorId, long? UpdatedAt, IReadOnlyList<string> ModIds, string ModIdSource,
    int FileType, int AppId);

public sealed record WorkshopCollection(string CollectionId, string Name, int Total, IReadOnlyList<WorkshopItem> Items,
    IReadOnlyList<string> UnavailableIds);

public sealed record WorkshopSearch(IReadOnlyList<WorkshopItem> Items, int Total, int Page, int PerPage, bool Direct);

/// <summary>A Steam Workshop failure with a status the panel can pass on.</summary>
public sealed class WorkshopException(int status, string message) : Exception(message)
{
    public int Status { get; } = status;
}

/// <summary>
/// Reads public Project Zomboid Workshop data. Item and collection lookups need no key. Text search and browsing use the
/// Steam Web API when <c>Steam:WebApiKey</c> is set, and otherwise the item list of the public Workshop page, so the
/// catalog works on a fresh installation.
/// </summary>
public sealed partial class SteamWorkshopClient(IHttpClientFactory clients, IMemoryCache cache, IConfiguration configuration)
{
    public const int ProjectZomboidAppId = 108600;
    private const int MaximumCollectionItems = 500;
    private const int DetailsBatch = 100;
    private const int MaximumPerPage = 50;
    private const int PublicPageSize = 30;
    private const int MaximumResponseBytes = 8 * 1024 * 1024;

    /// <summary>Extracts the Workshop item number from a number or a steamcommunity.com sharedfiles link.</summary>
    public static string? DirectWorkshopId(string? query)
    {
        query = query?.Trim();
        if (string.IsNullOrEmpty(query)) return null;
        if (ZomboidModIds.IsWorkshopId(query)) return query;
        if (!Uri.TryCreate(query, UriKind.Absolute, out var uri) || uri.Scheme is not ("http" or "https")) return null;
        if (!uri.Host.Equals("steamcommunity.com", StringComparison.OrdinalIgnoreCase) &&
            !uri.Host.Equals("www.steamcommunity.com", StringComparison.OrdinalIgnoreCase)) return null;
        if (uri.AbsolutePath.TrimEnd('/') != "/sharedfiles/filedetails") return null;
        var id = System.Web.HttpUtility.ParseQueryString(uri.Query)["id"]?.Trim();
        return ZomboidModIds.IsWorkshopId(id) ? id : null;
    }

    public static bool LooksLikeUrl(string query) => UrlStart().IsMatch(query);

    public async Task<WorkshopSearch> LookupAsync(string query, int page, int perPage, CancellationToken token)
    {
        query = query.Trim();
        perPage = Math.Clamp(perPage, 10, MaximumPerPage);
        page = Math.Max(1, page);
        if (DirectWorkshopId(query) is { } id)
        {
            var item = (await DetailsAsync([id], token)).FirstOrDefault();
            if (item is null || item.WorkshopId != id) throw new WorkshopException(404, "The Steam Workshop item was not found or is private or deleted.");
            if (item.AppId != ProjectZomboidAppId) throw new WorkshopException(422, "This Workshop item is not for Project Zomboid.");
            return new([item], 1, 1, perPage, true);
        }
        if (LooksLikeUrl(query)) throw new WorkshopException(400, "The Steam Workshop link is invalid.");
        return await SearchAsync(query, page, perPage, token);
    }

    public async Task<IReadOnlyList<WorkshopItem>> DetailsAsync(IEnumerable<string> workshopIds, CancellationToken token)
    {
        var ids = workshopIds.Where(ZomboidModIds.IsWorkshopId).Distinct(StringComparer.Ordinal).Take(MaximumCollectionItems).ToArray();
        var items = new List<WorkshopItem>();
        foreach (var batch in ids.Chunk(DetailsBatch))
        {
            var key = "workshop:details:" + string.Join(',', batch);
            var found = await cache.GetOrCreateAsync(key, async entry =>
            {
                entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(10);
                var form = new List<KeyValuePair<string, string>> { new("itemcount", batch.Length.ToString(CultureInfo.InvariantCulture)) };
                for (var index = 0; index < batch.Length; index++) form.Add(new($"publishedfileids[{index}]", batch[index]));
                using var document = await SendAsync(HttpMethod.Post, "/ISteamRemoteStorage/GetPublishedFileDetails/v1/", form, null, token);
                return Records(document.RootElement, "publishedfiledetails").Where(Successful).Select(Transform).ToArray();
            });
            items.AddRange(found!);
        }
        return items;
    }

    public async Task<WorkshopCollection> CollectionAsync(string link, CancellationToken token)
    {
        var collectionId = DirectWorkshopId(link) ?? throw new WorkshopException(400, "Paste a valid Steam Workshop collection link or number.");
        var collection = (await DetailsAsync([collectionId], token)).FirstOrDefault();
        if (collection is null || collection.WorkshopId != collectionId)
            throw new WorkshopException(404, "This Workshop link does not point to a public collection.");
        if (collection.AppId != ProjectZomboidAppId)
            throw new WorkshopException(422, "Only Project Zomboid Workshop collections can be imported.");

        var key = "workshop:collection:" + collectionId;
        var children = await cache.GetOrCreateAsync(key, async entry =>
        {
            entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(5);
            using var document = await SendAsync(HttpMethod.Post, "/ISteamRemoteStorage/GetCollectionDetails/v1/",
                [new("collectioncount", "1"), new("publishedfileids[0]", collectionId)], null, token);
            return CollectionChildren(document.RootElement, collectionId);
        });

        // Nested collections (filetype 2) are skipped: only real items can be installed.
        var itemIds = children!.Where(child => child.FileType != 2).Select(child => child.Id).ToArray();
        var resolved = (await DetailsAsync(itemIds, token)).Where(item => item.AppId == ProjectZomboidAppId && item.FileType != 2)
            .ToDictionary(item => item.WorkshopId);
        var items = new List<WorkshopItem>();
        var unavailable = new List<string>();
        foreach (var child in children!)
        {
            if (resolved.TryGetValue(child.Id, out var item)) items.Add(item);
            else unavailable.Add(child.Id);
        }
        return new(collectionId, collection.Name, children!.Length, items, unavailable);
    }

    /// <summary>Steam query types for the catalog tabs (IPublishedFileService/QueryFiles).</summary>
    public static readonly IReadOnlyDictionary<string, string> BrowseModes = new Dictionary<string, string>
    {
        ["trending"] = "3", ["most_subscribed"] = "9", ["recent"] = "21",
    };

    /// <summary>Lists the Project Zomboid catalog, optionally restricted to items carrying all of <paramref name="tags"/>.</summary>
    public Task<WorkshopSearch> BrowseAsync(string mode, int page, int perPage, IReadOnlyList<string> tags, CancellationToken token)
    {
        if (!BrowseModes.TryGetValue(mode, out var queryType)) throw new WorkshopException(400, "Unknown catalog view.");
        return QueryAsync(queryType, "", Math.Max(1, page), Math.Clamp(perPage, 10, MaximumPerPage), tags, token);
    }

    public Task<WorkshopSearch> SearchAsync(string query, int page, int perPage, CancellationToken token) =>
        QueryAsync(query.Length == 0 ? "3" : "12", query, page, perPage, [], token);

    private async Task<WorkshopSearch> QueryAsync(string queryType, string query, int page, int perPage, IReadOnlyList<string> tags,
        CancellationToken token)
    {
        var apiKey = configuration["Steam:WebApiKey"];
        var filter = string.Join(',', tags.Select(tag => tag.Trim()).Where(tag => tag.Length is > 0 and <= 64 && !tag.Contains(','))
            .Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal).Take(8));
        var key = $"workshop:search:{queryType}:{query.ToLowerInvariant()}:{filter}:{page}:{perPage}";
        return (await cache.GetOrCreateAsync(key, async entry =>
        {
            entry.AbsoluteExpirationRelativeToNow = TimeSpan.FromMinutes(2);
            if (string.IsNullOrWhiteSpace(apiKey)) return await PublicSearchAsync(queryType, query, page, filter, token);
            var parameters = new Dictionary<string, string>
            {
                ["key"] = apiKey, ["query_type"] = queryType, ["page"] = page.ToString(CultureInfo.InvariantCulture),
                ["numperpage"] = perPage.ToString(CultureInfo.InvariantCulture),
                ["creator_appid"] = ProjectZomboidAppId.ToString(CultureInfo.InvariantCulture),
                ["appid"] = ProjectZomboidAppId.ToString(CultureInfo.InvariantCulture),
                ["search_text"] = query, ["cache_max_age_seconds"] = "120", ["return_details"] = "true", ["return_metadata"] = "true",
                ["return_kv_tags"] = "true", ["return_tags"] = "true", ["return_vote_data"] = "true",
            };
            if (queryType == "3") parameters["days"] = "7";
            if (filter.Length > 0)
            {
                parameters["requiredtags"] = filter;
                parameters["match_all_tags"] = "true";
            }
            using var document = await SendAsync(HttpMethod.Get, "/IPublishedFileService/QueryFiles/v1/", null, parameters, token);
            var items = Records(document.RootElement, "publishedfiledetails").Select(Transform)
                .Where(item => item.WorkshopId.Length > 0 && item.AppId == ProjectZomboidAppId && item.FileType != 2).ToArray();
            var total = document.RootElement.TryGetProperty("response", out var response) && response.TryGetProperty("total", out var count) &&
                count.TryGetInt32(out var value) ? value : items.Length;
            return new WorkshopSearch(items, total, page, perPage, false);
        }))!;
    }

    /// <summary>The same listing without a key: item numbers from the public page, details from the keyless endpoint.</summary>
    private async Task<WorkshopSearch> PublicSearchAsync(string queryType, string query, int page, string filter, CancellationToken token)
    {
        var sort = queryType switch { "9" => "totaluniquesubscribers", "21" => "lastupdated", "12" => "textsearch", _ => "trend" };
        var uri = new StringBuilder($"https://steamcommunity.com/workshop/browse/?appid={ProjectZomboidAppId}&section=readytouseitems&browsesort={sort}&p={page}");
        if (sort == "trend") uri.Append("&days=7");
        if (query.Length > 0) uri.Append("&searchtext=").Append(Uri.EscapeDataString(query));
        foreach (var tag in filter.Split(',', StringSplitOptions.RemoveEmptyEntries)) uri.Append("&requiredtags%5B%5D=").Append(Uri.EscapeDataString(tag));

        var (ids, total) = ParseBrowsePage(await ReadPageAsync(uri.ToString(), token));
        var found = (await DetailsAsync(ids, token)).Where(item => item.AppId == ProjectZomboidAppId && item.FileType != 2)
            .ToDictionary(item => item.WorkshopId);
        var items = ids.Where(found.ContainsKey).Select(id => found[id]).ToArray();
        return new(items, total, page, PublicPageSize, false);
    }

    /// <summary>The item numbers, in Steam's order, and the total of a public Workshop browse page.</summary>
    public static (string[] Ids, int Total) ParseBrowsePage(string html)
    {
        // The results travel as JSON inside a script string, so every quote carries one or more backslashes.
        var total = BrowseTotal().Match(html);
        if (!total.Success || !int.TryParse(total.Groups[1].Value, NumberStyles.None, CultureInfo.InvariantCulture, out var count))
            throw new WorkshopException(502, "The Steam Workshop page could not be read.");
        var ids = BrowseItem().Matches(html).Select(match => match.Groups[1].Value).Distinct(StringComparer.Ordinal)
            .Take(PublicPageSize).ToArray();
        if (ids.Length == 0 && count > 0 && !html.Contains("results", StringComparison.Ordinal))
            throw new WorkshopException(502, "The Steam Workshop page could not be read.");
        return (ids, count);
    }

    private async Task<string> ReadPageAsync(string uri, CancellationToken token)
    {
        var client = clients.CreateClient("SteamWorkshop");
        using var request = new HttpRequestMessage(HttpMethod.Get, uri);
        request.Headers.UserAgent.ParseAdd("ArcadeNode");
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(TimeSpan.FromSeconds(20));
        try
        {
            using var response = await client.SendAsync(request, HttpCompletionOption.ResponseContentRead, timeout.Token);
            if (response.StatusCode == HttpStatusCode.TooManyRequests)
                throw new WorkshopException(429, "Steam is rate limiting requests. Try again shortly.");
            if (!response.IsSuccessStatusCode || response.Content.Headers.ContentLength > MaximumResponseBytes)
                throw new WorkshopException(502, "The Steam Workshop is temporarily unavailable.");
            return await response.Content.ReadAsStringAsync(timeout.Token);
        }
        catch (HttpRequestException)
        {
            throw new WorkshopException(502, "The Steam Workshop is temporarily unavailable.");
        }
        catch (OperationCanceledException) when (!token.IsCancellationRequested)
        {
            throw new WorkshopException(504, "The Steam Workshop took too long to answer.");
        }
    }

    private async Task<JsonDocument> SendAsync(HttpMethod method, string route, List<KeyValuePair<string, string>>? form,
        Dictionary<string, string>? query, CancellationToken token)
    {
        var client = clients.CreateClient("SteamWorkshop");
        var uri = query is null ? route : route + "?" + string.Join('&', query.Select(pair => $"{Uri.EscapeDataString(pair.Key)}={Uri.EscapeDataString(pair.Value)}"));
        using var request = new HttpRequestMessage(method, uri);
        if (form is not null) request.Content = new FormUrlEncodedContent(form);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(TimeSpan.FromSeconds(20));
        try
        {
            using var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            if (!response.IsSuccessStatusCode)
            {
                throw response.StatusCode switch
                {
                    HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden => new WorkshopException(502, "Steam rejected the configured Web API key."),
                    HttpStatusCode.TooManyRequests => new WorkshopException(429, "Steam is rate limiting requests. Try again shortly."),
                    _ => new WorkshopException(502, "The Steam Workshop is temporarily unavailable.")
                };
            }
            if (response.Content.Headers.ContentLength > MaximumResponseBytes) throw new WorkshopException(502, "Steam returned an unexpectedly large response.");
            return await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync(timeout.Token), cancellationToken: timeout.Token);
        }
        catch (Exception error) when (error is HttpRequestException or JsonException)
        {
            throw new WorkshopException(502, "The Steam Workshop is temporarily unavailable.");
        }
        catch (OperationCanceledException) when (!token.IsCancellationRequested)
        {
            throw new WorkshopException(504, "The Steam Workshop took too long to answer.");
        }
    }

    private static IEnumerable<JsonElement> Records(JsonElement root, string name) =>
        root.TryGetProperty("response", out var response) && response.TryGetProperty(name, out var list) && list.ValueKind == JsonValueKind.Array
            ? list.EnumerateArray().Where(item => item.ValueKind == JsonValueKind.Object) : [];

    private static bool Successful(JsonElement item) => !item.TryGetProperty("result", out var result) || result.ValueKind != JsonValueKind.Number || result.GetInt32() == 1;

    private static (string Id, int FileType)[] CollectionChildren(JsonElement root, string collectionId)
    {
        var record = Records(root, "collectiondetails")
            .FirstOrDefault(item => Text(item, "publishedfileid") == collectionId);
        if (record.ValueKind != JsonValueKind.Object || !Successful(record) || !record.TryGetProperty("result", out _))
            throw new WorkshopException(404, "The Steam collection is unavailable, private or deleted.");
        if (!record.TryGetProperty("children", out var children) || children.ValueKind != JsonValueKind.Array)
            throw new WorkshopException(502, "Steam did not return the collection items.");
        var list = children.EnumerateArray()
            .Select(child => (Id: Text(child, "publishedfileid"), FileType: child.TryGetProperty("filetype", out var type) && type.TryGetInt32(out var value) ? value : 0))
            .Where(child => ZomboidModIds.IsWorkshopId(child.Id)).DistinctBy(child => child.Id).ToArray();
        if (list.Length > MaximumCollectionItems)
            throw new WorkshopException(422, "This collection contains more than 500 items and cannot be imported in one request.");
        return list!;
    }

    private static string Text(JsonElement element, string name) =>
        element.TryGetProperty(name, out var value) ? value.ValueKind == JsonValueKind.String ? value.GetString() ?? "" : value.ToString() : "";

    private static long? Number(JsonElement element, string name)
    {
        if (!element.TryGetProperty(name, out var value)) return null;
        if (value.ValueKind == JsonValueKind.Number && value.TryGetInt64(out var number)) return number;
        return value.ValueKind == JsonValueKind.String && long.TryParse(value.GetString(), out var parsed) ? parsed : null;
    }

    /// <summary>Normalizes GetPublishedFileDetails (description, consumer_app_id) and QueryFiles (file_description, consumer_appid).</summary>
    private static WorkshopItem Transform(JsonElement item)
    {
        var raw = Text(item, "description");
        if (raw.Length == 0) raw = Text(item, "file_description");
        if (raw.Length == 0) raw = Text(item, "short_description");

        var tags = new List<string>();
        if (item.TryGetProperty("tags", out var tagList) && tagList.ValueKind == JsonValueKind.Array)
            foreach (var tag in tagList.EnumerateArray())
            {
                var name = tag.ValueKind == JsonValueKind.Object ? Text(tag, "tag") : tag.ValueKind == JsonValueKind.String ? tag.GetString() ?? "" : "";
                if (name.Trim() is { Length: > 0 } clean) tags.Add(clean);
            }
        var kvTags = new List<KeyValuePair<string, string>>();
        var kvName = item.TryGetProperty("kvtags", out _) ? "kvtags" : "kv_tags";
        if (item.TryGetProperty(kvName, out var kvList) && kvList.ValueKind == JsonValueKind.Array)
            foreach (var tag in kvList.EnumerateArray())
                if (tag.ValueKind == JsonValueKind.Object) kvTags.Add(new(Text(tag, "key"), Text(tag, "value")));

        var fromMetadata = ZomboidModIds.FromSteamMetadata(item.TryGetProperty("metadata", out var metadata) && metadata.ValueKind == JsonValueKind.String
            ? metadata.GetString() : null, kvTags);
        var fromDescription = fromMetadata.Count > 0 ? [] : ZomboidModIds.FromDescription(raw);
        var modIds = fromMetadata.Count > 0 ? fromMetadata : fromDescription;
        var source = fromMetadata.Count > 0 ? "steam_metadata" : fromDescription.Count > 0 ? "workshop_description" : "unknown";

        var app = Number(item, "consumer_app_id") ?? Number(item, "consumer_appid") ?? Number(item, "creator_app_id") ?? Number(item, "creator_appid") ?? 0;
        double? score = item.TryGetProperty("vote_data", out var votes) && votes.ValueKind == JsonValueKind.Object && votes.TryGetProperty("score", out var s) &&
            s.TryGetDouble(out var parsed) ? parsed : null;
        var image = Text(item, "preview_url");
        return new(Text(item, "publishedfileid"), Truncate(Text(item, "title").Trim() is { Length: > 0 } title ? title : "Untitled mod", 180),
            Uri.TryCreate(image, UriKind.Absolute, out var uri) && uri.Scheme == "https" ? image : null,
            Truncate(PlainText(raw), 4000), tags.Distinct(StringComparer.Ordinal).ToArray(), Number(item, "subscriptions"), score,
            Text(item, "creator") is { Length: > 0 } creator ? creator : null, Number(item, "time_updated"), modIds, source,
            (int)(Number(item, "file_type") ?? 0), (int)app);
    }

    private static string PlainText(string value)
    {
        value = Regex.Replace(value, "<[^>]*>", "", RegexOptions.None, TimeSpan.FromMilliseconds(250));
        value = Regex.Replace(value, @"\[(?:/?)[A-Za-z][^\]]*\]", "", RegexOptions.None, TimeSpan.FromMilliseconds(250));
        return Regex.Replace(WebUtility.HtmlDecode(value), @"\s+", " ").Trim();
    }

    private static string Truncate(string value, int length) => value.Length <= length ? value : value[..length];

    [GeneratedRegex(@"total_count\\*"":(\d{1,9})")]
    private static partial Regex BrowseTotal();

    [GeneratedRegex(@"publishedfileid\\*"":\\*""(\d{1,20})")]
    private static partial Regex BrowseItem();

    [GeneratedRegex("^https?://", RegexOptions.IgnoreCase)]
    private static partial Regex UrlStart();
}
