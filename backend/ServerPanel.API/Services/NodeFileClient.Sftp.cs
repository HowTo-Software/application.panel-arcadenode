using System.Net;
using System.Net.Http.Json;
using Microsoft.AspNetCore.WebUtilities;

namespace ServerPanel.API.Services;

public sealed partial class NodeFileClient
{
    public sealed record EntryDetails(bool IsDirectory, long Size, DateTimeOffset Modified, string Mode);

    public async Task<(HttpStatusCode Status, EntryDetails? Entry)> StatAsync(Guid nodeId, Guid serverId, string path, CancellationToken token)
    {
        using var response = await SftpSendAsync(nodeId, HttpMethod.Get, $"/v1/servers/{serverId:D}/files/stat",
            new() { ["path"] = path }, null, token);
        if (response is null) return (HttpStatusCode.ServiceUnavailable, null);
        return response.IsSuccessStatusCode
            ? (HttpStatusCode.OK, await response.Content.ReadFromJsonAsync<EntryDetails>(token))
            : (response.StatusCode, null);
    }

    public async Task<(HttpStatusCode Status, byte[]? Bytes)> ReadRangeAsync(Guid nodeId, Guid serverId, string path, long offset, int length,
        CancellationToken token)
    {
        using var response = await SftpSendAsync(nodeId, HttpMethod.Get, $"/v1/servers/{serverId:D}/files/range",
            new() { ["path"] = path, ["offset"] = offset.ToString(), ["length"] = length.ToString() }, null, token);
        if (response is null) return (HttpStatusCode.ServiceUnavailable, null);
        if (!response.IsSuccessStatusCode) return (response.StatusCode, null);
        if (response.Content.Headers.ContentLength is not { } size || size > length) return (HttpStatusCode.BadGateway, null);
        return (HttpStatusCode.OK, await response.Content.ReadAsByteArrayAsync(token));
    }

    public async Task<HttpStatusCode> OpenStagedAsync(Guid nodeId, Guid serverId, string sessionId, string path, bool keep, CancellationToken token)
    {
        using var response = await SftpSendAsync(nodeId, HttpMethod.Post, $"/v1/servers/{serverId:D}/files/staged/{sessionId}",
            new() { ["path"] = path, ["keep"] = keep ? "true" : "false" }, null, token);
        return response?.StatusCode ?? HttpStatusCode.ServiceUnavailable;
    }

    public async Task<HttpStatusCode> WriteStagedAsync(Guid nodeId, Guid serverId, string sessionId, string path, long offset,
        ReadOnlyMemory<byte> data, CancellationToken token)
    {
        using var response = await SftpSendAsync(nodeId, HttpMethod.Put, $"/v1/servers/{serverId:D}/files/staged/{sessionId}",
            new() { ["path"] = path, ["offset"] = offset.ToString() }, new ReadOnlyMemoryContent(data), token);
        return response?.StatusCode ?? HttpStatusCode.ServiceUnavailable;
    }

    public async Task<HttpStatusCode> CommitStagedAsync(Guid nodeId, Guid serverId, string sessionId, string path, CancellationToken token)
    {
        using var response = await SftpSendAsync(nodeId, HttpMethod.Post, $"/v1/servers/{serverId:D}/files/staged/{sessionId}/commit",
            new() { ["path"] = path }, null, token);
        return response?.StatusCode ?? HttpStatusCode.ServiceUnavailable;
    }

    private async Task<HttpResponseMessage?> SftpSendAsync(Guid nodeId, HttpMethod method, string route,
        Dictionary<string, string?> query, HttpContent? content, CancellationToken token)
    {
        var connection = GetConnection(nodeId);
        if (connection is null) return null;
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(TimeSpan.FromSeconds(method == HttpMethod.Post ? 300 : 60));
        using var request = new HttpRequestMessage(method, new Uri(connection.Origin, QueryHelpers.AddQueryString(route, query))) { Content = content };
        try { return await connection.Client.SendAsync(request, HttpCompletionOption.ResponseContentRead, timeout.Token); }
        catch (HttpRequestException) { return null; }
    }
}
