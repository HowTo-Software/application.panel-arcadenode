using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using ServerPanel.API.Common;
using ServerPanel.API.Data;
using ServerPanel.API.DTOs;
using ServerPanel.API.Models;

namespace ServerPanel.API.Controllers;

/// <summary>Every server of the panel, searched and paged in the database.</summary>
[ApiController]
[Authorize(Roles = "Admin,SuperAdmin")]
[Route("api/admin/servers")]
public sealed class AdminServersController(PanelDbContext db) : ControllerBase
{
    public sealed record ServerRow(Guid Id, string Name, string Identifier, string OwnerUsername, Guid NodeId, string NodeName,
        ServerStatus Status, bool IsSuspended, int MemoryLimit, int DiskLimit, int Port);

    [HttpGet]
    public async Task<IActionResult> List([FromQuery] string? search, [FromQuery] Guid? nodeId, [FromQuery] int? page,
        [FromQuery] int? pageSize, CancellationToken token)
    {
        var (p, size) = Pagination.Resolve(page, pageSize);
        var query = db.Servers.AsNoTracking().AsQueryable();
        if (nodeId is { } node) query = query.Where(server => server.NodeId == node);
        if (!string.IsNullOrWhiteSpace(search))
        {
            // Lower-cased on both sides: PostgreSQL compares text case-sensitively, SQL Server usually does not.
            var term = search.Trim().ToLower();
            if (term.Length > 100) return BadRequest();
            query = query.Where(server => server.Name.ToLower().Contains(term) || server.Identifier.ToLower().Contains(term) ||
                server.Owner.Username.ToLower().Contains(term));
        }
        var total = await query.CountAsync(token);
        var rows = await query.OrderBy(server => server.Name).ThenBy(server => server.Id)
            .Skip(Pagination.Skip(p, size)).Take(size)
            .Select(server => new ServerRow(server.Id, server.Name, server.Identifier, server.Owner.Username, server.NodeId,
                server.Node.Name, server.Status, server.IsSuspended, server.MemoryLimit, server.DiskLimit, server.Port))
            .ToListAsync(token);
        var result = new PagedResult<ServerRow>(rows, p, size, total);
        Response.ApplyPaginationHeaders(result);
        return Ok(result.Items);
    }
}
