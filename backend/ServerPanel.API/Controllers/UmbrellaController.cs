using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using ServerPanel.API.Services.Assistant;

namespace ServerPanel.API.Controllers;

/// <summary>State of the Umbrella API stubs the assistant reads, and a manual "check now". Super administrators only.</summary>
[ApiController]
[Authorize(Roles = "SuperAdmin")]
[Route("api/admin/umbrella")]
public sealed class UmbrellaController(UmbrellaUpdater updater, UmbrellaIndex index) : ControllerBase
{
    [HttpGet]
    public IActionResult Get()
    {
        Response.Headers.CacheControl = "no-store";
        return Ok(new { configured = index.IsConfigured, status = updater.Status() });
    }

    [HttpPost("check")]
    [EnableRateLimiting("sensitive")]
    public async Task<IActionResult> Check(CancellationToken token)
    {
        if (!updater.Enabled) return Conflict(new { message = "Automatic updates of the Umbrella stubs are off." });
        var updated = await updater.CheckAsync(token);
        return Ok(new { updated, status = updater.Status() });
    }
}
