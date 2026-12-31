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
/// Reinstall: the container is recreated from the approved image and the data volume is kept. Nothing is deleted, so saves
/// and server settings survive; wiping a server is what deleting it is for. Project Zomboid also gets its game files
/// verified and downloaded again on the next start. Wipe is the separate, confirmed action that resets a Zomboid world.
/// The server must be stopped. Owner or administrator only.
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
        if (await IsMigratedAsync(serverId, token)) return Conflict(new { message = MigratedMessage });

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

    public sealed record WipeRequest([StringLength(100)] string? Confirm);

    private const string MigratedMessage = "This server was migrated and keeps its original layout; reinstall and wipe are not available for it.";
    // What makes a Zomboid world: the map and characters, the player database and the logs. "data" holds the same
    // folders on volumes where Zomboid/ only links to them.
    private static readonly string[] WorldFolders = ["Saves", "Logs", "db"];
    private static readonly string[] WorldParents = ["Zomboid", "data"];
    private const int DeleteBatch = 40;
    private const int MaximumPasses = 500;

    private Task<bool> IsMigratedAsync(Guid serverId, CancellationToken token) =>
        db.Servers.AsNoTracking().AnyAsync(s => s.Id == serverId && s.RestoredVolumeSha256 != null, token);

    /// <summary>Deletes the world, player database and logs of a stopped Zomboid server. Server settings and mods stay.</summary>
    [HttpPost("~/api/servers/{serverId:guid}/wipe")]
    [RequestSizeLimit(1024)]
    public async Task<IActionResult> Wipe(Guid serverId, [FromBody] WipeRequest request, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        var row = await db.Servers.AsNoTracking().Where(s => s.Id == serverId)
            .Select(s => new { s.OwnerId, s.Name, s.NodeId, s.DockerImage }).SingleOrDefaultAsync(token);
        if (row is null) return NotFound();
        if (!ServerAccess.CanManage(User, row.OwnerId)) return Forbid();
        if (!string.Equals(request.Confirm?.Trim(), row.Name, StringComparison.Ordinal))
            return BadRequest(new { message = "Type the server name to confirm the wipe." });
        if (!row.DockerImage.Contains("project-zomboid", StringComparison.OrdinalIgnoreCase))
            return Conflict(new { message = "Wipe is only available for Project Zomboid." });
        if (!files.IsConfigured(row.NodeId)) return StatusCode(StatusCodes.Status503ServiceUnavailable);
        if (await IsMigratedAsync(serverId, token)) return Conflict(new { message = MigratedMessage });

        await using var lockScope = scopes.CreateAsyncScope();
        var gate = lockScope.ServiceProvider.GetRequiredService<ServerOperationGate>();
        await using var lease = await gate.AcquireAsync(serverId, token);
        var current = await servers.GetServerByIdAsync(serverId);
        if (current is null) return NotFound();
        if (current.IsSuspended || current.Status != Models.ServerStatus.Stopped || !await docker.IsContainerStoppedAsync(serverId, token))
            return Conflict(new { message = "Stop the server before wiping it." });

        // A browser that gives up must not leave half a world behind.
        using var deadline = new CancellationTokenSource(TimeSpan.FromMinutes(5));
        foreach (var parent in WorldParents)
        {
            var present = await ListNamesAsync(row.NodeId, serverId, parent, deadline.Token);
            if (present is null) return WipeFailed();
            foreach (var name in present.Where(name => WorldFolders.Contains(name, StringComparer.Ordinal)))
                if (!await RemoveAsync(row.NodeId, serverId, parent, [name], deadline.Token)) return WipeFailed();
        }
        return Ok(new { wiped = true });

        ObjectResult WipeFailed() => StatusCode(StatusCodes.Status502BadGateway,
            new { message = "The wipe could not be completed. Some files may already be deleted; run it again." });
    }

    /// <summary>The entry names of a folder (first page), empty when it does not exist, <c>null</c> when the node failed.</summary>
    private async Task<string[]?> ListNamesAsync(Guid nodeId, Guid serverId, string path, CancellationToken token)
    {
        var (status, bytes) = await files.ListAsync(nodeId, serverId, path, null, null, token);
        if (status == HttpStatusCode.NotFound) return [];
        if (status != HttpStatusCode.OK || bytes is null) return null;
        using var document = JsonDocument.Parse(bytes);
        return document.RootElement.TryGetProperty("entries", out var entries) && entries.ValueKind == JsonValueKind.Array
            ? entries.EnumerateArray().Select(entry => entry.TryGetProperty("name", out var name) ? name.GetString() ?? "" : "")
                .Where(name => name.Length > 0 && !name.Contains('/') && SecurityLimits.ValidGamePath(name)).ToArray() : [];
    }

    /// <summary>A world has more files than the node removes in one request, so an oversized tree is emptied from inside.</summary>
    private async Task<bool> RemoveAsync(Guid nodeId, Guid serverId, string directory, string[] names, CancellationToken token)
    {
        var status = await files.DeleteEntriesAsync(nodeId, serverId, directory, names, token);
        if (status == HttpStatusCode.NotFound && names.Length == 1) return true;
        if (status is HttpStatusCode.NoContent or HttpStatusCode.OK) return true;
        if (names.Length > 1)
        {
            foreach (var name in names)
                if (!await RemoveAsync(nodeId, serverId, directory, [name], token)) return false;
            return true;
        }
        if (status is not (HttpStatusCode.RequestEntityTooLarge or HttpStatusCode.GatewayTimeout)) return false;

        var path = $"{directory}/{names[0]}";
        for (var pass = 0; pass < MaximumPasses; pass++)
        {
            var children = await ListNamesAsync(nodeId, serverId, path, token);
            if (children is null) return false;
            if (children.Length == 0) break;
            foreach (var group in children.Chunk(DeleteBatch))
                if (!await RemoveAsync(nodeId, serverId, path, group, token)) return false;
        }
        return await files.DeleteEntriesAsync(nodeId, serverId, directory, names, token) is HttpStatusCode.NoContent or HttpStatusCode.OK;
    }
}
