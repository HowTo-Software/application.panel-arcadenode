using System.ComponentModel.DataAnnotations;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using ServerPanel.API.Data;
using ServerPanel.API.Models;

namespace ServerPanel.API.Controllers;

[ApiController]
[Authorize(Roles = "Admin,SuperAdmin")]
[Route("api/admin/locations")]
public sealed class LocationsController(PanelDbContext db) : ControllerBase
{
    public sealed record LocationInput([Required, StringLength(60)] string Name, [StringLength(200)] string? Description);
    public sealed record Assignment(Guid? LocationId);
    public sealed record LocationView(Guid Id, string Name, string Description, IReadOnlyList<Guid> NodeIds);

    [HttpGet]
    public async Task<IActionResult> List(CancellationToken token)
    {
        var locations = await db.Locations.AsNoTracking().OrderBy(row => row.Name).ToListAsync(token);
        var nodes = await db.Nodes.AsNoTracking().Where(node => node.LocationId != null)
            .Select(node => new { node.Id, node.LocationId }).ToListAsync(token);
        return Ok(locations.Select(location => new LocationView(location.Id, location.Name, location.Description,
            nodes.Where(node => node.LocationId == location.Id).Select(node => node.Id).ToList())));
    }

    [HttpPost]
    public async Task<IActionResult> Create(LocationInput input, CancellationToken token)
    {
        var name = input.Name.Trim();
        if (name.Length == 0) return BadRequest();
        if (await db.Locations.AnyAsync(row => row.Name == name, token)) return Conflict(new { message = "A location with that name already exists." });
        var location = new Location { Name = name, Description = input.Description?.Trim() ?? "" };
        db.Locations.Add(location);
        await db.SaveChangesAsync(token);
        return StatusCode(StatusCodes.Status201Created, new LocationView(location.Id, location.Name, location.Description, []));
    }

    [HttpPut("{id:guid}")]
    public async Task<IActionResult> Update(Guid id, LocationInput input, CancellationToken token)
    {
        var location = await db.Locations.SingleOrDefaultAsync(row => row.Id == id, token);
        if (location is null) return NotFound();
        var name = input.Name.Trim();
        if (name.Length == 0) return BadRequest();
        if (await db.Locations.AnyAsync(row => row.Id != id && row.Name == name, token))
            return Conflict(new { message = "A location with that name already exists." });
        location.Name = name;
        location.Description = input.Description?.Trim() ?? "";
        await db.SaveChangesAsync(token);
        return NoContent();
    }

    [HttpDelete("{id:guid}")]
    public async Task<IActionResult> Delete(Guid id, CancellationToken token)
    {
        var location = await db.Locations.SingleOrDefaultAsync(row => row.Id == id, token);
        if (location is null) return NotFound();
        if (await db.Nodes.AnyAsync(node => node.LocationId == id, token))
            return Conflict(new { message = "Move the nodes of this location before deleting it." });
        db.Locations.Remove(location);
        await db.SaveChangesAsync(token);
        return NoContent();
    }

    [HttpPut("nodes/{nodeId:guid}")]
    public async Task<IActionResult> Assign(Guid nodeId, Assignment input, CancellationToken token)
    {
        var node = await db.Nodes.SingleOrDefaultAsync(row => row.Id == nodeId, token);
        if (node is null) return NotFound();
        if (input.LocationId is { } id && !await db.Locations.AnyAsync(row => row.Id == id, token)) return BadRequest();
        node.LocationId = input.LocationId;
        await db.SaveChangesAsync(token);
        return NoContent();
    }
}
