using System.ComponentModel.DataAnnotations;
using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using ServerPanel.API.Data;
using ServerPanel.API.Security;
using ServerPanel.API.Security.ApiKeys;
using ServerPanel.API.Services;

namespace ServerPanel.API.Controllers;

/// <summary>
/// Reinstall: the container is recreated from the approved image, keeping the data volume. With <c>WipeData</c> the
/// server's files are also deleted, and the caller must type the server's name to confirm. The server must be stopped.
/// Owner or administrator only.
/// </summary>
[ApiController]
[Authorize]
[ApiKeyAccess(ApiResources.Servers, personal: true)]
[Route("api/servers/{serverId:guid}/reinstall")]
public sealed class ServerReinstallController(PanelDbContext db, IServerService servers, IDockerService docker, NodeFileClient files,
    IServiceScopeFactory scopes) : ControllerBase
{
    public sealed record ReinstallRequest(bool WipeData, [StringLength(100)] string? Confirm);

    private const int Chunk = 40;
    private const int MaxPasses = 200;

    [HttpPost]
    [RequestSizeLimit(1024)]
    public async Task<IActionResult> Reinstall(Guid serverId, [FromBody] ReinstallRequest request, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        var row = await db.Servers.AsNoTracking().Where(s => s.Id == serverId)
            .Select(s => new { s.OwnerId, s.Name, s.NodeId }).SingleOrDefaultAsync(token);
        if (row is null) return NotFound();
        if (!ServerAccess.CanManage(User, row.OwnerId)) return Forbid();
        if (request.WipeData && !string.Equals(request.Confirm?.Trim(), row.Name, StringComparison.Ordinal))
            return BadRequest(new { message = "Type the server name to confirm deleting its files." });
        if (!files.IsConfigured(row.NodeId)) return StatusCode(StatusCodes.Status503ServiceUnavailable);

        await using var lockScope = scopes.CreateAsyncScope();
        var gate = lockScope.ServiceProvider.GetRequiredService<ServerOperationGate>();
        await using var lease = await gate.AcquireAsync(serverId, token);
        try
        {
            var current = await servers.GetServerByIdAsync(serverId);
            if (current is null) return NotFound();
            if (current.IsSuspended || current.Status != Models.ServerStatus.Stopped || !await docker.IsContainerStoppedAsync(serverId, token))
                return Conflict(new { message = "Stop the server before changing its configuration." });

            // Recreating first means a failure here leaves the files untouched and the previous container in place.
            await servers.ReconfigureServerAsync(serverId, new DTOs.ReconfigureServerRequest(null, null, null, null, null, null));
            if (!request.WipeData) return Ok(new { recreated = true, wiped = false });

            var removed = await WipeAsync(row.NodeId, serverId, token);
            return removed is null ? StatusCode(StatusCodes.Status502BadGateway, new { message = "The container was recreated but the files could not be fully deleted." })
                : Ok(new { recreated = true, wiped = true, removed });
        }
        catch (ValidationException error) { return BadRequest(new { message = error.Message }); }
    }

    /// <summary>Deletes the top-level entries of the volume page by page. Returns the count, or <c>null</c> when the node refused.</summary>
    private async Task<int?> WipeAsync(Guid nodeId, Guid serverId, CancellationToken token)
    {
        var removed = 0;
        for (var pass = 0; pass < MaxPasses; pass++)
        {
            var (status, bytes) = await files.ListAsync(nodeId, serverId, "", null, null, token);
            if (status == HttpStatusCode.NotFound) return removed;
            if (bytes is null) return null;
            using var document = JsonDocument.Parse(bytes);
            var names = document.RootElement.TryGetProperty("entries", out var entries) && entries.ValueKind == JsonValueKind.Array
                ? entries.EnumerateArray().Select(entry => entry.TryGetProperty("name", out var name) ? name.GetString() ?? "" : "")
                    .Where(name => name.Length > 0 && SecurityLimits.ValidGamePath(name) && !name.Contains('/')).ToArray() : [];
            if (names.Length == 0) return removed;
            foreach (var group in names.Chunk(Chunk))
            {
                var result = await files.DeleteEntriesAsync(nodeId, serverId, "", group, token);
                if (result is not (HttpStatusCode.NoContent or HttpStatusCode.OK)) return null;
                removed += group.Length;
            }
        }
        return null;
    }
}
