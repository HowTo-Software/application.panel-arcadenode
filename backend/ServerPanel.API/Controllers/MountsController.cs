using System.ComponentModel.DataAnnotations;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using ServerPanel.API.Data;
using ServerPanel.API.Models;
using ServerPanel.API.Security;
using ServerPanel.API.Services;

namespace ServerPanel.API.Controllers;

/// <summary>
/// Extra folders of a node inside a game. Which folders exist is decided only by the operator, in the node's
/// configuration; here a SuperAdmin chooses which servers receive each one. The container is rebuilt to apply it.
/// </summary>
[ApiController]
[Authorize(Roles = "SuperAdmin")]
[Route("api/admin/mounts")]
public sealed class MountsController(PanelDbContext db, DockerEnrollment enrollment) : ControllerBase
{
    public sealed record MountServer(Guid Id, string Name, bool Stopped);
    public sealed record MountView(Guid NodeId, string NodeName, string Name, string Source, string Target, bool ReadOnly,
        IReadOnlyList<MountServer> Servers);
    public sealed record ServerMounts([Required, MaxLength(8)] string[] Mounts);

    [HttpGet]
    public async Task<IActionResult> List(CancellationToken token)
    {
        var nodes = await db.Nodes.AsNoTracking().OrderBy(node => node.Name)
            .Select(node => new { node.Id, node.Name, node.DockerEndpoint }).ToListAsync(token);
        var servers = await db.Servers.AsNoTracking().Where(server => server.Mounts != null)
            .Select(server => new { server.Id, server.Name, server.NodeId, server.Mounts, server.Status }).ToListAsync(token);
        var views = new List<MountView>();
        foreach (var node in nodes)
        foreach (var mount in enrollment.MountsOf(node.DockerEndpoint))
            views.Add(new MountView(node.Id, node.Name, mount.Name, mount.Source, mount.Target, mount.ReadOnly,
                servers.Where(server => server.NodeId == node.Id && ContainerPolicy.MountNames(server.Mounts).Contains(mount.Name))
                    .Select(server => new MountServer(server.Id, server.Name, server.Status is ServerStatus.Stopped or ServerStatus.Error))
                    .ToList()));
        return Ok(views);
    }

    [HttpPut("servers/{serverId:guid}")]
    public async Task<IActionResult> Set(Guid serverId, ServerMounts input, [FromServices] IServiceScopeFactory scopes,
        [FromServices] IDockerService docker, [FromServices] ILogger<MountsController> logger, CancellationToken token)
    {
        // The lock is a transaction of its own scope: saving through it would be undone when the lock is released.
        await using var lockScope = scopes.CreateAsyncScope();
        await using var lease = await lockScope.ServiceProvider.GetRequiredService<ServerOperationGate>().AcquireAsync(serverId, token);
        var server = await db.Servers.SingleOrDefaultAsync(row => row.Id == serverId, token);
        if (server is null) return NotFound();
        if (server.MigrationPending || server.Status is not (ServerStatus.Stopped or ServerStatus.Error) || string.IsNullOrWhiteSpace(server.ContainerId))
            return Conflict(new { message = "Stop the server before changing its mounts." });
        var endpoint = await db.Nodes.AsNoTracking().Where(node => node.Id == server.NodeId).Select(node => node.DockerEndpoint).SingleAsync(token);
        var allowed = enrollment.MountsOf(endpoint).Select(mount => mount.Name).ToHashSet(StringComparer.Ordinal);
        var names = input.Mounts.Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal).ToArray();
        if (names.Any(name => !allowed.Contains(name))) return BadRequest(new { message = "That mount is not available on this node." });

        var before = server.Mounts;
        server.Mounts = names.Length == 0 ? null : JsonSerializer.Serialize(names);
        if (server.Mounts == before) return NoContent();
        var container = await docker.BeginRecreateAsync(server);
        try
        {
            server.ContainerId = container;
            await db.SaveChangesAsync(token);
        }
        catch
        {
            try { await docker.RollbackRecreateAsync(server, container); }
            catch (InvalidOperationException error) { logger.LogError(error, "Could not restore the previous container of server {ServerId} after a failed save.", serverId); }
            throw;
        }
        await docker.CommitRecreateAsync(server);
        return NoContent();
    }
}
