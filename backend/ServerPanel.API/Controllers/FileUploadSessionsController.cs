using System.Net;
using System.Security.Cryptography;
using System.Text;
using ArcadeNode.Transfers;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using ServerPanel.API.Data;
using ServerPanel.API.Models;
using ServerPanel.API.Security;
using ServerPanel.API.Services;

namespace ServerPanel.API.Controllers;

/// <summary>
/// Chunked, parallel and resumable uploads (up to 10 GiB). The session id is an HMAC over the user, server,
/// path, size and modification time, so choosing the same file again resumes it, even after the browser was closed,
/// and one user can never write into another user's session. Nodes without session support answer 501 and the
/// client falls back to the single-request upload.
/// </summary>
[ApiController]
[Authorize]
[Route("api/servers/{serverId:guid}/files/upload-sessions")]
public sealed class FileUploadSessionsController(PanelDbContext db, NodeFileClient nodes, ServerAccess access,
    IConfiguration configuration, IServiceScopeFactory scopes) : ControllerBase
{
    public sealed record OpenUploadSession(string Path, long Size, long Modified);

    [HttpPost]
    [RequestSizeLimit(4096)]
    public async Task<IActionResult> Open(Guid serverId, [FromBody] OpenUploadSession request, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        if (!SecurityLimits.ValidGamePath(request.Path) || request.Size < 0) return BadRequest();
        var (server, denied) = await AuthorizeAsync(serverId, token);
        if (denied is not null) return denied;
        if (SessionId(serverId, request.Path, request.Size, request.Modified) is not { } sessionId)
            return StatusCode(StatusCodes.Status503ServiceUnavailable);

        var capabilities = await nodes.GetUploadCapabilitiesAsync(server!.NodeId, token);
        if (capabilities is null) return StatusCode(StatusCodes.Status501NotImplemented);
        if (request.Size > capabilities.MaxFileBytes ||
            (server.DiskLimit > 0 && request.Size > (long)server.DiskLimit * 1024 * 1024))
            return StatusCode(StatusCodes.Status413PayloadTooLarge);

        await using var lockScope = scopes.CreateAsyncScope();
        var gate = lockScope.ServiceProvider.GetRequiredService<ServerOperationGate>();
        await using var lease = await gate.AcquireAsync(serverId, token);
        try
        {
            var (status, completed) = await nodes.OpenUploadSessionAsync(server.NodeId, serverId, sessionId, request.Path, request.Size, token);
            return status == HttpStatusCode.OK
                ? Ok(new
                {
                    sessionId, chunkBytes = capabilities.ChunkBytes, maxParallelChunks = capabilities.MaxParallelChunks,
                    maxFileBytes = capabilities.MaxFileBytes, completed
                })
                : StatusCode((int)status);
        }
        catch (HttpRequestException) { return StatusCode(StatusCodes.Status502BadGateway); }
    }

    [HttpPut("{sessionId}/chunks/{index:int}")]
    [Consumes("application/octet-stream")]
    [RequestSizeLimit(GameFileTransfer.SessionChunkBytes)]
    public async Task<IActionResult> Chunk(Guid serverId, string sessionId, int index, [FromQuery] string path, [FromQuery] long size,
        [FromQuery] long modified, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        if (!SecurityLimits.ValidGamePath(path) || size < 0 || size > GameFileTransfer.MaximumSessionBytes ||
            index < 0 || index >= GameFileTransfer.ChunkCount(size)) return BadRequest();
        if (Request.ContentLength is not { } length) return StatusCode(StatusCodes.Status411LengthRequired);
        if (length != GameFileTransfer.ChunkLength(size, index)) return BadRequest();
        if (Request.Headers["X-Chunk-Sha256"].ToString() is not { Length: 64 } checksum || !checksum.All(char.IsAsciiHexDigit))
            return BadRequest();
        var (server, denied) = await AuthorizeAsync(serverId, token);
        if (denied is not null) return denied;
        if (!OwnsSession(sessionId, serverId, path, size, modified)) return Forbid();
        if (await nodes.GetUploadCapabilitiesAsync(server!.NodeId, token) is null) return StatusCode(StatusCodes.Status501NotImplemented);

        try
        {
            return StatusCode((int)await nodes.UploadChunkAsync(server.NodeId, serverId, sessionId, path, size, index,
                checksum.ToLowerInvariant(), Request.Body, length, token));
        }
        catch (HttpRequestException) { return StatusCode(StatusCodes.Status502BadGateway); }
    }

    [HttpPost("{sessionId}/complete")]
    public async Task<IActionResult> Complete(Guid serverId, string sessionId, [FromQuery] string path, [FromQuery] long size,
        [FromQuery] long modified, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        if (!SecurityLimits.ValidGamePath(path) || size < 0 || size > GameFileTransfer.MaximumSessionBytes) return BadRequest();
        var (server, denied) = await AuthorizeAsync(serverId, token);
        if (denied is not null) return denied;
        if (!OwnsSession(sessionId, serverId, path, size, modified)) return Forbid();

        await using var lockScope = scopes.CreateAsyncScope();
        var gate = lockScope.ServiceProvider.GetRequiredService<ServerOperationGate>();
        await using var lease = await gate.AcquireAsync(serverId, token);
        try
        {
            var (status, sha256) = await nodes.CompleteUploadSessionAsync(server!.NodeId, serverId, sessionId, path, size, token);
            return status == HttpStatusCode.Created ? Ok(new { sha256 }) : StatusCode((int)status);
        }
        catch (HttpRequestException) { return StatusCode(StatusCodes.Status502BadGateway); }
    }

    [HttpDelete("{sessionId}")]
    public async Task<IActionResult> Cancel(Guid serverId, string sessionId, [FromQuery] string path, [FromQuery] long size,
        [FromQuery] long modified, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        if (!SecurityLimits.ValidGamePath(path) || size < 0 || size > GameFileTransfer.MaximumSessionBytes) return BadRequest();
        var (server, denied) = await AuthorizeAsync(serverId, token);
        if (denied is not null) return denied;
        if (!OwnsSession(sessionId, serverId, path, size, modified)) return Forbid();
        try { return StatusCode((int)await nodes.CancelUploadSessionAsync(server!.NodeId, serverId, sessionId, path, token)); }
        catch (HttpRequestException) { return StatusCode(StatusCodes.Status502BadGateway); }
    }

    private async Task<(UploadTarget? Server, IActionResult? Denied)> AuthorizeAsync(Guid serverId, CancellationToken token)
    {
        var server = await db.Servers.AsNoTracking().Where(row => row.Id == serverId)
            .Select(row => new UploadTarget(row.NodeId, row.OwnerId, row.IsSuspended, row.DiskLimit)).SingleOrDefaultAsync(token);
        if (server is null) return (null, NotFound());
        if (!await access.AllowsAsync(User, serverId, server.OwnerId, ServerPermission.FileCreate, token)) return (null, Forbid());
        if (server.IsSuspended) return (null, Conflict());
        if (!nodes.IsConfigured(server.NodeId)) return (null, StatusCode(StatusCodes.Status503ServiceUnavailable));
        return (server, null);
    }

    private sealed record UploadTarget(Guid NodeId, Guid OwnerId, bool IsSuspended, int DiskLimit);

    private string? SessionId(Guid serverId, string path, long size, long modified)
    {
        if (ServerAccess.UserId(User) is not { } user || configuration["Jwt:Key"] is not { Length: > 0 } secret) return null;
        var key = HMACSHA256.HashData(Encoding.UTF8.GetBytes(secret), "arcadenode-upload-session"u8);
        var message = Encoding.UTF8.GetBytes($"{user:N}\n{serverId:N}\n{size}\n{modified}\n{path}");
        return Convert.ToHexStringLower(HMACSHA256.HashData(key, message).AsSpan(0, 16));
    }

    private bool OwnsSession(string sessionId, Guid serverId, string path, long size, long modified) =>
        SessionId(serverId, path, size, modified) is { } expected &&
        sessionId.Length == expected.Length &&
        CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(sessionId), Encoding.ASCII.GetBytes(expected));
}
