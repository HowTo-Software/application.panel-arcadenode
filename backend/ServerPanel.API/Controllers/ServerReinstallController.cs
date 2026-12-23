using System.ComponentModel.DataAnnotations;
using System.Net;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using ServerPanel.API.Data;
using ServerPanel.API.Security;
using ServerPanel.API.Security.ApiKeys;
using ServerPanel.API.Services;

namespace ServerPanel.API.Controllers;

/// <summary>
/// Reinstall: the container is recreated from the approved image and the data volume is kept. Nothing is deleted, so saves
/// and server settings survive; wiping a server is what deleting it is for. Project Zomboid also gets its game files
/// verified and downloaded again on the next start. The server must be stopped. Owner or administrator only.
/// </summary>
[ApiController]
[Authorize]
[ApiKeyAccess(ApiResources.Servers, personal: true)]
[Route("api/servers/{serverId:guid}/reinstall")]
public sealed class ServerReinstallController(PanelDbContext db, IServerService servers, IDockerService docker, NodeFileClient files,
    IServiceScopeFactory scopes) : ControllerBase
{
    // The Zomboid entrypoint runs "app_update 380870 validate" while this file exists and removes it when SteamCMD succeeds.
    private const string ZomboidReinstallMarker = ".cache/steam-install.pending";

    [HttpPost]
    public async Task<IActionResult> Reinstall(Guid serverId, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        var row = await db.Servers.AsNoTracking().Where(s => s.Id == serverId)
            .Select(s => new { s.OwnerId, s.NodeId }).SingleOrDefaultAsync(token);
        if (row is null) return NotFound();
        if (!ServerAccess.CanManage(User, row.OwnerId)) return Forbid();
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

            await servers.ReconfigureServerAsync(serverId, new DTOs.ReconfigureServerRequest(null, null, null, null, null, null));
            if (!current.DockerImage.Contains("project-zomboid", StringComparison.OrdinalIgnoreCase))
                return Ok(new { recreated = true, gameFiles = false });

            using var marker = new MemoryStream("reinstall\n"u8.ToArray());
            var status = await files.UploadAsync(row.NodeId, serverId, ZomboidReinstallMarker, marker, marker.Length, token);
            // No .cache folder means the game was never installed here, so the next start installs it anyway.
            if (status != HttpStatusCode.NotFound && (int)status is < 200 or >= 300)
                return StatusCode(StatusCodes.Status502BadGateway, new { message = "The container was recreated but the game reinstall could not be scheduled." });
            return Ok(new { recreated = true, gameFiles = true });
        }
        catch (ValidationException error) { return BadRequest(new { message = error.Message }); }
    }
}
