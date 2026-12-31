using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Json;
using System.Net.Security;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.Json;
using ArcadeNode.Backups;
using ArcadeNode.Transfers;
using Microsoft.AspNetCore.WebUtilities;

namespace ServerPanel.API.Services;

public sealed partial class NodeFileClient(IConfiguration configuration) : IDisposable
{
    private const int MaxFileBytes = 8 * 1024 * 1024;
    private readonly ConcurrentDictionary<Guid, Lazy<Connection>> _connections = new();

    public bool IsConfigured(Guid nodeId) => configuration.GetSection($"FileNodes:{nodeId:D}").Exists();
    public bool IsRestoreConfigured(Guid nodeId) =>
        bool.TryParse(configuration[$"FileNodes:{nodeId:D}:RestoreEnabled"], out var enabled) && enabled;

    public async Task<(HttpStatusCode Status, BackupReceipt? Receipt)> CreateBackupAsync(Guid nodeId, Guid serverId, Guid backupId,
        string? exclusions, CancellationToken token)
    {
        var connection = GetConnection(nodeId);
        if (connection is null) return (HttpStatusCode.ServiceUnavailable, null);
        // An older node must reject the route instead of creating an unfiltered archive.
        var target = new Uri(connection.Origin, $"/v1/servers/{serverId:D}/backups/{backupId:D}/with-exclusions");
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(GameBackupLimits.CreationTimeout + GameBackupLimits.ResponseGrace);
        using var request = new HttpRequestMessage(HttpMethod.Post, target);
        if (!string.IsNullOrWhiteSpace(exclusions)) request.Content = new StringContent(exclusions, Encoding.UTF8, "text/plain");
        using var response = await connection.Client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
        if (response.StatusCode != HttpStatusCode.OK) return (response.StatusCode, null);
        if (response.Content.Headers.ContentLength > 4096) return (HttpStatusCode.BadGateway, null);
        await response.Content.LoadIntoBufferAsync(4096, timeout.Token);
        var receipt = await response.Content.ReadFromJsonAsync<BackupReceipt>(cancellationToken: timeout.Token);
        return receipt is { Size: > 0 and <= GameBackupLimits.MaximumArchiveBytes, Sha256.Length: 64 } &&
            receipt.Sha256.All(char.IsAsciiHexDigit)
            ? (HttpStatusCode.OK, receipt) : (HttpStatusCode.BadGateway, null);
    }

    public sealed record BackupReceipt(long Size, string Sha256);

    public async Task<bool> DeleteBackupAsync(Guid nodeId, Guid serverId, Guid backupId, CancellationToken token)
    {
        var connection = GetConnection(nodeId);
        if (connection is null) return false;
        var target = new Uri(connection.Origin, $"/v1/servers/{serverId:D}/backups/{backupId:D}");
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(TimeSpan.FromSeconds(15));
        using var request = new HttpRequestMessage(HttpMethod.Delete, target);
        using var response = await connection.Client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
        return response.StatusCode == HttpStatusCode.NoContent;
    }

    public async Task<(HttpStatusCode Status, RestoreReceipt? Receipt)> RestoreBackupAsync(Guid nodeId, Guid serverId,
        Guid backupId, string sha256, CancellationToken token)
    {
        if (!IsRestoreConfigured(nodeId) || GetConnection(nodeId) is not { } connection)
            return (HttpStatusCode.ServiceUnavailable, null);
        var target = new Uri(connection.Origin, $"/v1/servers/{serverId:D}/backups/{backupId:D}/restore");
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(GameBackupLimits.RestoreTimeout + GameBackupLimits.ResponseGrace);
        using var request = new HttpRequestMessage(HttpMethod.Post, target)
        {
            Content = new StringContent(JsonSerializer.Serialize(new { sha256 }), Encoding.UTF8, "application/json")
        };
        using var response = await connection.Client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
        if (response.StatusCode != HttpStatusCode.OK) return (response.StatusCode, null);
        if (response.Content.Headers.ContentLength > 4096) return (HttpStatusCode.BadGateway, null);
        await response.Content.LoadIntoBufferAsync(4096, timeout.Token);
        var receipt = await response.Content.ReadFromJsonAsync<RestoreReceipt>(cancellationToken: timeout.Token);
        return receipt is { Files: >= 0, Directories: >= 0, Links: >= 0, Bytes: >= 0 and <= GameBackupLimits.MaximumDataBytes } &&
            (long)receipt.Files + receipt.Directories + receipt.Links <= GameBackupLimits.MaximumEntries &&
            sha256.Equals(receipt.ArchiveSha256, StringComparison.OrdinalIgnoreCase)
            ? (HttpStatusCode.OK, receipt) : (HttpStatusCode.BadGateway, null);
    }

    public sealed record RestoreReceipt(int Files, int Directories, long Bytes, string ArchiveSha256, int Links = 0);

    public async Task<HttpResponseMessage?> OpenBackupAsync(Guid nodeId, Guid serverId, Guid backupId, CancellationToken token)
    {
        var connection = GetConnection(nodeId);
        if (connection is null) return null;
        var target = new Uri(connection.Origin, $"/v1/servers/{serverId:D}/backups/{backupId:D}");
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(TimeSpan.FromSeconds(10));
        return await connection.Client.GetAsync(target, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
    }

    public Task<(HttpStatusCode Status, byte[]? Bytes)> DownloadAsync(Guid nodeId, Guid serverId, string path, CancellationToken cancellationToken) =>
        ReadAsync(nodeId, $"/v1/servers/{serverId:D}/files/download", path, "application/octet-stream", MaxFileBytes, cancellationToken);

    /// <summary>The last <paramref name="bytes"/> (at most 4 MiB) of a file. The first line of the result may be incomplete.</summary>
    public Task<(HttpStatusCode Status, byte[]? Bytes)> TailAsync(Guid nodeId, Guid serverId, string path, int bytes, CancellationToken cancellationToken)
    {
        bytes = Math.Clamp(bytes, 1, 4 * 1024 * 1024);
        return ReadAsync(nodeId, $"/v1/servers/{serverId:D}/files/tail?bytes={bytes}", path, "application/octet-stream", 4 * 1024 * 1024, cancellationToken);
    }

    public async Task<HttpResponseMessage?> OpenFileAsync(Guid nodeId, Guid serverId, string path, HttpMethod method,
        CancellationToken token)
    {
        var connection = GetConnection(nodeId);
        if (connection is null) return null;
        var target = new Uri(connection.Origin, QueryHelpers.AddQueryString($"/v1/servers/{serverId:D}/files/stream", "path", path));
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(TimeSpan.FromSeconds(10));
        using var request = new HttpRequestMessage(method, target);
        return await connection.Client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
    }

    public Task<(HttpStatusCode Status, byte[]? Bytes)> ListAsync(Guid nodeId, Guid serverId, string path, string? cursor, string? filter,
        CancellationToken cancellationToken)
    {
        var route = $"/v1/servers/{serverId:D}/files";
        if (cursor is not null || filter is not null)
            route = QueryHelpers.AddQueryString(route + "/page", new Dictionary<string, string?> { ["cursor"] = cursor, ["filter"] = filter });
        return ReadAsync(nodeId, route, path, "application/json", 512 * 1024, cancellationToken);
    }

    public Task<(HttpStatusCode Status, byte[]? Bytes)> StorageAsync(Guid nodeId, Guid serverId, CancellationToken cancellationToken) =>
        ReadAsync(nodeId, $"/v1/servers/{serverId:D}/storage", null, "application/json", 4096, cancellationToken);

    public Task<HttpStatusCode> CreateDirectoryAsync(Guid nodeId, Guid serverId, string path, CancellationToken token) =>
        ChangeEntryAsync(nodeId, $"/v1/servers/{serverId:D}/files/directories", new { path }, token);

    public Task<HttpStatusCode> MoveAsync(Guid nodeId, Guid serverId, string source, string destination, CancellationToken token) =>
        ChangeEntryAsync(nodeId, $"/v1/servers/{serverId:D}/files/move", new { source, destination }, token);

    public Task<HttpStatusCode> ChangePermissionsAsync(Guid nodeId, Guid serverId, string directory, string[] entries, string mode,
        CancellationToken token) => ChangeEntryAsync(nodeId, $"/v1/servers/{serverId:D}/files/chmod", new { directory, entries, mode }, token);

    public Task<HttpStatusCode> CopyAsync(Guid nodeId, Guid serverId, string source, string destination, CancellationToken token) =>
        ChangeEntryAsync(nodeId, $"/v1/servers/{serverId:D}/files/copy", new { source, destination }, token, timeoutSeconds: 30);

    public Task<HttpStatusCode> CompressAsync(Guid nodeId, Guid serverId, string directory, string[] entries, string destination,
        CancellationToken token) => ChangeEntryAsync(nodeId, $"/v1/servers/{serverId:D}/files/compress",
        new { directory, entries, destination }, token, timeoutSeconds: 30);

    public Task<HttpStatusCode> ExtractAsync(Guid nodeId, Guid serverId, string source, string destination, CancellationToken token) =>
        ChangeEntryAsync(nodeId, $"/v1/servers/{serverId:D}/files/extract", new { source, destination }, token, timeoutSeconds: 30);

    public Task<HttpStatusCode> DeleteEntriesAsync(Guid nodeId, Guid serverId, string directory, string[] entries, CancellationToken token) =>
        ChangeEntryAsync(nodeId, $"/v1/servers/{serverId:D}/files/delete", new { directory, entries }, token, timeoutSeconds: 30);

    private async Task<HttpStatusCode> ChangeEntryAsync(Guid nodeId, string route, object input, CancellationToken token, int timeoutSeconds = 15)
    {
        var connection = GetConnection(nodeId);
        if (connection is null) return HttpStatusCode.ServiceUnavailable;
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(TimeSpan.FromSeconds(timeoutSeconds));
        using var request = new HttpRequestMessage(HttpMethod.Post, new Uri(connection.Origin, route))
        {
            Content = new StringContent(JsonSerializer.Serialize(input), Encoding.UTF8, "application/json")
        };
        using var response = await connection.Client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
        return response.StatusCode switch
        {
            HttpStatusCode.Created or HttpStatusCode.NoContent or HttpStatusCode.Conflict or HttpStatusCode.MethodNotAllowed or
                HttpStatusCode.NotFound or HttpStatusCode.BadRequest or HttpStatusCode.UnprocessableEntity or
                HttpStatusCode.GatewayTimeout or HttpStatusCode.TooManyRequests or HttpStatusCode.RequestEntityTooLarge => response.StatusCode,
            _ => HttpStatusCode.BadGateway
        };
    }

    public async Task<HttpStatusCode> UploadAsync(Guid nodeId, Guid serverId, string path, Stream source, long length,
        CancellationToken cancellationToken)
    {
        var connection = GetConnection(nodeId);
        if (connection is null) return HttpStatusCode.ServiceUnavailable;
        var target = new Uri(connection.Origin, QueryHelpers.AddQueryString($"/v1/servers/{serverId:D}/files/upload", "path", path));
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(GameFileTransfer.PanelUploadTimeoutSeconds));
        using var content = new UploadContent(source, length, timeout.Token);
        content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("application/octet-stream");
        using var request = new HttpRequestMessage(HttpMethod.Post, target) { Content = content };
        request.Headers.ExpectContinue = length > 0;
        try
        {
            using var response = await connection.Client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            return response.StatusCode switch
            {
                HttpStatusCode.Created or HttpStatusCode.BadRequest or HttpStatusCode.Conflict or HttpStatusCode.MethodNotAllowed or
                HttpStatusCode.NotFound or HttpStatusCode.UnprocessableEntity or HttpStatusCode.TooManyRequests or
                HttpStatusCode.RequestEntityTooLarge or HttpStatusCode.GatewayTimeout => response.StatusCode,
                _ => HttpStatusCode.BadGateway
            };
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return HttpStatusCode.GatewayTimeout;
        }
    }

    private sealed class UploadContent(Stream source, long length, CancellationToken requestToken) : HttpContent
    {
        protected override Task SerializeToStreamAsync(Stream stream, TransportContext? context) =>
            GameFileTransfer.CopyExactlyAsync(source, stream, length, requestToken);

        protected override Task SerializeToStreamAsync(Stream stream, TransportContext? context, CancellationToken cancellationToken) =>
            GameFileTransfer.CopyExactlyAsync(source, stream, length, cancellationToken);

        protected override bool TryComputeLength(out long value)
        {
            value = length;
            return true;
        }
    }

    public sealed record UploadCapabilities(long MaxFileBytes, int ChunkBytes, int MaxParallelChunks);
    private readonly ConcurrentDictionary<Guid, (DateTime Until, UploadCapabilities? Value)> _uploadCapabilities = new();

    /// <summary>Reads what the node supports. An unreachable or older node is "unsupported" for a short time, never an error.</summary>
    public async Task<UploadCapabilities?> GetUploadCapabilitiesAsync(Guid nodeId, CancellationToken cancellationToken)
    {
        if (_uploadCapabilities.TryGetValue(nodeId, out var cached) && cached.Until > DateTime.UtcNow) return cached.Value;
        UploadCapabilities? value = null;
        var connection = GetConnection(nodeId);
        if (connection is not null)
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            timeout.CancelAfter(TimeSpan.FromSeconds(5));
            try
            {
                using var response = await connection.Client.GetAsync(new Uri(connection.Origin, "/v1/capabilities"),
                    HttpCompletionOption.ResponseHeadersRead, timeout.Token);
                if (response.IsSuccessStatusCode && await BufferedAsync(response.Content, 4096, timeout.Token))
                {
                    using var document = await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync(timeout.Token),
                        cancellationToken: timeout.Token);
                    var root = document.RootElement;
                    // The chunk size is a protocol constant shared by both sides; anything else is treated as unsupported.
                    if (root.TryGetProperty("uploadSessions", out var enabled) && enabled.ValueKind == JsonValueKind.True &&
                        root.TryGetProperty("chunkBytes", out var chunk) && chunk.TryGetInt32(out var chunkBytes) &&
                        chunkBytes == GameFileTransfer.SessionChunkBytes &&
                        root.TryGetProperty("maxFileBytes", out var max) && max.TryGetInt64(out var maxBytes) && maxBytes > 0 &&
                        root.TryGetProperty("maxParallelChunks", out var parallel) && parallel.TryGetInt32(out var parallelChunks) &&
                        parallelChunks > 0)
                    {
                        value = new UploadCapabilities(Math.Min(maxBytes, GameFileTransfer.MaximumSessionBytes), chunkBytes,
                            Math.Min(parallelChunks, GameFileTransfer.SessionMaxParallelChunks));
                    }
                }
            }
            catch (Exception error) when (error is HttpRequestException or JsonException or OperationCanceledException or IOException)
            {
                if (cancellationToken.IsCancellationRequested) throw;
            }
        }
        _uploadCapabilities[nodeId] = (DateTime.UtcNow + (value is null ? TimeSpan.FromSeconds(30) : TimeSpan.FromMinutes(5)), value);
        return value;
    }

    private static Uri SessionUri(Connection connection, Guid serverId, string sessionId, string suffix, params (string Key, string Value)[] query)
    {
        var route = QueryHelpers.AddQueryString($"/v1/servers/{serverId:D}/files/upload-sessions/{sessionId}{suffix}",
            query.Select(item => new KeyValuePair<string, string?>(item.Key, item.Value)));
        return new Uri(connection.Origin, route);
    }

    private static HttpStatusCode SessionStatus(HttpStatusCode status) => status switch
    {
        HttpStatusCode.Created or HttpStatusCode.OK or HttpStatusCode.NoContent or HttpStatusCode.BadRequest or HttpStatusCode.Conflict or
        HttpStatusCode.MethodNotAllowed or HttpStatusCode.NotFound or HttpStatusCode.UnprocessableEntity or HttpStatusCode.TooManyRequests or
        HttpStatusCode.RequestEntityTooLarge or HttpStatusCode.GatewayTimeout => status,
        _ => HttpStatusCode.BadGateway
    };

    public async Task<(HttpStatusCode Status, int[]? Completed)> OpenUploadSessionAsync(Guid nodeId, Guid serverId, string sessionId,
        string path, long size, CancellationToken cancellationToken)
    {
        var connection = GetConnection(nodeId);
        if (connection is null) return (HttpStatusCode.ServiceUnavailable, null);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(35));
        using var request = new HttpRequestMessage(HttpMethod.Post, SessionUri(connection, serverId, sessionId, "",
            ("path", path), ("size", size.ToString(System.Globalization.CultureInfo.InvariantCulture))));
        try
        {
            using var response = await connection.Client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            if (response.StatusCode != HttpStatusCode.OK) return (SessionStatus(response.StatusCode), null);
            if (!await BufferedAsync(response.Content, 65536, timeout.Token)) return (HttpStatusCode.BadGateway, null);
            using var document = await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync(timeout.Token),
                cancellationToken: timeout.Token);
            if (!document.RootElement.TryGetProperty("completed", out var completed) || completed.ValueKind != JsonValueKind.Array)
                return (HttpStatusCode.BadGateway, null);
            var chunks = GameFileTransfer.ChunkCount(size);
            var indexes = new List<int>();
            foreach (var item in completed.EnumerateArray())
            {
                if (!item.TryGetInt32(out var index) || index < 0 || index >= chunks) return (HttpStatusCode.BadGateway, null);
                indexes.Add(index);
            }
            return (HttpStatusCode.OK, indexes.Distinct().Order().ToArray());
        }
        catch (JsonException) { return (HttpStatusCode.BadGateway, null); }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested) { return (HttpStatusCode.GatewayTimeout, null); }
    }

    public async Task<HttpStatusCode> UploadChunkAsync(Guid nodeId, Guid serverId, string sessionId, string path, long size, int index,
        string sha256, Stream source, long length, CancellationToken cancellationToken)
    {
        var connection = GetConnection(nodeId);
        if (connection is null) return HttpStatusCode.ServiceUnavailable;
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(GameFileTransfer.ChunkTimeoutSeconds + 5));
        using var content = new UploadContent(source, length, timeout.Token);
        content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("application/octet-stream");
        using var request = new HttpRequestMessage(HttpMethod.Put, SessionUri(connection, serverId, sessionId,
            $"/chunks/{index}", ("path", path), ("size", size.ToString(System.Globalization.CultureInfo.InvariantCulture))))
        { Content = content };
        request.Headers.Add("X-Chunk-Sha256", sha256);
        try
        {
            using var response = await connection.Client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            return SessionStatus(response.StatusCode);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested) { return HttpStatusCode.GatewayTimeout; }
    }

    public async Task<(HttpStatusCode Status, string? Sha256)> CompleteUploadSessionAsync(Guid nodeId, Guid serverId, string sessionId,
        string path, long size, CancellationToken cancellationToken)
    {
        var connection = GetConnection(nodeId);
        if (connection is null) return (HttpStatusCode.ServiceUnavailable, null);
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(GameFileTransfer.SessionFinishTimeoutSeconds + 5));
        using var request = new HttpRequestMessage(HttpMethod.Post, SessionUri(connection, serverId, sessionId, "/complete",
            ("path", path), ("size", size.ToString(System.Globalization.CultureInfo.InvariantCulture))));
        try
        {
            using var response = await connection.Client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            if (response.StatusCode != HttpStatusCode.Created) return (SessionStatus(response.StatusCode), null);
            if (!await BufferedAsync(response.Content, 4096, timeout.Token)) return (HttpStatusCode.BadGateway, null);
            using var document = await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync(timeout.Token),
                cancellationToken: timeout.Token);
            return document.RootElement.TryGetProperty("sha256", out var value) && value.GetString() is { Length: 64 } hash &&
                hash.All(char.IsAsciiHexDigit) ? (HttpStatusCode.Created, hash.ToLowerInvariant()) : (HttpStatusCode.BadGateway, null);
        }
        catch (JsonException) { return (HttpStatusCode.BadGateway, null); }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested) { return (HttpStatusCode.GatewayTimeout, null); }
    }

    public async Task<HttpStatusCode> CancelUploadSessionAsync(Guid nodeId, Guid serverId, string sessionId, string path,
        CancellationToken cancellationToken)
    {
        var connection = GetConnection(nodeId);
        if (connection is null) return HttpStatusCode.ServiceUnavailable;
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(15));
        using var request = new HttpRequestMessage(HttpMethod.Delete, SessionUri(connection, serverId, sessionId, "", ("path", path)));
        try
        {
            using var response = await connection.Client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            return SessionStatus(response.StatusCode);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested) { return HttpStatusCode.GatewayTimeout; }
    }

    /// <summary>Reads named <c>Key=Value</c> lines from a game .ini file. The checksum guards a later write.</summary>
    public async Task<(HttpStatusCode Status, Dictionary<string, string?>? Values, string? Sha256)> ReadIniAsync(Guid nodeId, Guid serverId,
        string path, string[] keys, CancellationToken cancellationToken)
    {
        var connection = GetConnection(nodeId);
        if (connection is null) return (HttpStatusCode.ServiceUnavailable, null, null);
        var target = new Uri(connection.Origin, QueryHelpers.AddQueryString($"/v1/servers/{serverId:D}/files/ini",
            new Dictionary<string, string?> { ["path"] = path, ["keys"] = string.Join(',', keys) }));
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(15));
        try
        {
            using var response = await connection.Client.GetAsync(target, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            if (response.StatusCode != HttpStatusCode.OK)
                return (response.StatusCode is HttpStatusCode.NotFound or HttpStatusCode.BadRequest ? response.StatusCode : HttpStatusCode.BadGateway, null, null);
            if (!await BufferedAsync(response.Content, 128 * 1024, timeout.Token)) return (HttpStatusCode.BadGateway, null, null);
            using var document = await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync(timeout.Token), cancellationToken: timeout.Token);
            var root = document.RootElement;
            if (!root.TryGetProperty("values", out var values) || values.ValueKind != JsonValueKind.Object ||
                !root.TryGetProperty("sha256", out var sha) || sha.GetString() is not { Length: 64 } hash)
                return (HttpStatusCode.BadGateway, null, null);
            var result = new Dictionary<string, string?>(StringComparer.Ordinal);
            foreach (var item in values.EnumerateObject())
                result[item.Name] = item.Value.ValueKind == JsonValueKind.String ? item.Value.GetString() : null;
            return (HttpStatusCode.OK, result, hash);
        }
        catch (JsonException) { return (HttpStatusCode.BadGateway, null, null); }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested) { return (HttpStatusCode.GatewayTimeout, null, null); }
    }

    /// <summary>Sets named keys in a game .ini file. 412 means the file changed since <paramref name="sha256"/> was read.</summary>
    public async Task<HttpStatusCode> SetIniAsync(Guid nodeId, Guid serverId, string path, Dictionary<string, string> values,
        string? sha256, CancellationToken cancellationToken)
    {
        var connection = GetConnection(nodeId);
        if (connection is null) return HttpStatusCode.ServiceUnavailable;
        var target = new Uri(connection.Origin, $"/v1/servers/{serverId:D}/files/ini");
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(20));
        using var request = new HttpRequestMessage(HttpMethod.Put, target) { Content = JsonContent.Create(new { path, values, sha256 }) };
        try
        {
            using var response = await connection.Client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            return response.StatusCode switch
            {
                HttpStatusCode.NoContent or HttpStatusCode.PreconditionFailed or HttpStatusCode.MethodNotAllowed or HttpStatusCode.NotFound or
                HttpStatusCode.BadRequest or HttpStatusCode.GatewayTimeout => response.StatusCode,
                _ => HttpStatusCode.BadGateway
            };
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested) { return HttpStatusCode.GatewayTimeout; }
    }

    public sealed record HardwareDisk(string Path, long TotalBytes, long FreeBytes);
    public sealed record NodeHardwareReport(string? CpuModel, int LogicalCores, int? PhysicalCores, int? Sockets, double? CpuMhz,
        long? MemoryTotalBytes, long? MemoryAvailableBytes, double[]? Load, IReadOnlyList<HardwareDisk> Disks,
        string? OperatingSystem, string? Kernel, DateTime SampledAt);

    /// <summary>Reads what the node's machine really has. Returns <c>null</c> when the node is not configured, too old or unreachable.</summary>
    public async Task<NodeHardwareReport?> GetHardwareAsync(Guid nodeId, CancellationToken cancellationToken)
    {
        var connection = GetConnection(nodeId);
        if (connection is null) return null;
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(8));
        try
        {
            using var response = await connection.Client.GetAsync(new Uri(connection.Origin, "/v1/hardware"), HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            if (!response.IsSuccessStatusCode || !await BufferedAsync(response.Content, 64 * 1024, timeout.Token)) return null;
            using var document = await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync(timeout.Token), cancellationToken: timeout.Token);
            var root = document.RootElement;
            var cpu = root.GetProperty("cpu");
            long? memoryTotal = null, memoryAvailable = null;
            if (root.TryGetProperty("memory", out var memory) && memory.ValueKind == JsonValueKind.Object)
            {
                memoryTotal = memory.GetProperty("totalBytes").GetInt64();
                memoryAvailable = memory.GetProperty("availableBytes").GetInt64();
            }
            double[]? load = null;
            if (root.TryGetProperty("load", out var loadElement) && loadElement.ValueKind == JsonValueKind.Object)
                load = [loadElement.GetProperty("one").GetDouble(), loadElement.GetProperty("five").GetDouble(), loadElement.GetProperty("fifteen").GetDouble()];
            var disks = root.GetProperty("disks").EnumerateArray()
                .Select(item => new HardwareDisk(item.GetProperty("path").GetString() ?? "", item.GetProperty("totalBytes").GetInt64(), item.GetProperty("freeBytes").GetInt64()))
                .Take(16).ToArray();
            static int? OptionalInt(JsonElement element, string name) => element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.Number ? value.GetInt32() : null;
            return new NodeHardwareReport(
                cpu.TryGetProperty("model", out var model) && model.ValueKind == JsonValueKind.String ? model.GetString() : null,
                cpu.GetProperty("logicalCores").GetInt32(), OptionalInt(cpu, "physicalCores"), OptionalInt(cpu, "sockets"),
                cpu.TryGetProperty("mhz", out var mhz) && mhz.ValueKind == JsonValueKind.Number ? mhz.GetDouble() : null,
                memoryTotal, memoryAvailable, load, disks,
                root.TryGetProperty("operatingSystem", out var os) && os.ValueKind == JsonValueKind.String ? os.GetString() : null,
                root.TryGetProperty("kernel", out var kernel) && kernel.ValueKind == JsonValueKind.String ? kernel.GetString() : null,
                root.GetProperty("sampledAt").GetDateTime());
        }
        catch (Exception error) when (error is HttpRequestException or JsonException or KeyNotFoundException or InvalidOperationException or FormatException or OperationCanceledException)
        {
            if (cancellationToken.IsCancellationRequested) throw;
            return null;
        }
    }

    /// <summary>Asks the node to download one mod file from a CurseForge CDN address into the server's mods folder.</summary>
    public async Task<HttpStatusCode> PullAsync(Guid nodeId, Guid serverId, string url, string fileName, long size, string? sha1,
        CancellationToken cancellationToken)
    {
        var connection = GetConnection(nodeId);
        if (connection is null) return HttpStatusCode.ServiceUnavailable;
        var target = new Uri(connection.Origin, $"/v1/servers/{serverId:D}/files/pull");
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(ModDownloadPolicy.TimeoutSeconds + 10));
        using var request = new HttpRequestMessage(HttpMethod.Post, target) { Content = JsonContent.Create(new { url, fileName, size, sha1 }) };
        try
        {
            using var response = await connection.Client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
            return response.StatusCode switch
            {
                HttpStatusCode.Created or HttpStatusCode.Conflict or HttpStatusCode.MethodNotAllowed or HttpStatusCode.NotFound or
                HttpStatusCode.BadRequest or HttpStatusCode.UnprocessableEntity or HttpStatusCode.TooManyRequests or HttpStatusCode.GatewayTimeout => response.StatusCode,
                _ => HttpStatusCode.BadGateway
            };
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested) { return HttpStatusCode.GatewayTimeout; }
    }

    public async Task<HttpStatusCode> EditTextAsync(Guid nodeId, Guid serverId, string path, string content, string sha256, CancellationToken token)
    {
        var connection = GetConnection(nodeId);
        if (connection is null) return HttpStatusCode.ServiceUnavailable;
        var target = new Uri(connection.Origin, QueryHelpers.AddQueryString($"/v1/servers/{serverId:D}/files/text", "path", path));
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(token);
        timeout.CancelAfter(TimeSpan.FromSeconds(15));
        using var request = new HttpRequestMessage(HttpMethod.Put, target) { Content = JsonContent.Create(new { content, sha256 }) };
        using var response = await connection.Client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
        return response.StatusCode switch
        {
            HttpStatusCode.NoContent or HttpStatusCode.PreconditionFailed or HttpStatusCode.MethodNotAllowed or HttpStatusCode.NotFound or
            HttpStatusCode.BadRequest or HttpStatusCode.UnprocessableEntity or HttpStatusCode.GatewayTimeout or HttpStatusCode.TooManyRequests => response.StatusCode,
            _ => HttpStatusCode.BadGateway
        };
    }

    /// <summary>
    /// Reads a small JSON reply into memory, up to <paramref name="limit"/> bytes. The node sends JSON without a
    /// Content-Length, so the header cannot be required: the size is enforced while reading.
    /// </summary>
    private static async Task<bool> BufferedAsync(HttpContent content, int limit, CancellationToken token)
    {
        if (content.Headers.ContentLength > limit) return false;
        try { await content.LoadIntoBufferAsync(limit, token); }
        catch (HttpRequestException) { return false; }
        return content.Headers.ContentLength is > 0;
    }

    private async Task<(HttpStatusCode Status, byte[]? Bytes)> ReadAsync(Guid nodeId, string route, string? path,
        string mediaType, int limit, CancellationToken cancellationToken)
    {
        var connection = GetConnection(nodeId);
        if (connection is null) return (HttpStatusCode.ServiceUnavailable, null);
        var target = new Uri(connection.Origin, path is null ? route : QueryHelpers.AddQueryString(route, "path", path));
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        timeout.CancelAfter(TimeSpan.FromSeconds(15));
        using var response = await connection.Client.GetAsync(target, HttpCompletionOption.ResponseHeadersRead, timeout.Token);
        if (!response.IsSuccessStatusCode)
        {
            return (response.StatusCode switch
            {
                HttpStatusCode.NotFound or HttpStatusCode.Conflict or HttpStatusCode.RequestEntityTooLarge or HttpStatusCode.TooManyRequests or HttpStatusCode.GatewayTimeout
                    or HttpStatusCode.ServiceUnavailable
                    => response.StatusCode,
                _ => HttpStatusCode.BadGateway
            }, null);
        }
        var length = response.Content.Headers.ContentLength;
        if (length < 0 || length > limit || response.Content.Headers.ContentType?.MediaType != mediaType)
            return (HttpStatusCode.BadGateway, null);

        await using var body = await response.Content.ReadAsStreamAsync(timeout.Token);
        if (length is { } expected)
        {
            var bytes = new byte[(int)expected];
            await body.ReadExactlyAsync(bytes, timeout.Token);
            return (HttpStatusCode.OK, bytes);
        }
        if (mediaType != "application/json") return (HttpStatusCode.BadGateway, null);

        using var output = new MemoryStream();
        var buffer = new byte[8192];
        while (true)
        {
            var count = await body.ReadAsync(buffer, timeout.Token);
            if (count == 0) return (HttpStatusCode.OK, output.ToArray());
            if (output.Length + count > limit) return (HttpStatusCode.BadGateway, null);
            output.Write(buffer, 0, count);
        }
    }

    private Connection? GetConnection(Guid nodeId)
    {
        var settings = configuration.GetSection($"FileNodes:{nodeId:D}");
        return settings.Exists() ? _connections.GetOrAdd(nodeId, _ => new Lazy<Connection>(() => Connect(settings))).Value : null;
    }

    private static Connection Connect(IConfiguration settings)
    {
        if (!Uri.TryCreate(settings["Endpoint"], UriKind.Absolute, out var origin) ||
            origin.Scheme != Uri.UriSchemeHttps || origin.UserInfo.Length != 0 || origin.PathAndQuery != "/" || origin.Fragment.Length != 0)
            throw new InvalidOperationException("Configure a fixed HTTPS file node origin.");

        var pin = Convert.FromHexString(settings["ServerCertificateSha256"] ?? "");
        if (pin.Length != 32) throw new InvalidOperationException("Configure the file node certificate fingerprint.");
        var certificatePath = settings["ClientCertificatePath"] ?? throw new InvalidOperationException("Configure the panel certificate.");
        var keyPath = settings["ClientKeyPath"] ?? throw new InvalidOperationException("Configure the panel certificate key.");
        using var pem = X509Certificate2.CreateFromPemFile(certificatePath, keyPath);
        // Schannel needs a key container when the panel runs on Windows.
        var pkcs12 = pem.Export(X509ContentType.Pkcs12);
        X509Certificate2 panel;
        try { panel = X509CertificateLoader.LoadPkcs12(pkcs12, null); }
        finally { CryptographicOperations.ZeroMemory(pkcs12); }
        var handler = new SocketsHttpHandler
        {
            AllowAutoRedirect = false,
            UseCookies = false,
            UseProxy = false,
            ConnectTimeout = TimeSpan.FromSeconds(5),
            PooledConnectionLifetime = TimeSpan.FromMinutes(2),
            MaxConnectionsPerServer = 4,
            SslOptions = new SslClientAuthenticationOptions
            {
                ClientCertificates = new X509CertificateCollection { panel },
                RemoteCertificateValidationCallback = (_, certificate, _, errors) =>
                    certificate is not null &&
                    (errors & ~SslPolicyErrors.RemoteCertificateChainErrors) == SslPolicyErrors.None &&
                    CryptographicOperations.FixedTimeEquals(pin, certificate.GetCertHash(HashAlgorithmName.SHA256)) &&
                    IsCurrent(certificate)
            }
        };
        return new Connection(origin, new HttpClient(handler) { Timeout = Timeout.InfiniteTimeSpan }, panel);
    }

    private static bool IsCurrent(X509Certificate certificate)
    {
        using var x509 = X509CertificateLoader.LoadCertificate(certificate.GetRawCertData());
        var now = DateTime.UtcNow;
        return x509.NotBefore.ToUniversalTime() <= now && x509.NotAfter.ToUniversalTime() >= now;
    }

    public void Dispose()
    {
        foreach (var value in _connections.Values)
            if (value.IsValueCreated) value.Value.Dispose();
    }

    private sealed record Connection(Uri Origin, HttpClient Client, X509Certificate2 Certificate) : IDisposable
    {
        public void Dispose() { Client.Dispose(); Certificate.Dispose(); }
    }
}
