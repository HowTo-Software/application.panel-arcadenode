using System.ComponentModel.DataAnnotations;
using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using ServerPanel.API.Data;
using ServerPanel.API.Services;

namespace ServerPanel.API.Controllers;

/// <summary>Panel-wide settings. Super administrators only, and never reachable with an API key.</summary>
[ApiController]
[Authorize(Roles = "SuperAdmin")]
[Route("api/admin/settings")]
public sealed class PanelSettingsController(PanelDbContext db, PanelSettings settings) : ControllerBase
{
    public sealed record SettingEntry(string Key, int Value, int Default, int Min, int Max, DateTime? UpdatedAt);
    public sealed record ChangeSetting([Range(0, int.MaxValue)] int Value);

    [HttpGet]
    public async Task<IActionResult> List(CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        var stored = await db.PanelSettings.AsNoTracking().ToDictionaryAsync(row => row.Key, token);
        var items = new List<SettingEntry>();
        foreach (var definition in PanelSettings.Definitions)
            items.Add(new(definition.Key, await settings.GetAsync(definition.Key, token), definition.Default, definition.Min, definition.Max,
                stored.TryGetValue(definition.Key, out var row) ? row.UpdatedAt : null));
        return Ok(new { items });
    }

    [HttpPut("{key}")]
    [RequestSizeLimit(256)]
    public async Task<IActionResult> Change(string key, [FromBody] ChangeSetting request, CancellationToken token)
    {
        if (PanelSettings.Find(key) is null) return NotFound();
        _ = Guid.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var userId);
        try { await settings.SetAsync(key, request.Value, userId == Guid.Empty ? null : userId, token); }
        catch (ValidationException error) { return BadRequest(new { message = error.Message }); }
        return NoContent();
    }
}
