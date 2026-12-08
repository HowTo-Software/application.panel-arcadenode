using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using ServerPanel.API.Common;
using ServerPanel.API.Data;
using ServerPanel.API.DTOs;
using ServerPanel.API.Security;
using ServerPanel.API.Security.ApiKeys;

namespace ServerPanel.API.Controllers;

/// <summary>
/// What was changed on one server and by whom, from the panel's audit trail. The owner and administrators can read it;
/// source addresses are shown to administrators only.
/// </summary>
[ApiController]
[Authorize]
[ApiKeyAccess(ApiResources.Servers, personal: true)]
[Route("api/servers/{serverId:guid}/activity")]
public sealed class ServerActivityController(PanelDbContext db) : ControllerBase
{
    public sealed record ActivityEntry(Guid Id, DateTime Timestamp, string? Username, string Method, string Action, int StatusCode, string? IpAddress);

    [HttpGet]
    public async Task<IActionResult> Get(Guid serverId, int page = 1, int pageSize = 25, CancellationToken token = default)
    {
        Response.Headers.CacheControl = "no-store";
        var owner = await db.Servers.AsNoTracking().Where(server => server.Id == serverId).Select(server => (Guid?)server.OwnerId).SingleOrDefaultAsync(token);
        if (owner is null) return NotFound();
        if (!ServerAccess.CanManage(User, owner.Value)) return Forbid();

        (page, pageSize) = Pagination.Resolve(page, pageSize);
        var query = db.AuditLogs.AsNoTracking().Where(log => log.ServerId == serverId);
        var total = await query.CountAsync(token);
        var rows = await query.OrderByDescending(log => log.Timestamp).Skip(Pagination.Skip(page, pageSize)).Take(pageSize).ToListAsync(token);
        var admin = User.IsInRole("Admin") || User.IsInRole("SuperAdmin");
        var items = rows.Select(log => new ActivityEntry(log.Id, log.Timestamp, log.Username, log.Method, ActionOf(log.Path),
            log.StatusCode, admin ? log.IpAddress : null)).ToList();
        return Ok(new PagedResult<ActivityEntry>(items, page, pageSize, total));
    }

    /// <summary>The part of the route after <c>/servers/{id}</c>, for example <c>/power</c>. Other ids stay out of the label.</summary>
    internal static string ActionOf(string path)
    {
        var parts = path.Split('/', StringSplitOptions.RemoveEmptyEntries);
        var at = Array.FindIndex(parts, part => part.Equals("servers", StringComparison.OrdinalIgnoreCase));
        var rest = at >= 0 && at + 2 <= parts.Length ? parts[(at + 2)..] : [];
        return "/" + string.Join('/', rest.Select(part => Guid.TryParse(part, out _) ? "{id}" : part));
    }
}
