using System.Net;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using ServerPanel.API.Data;
using ServerPanel.API.Security;
using ServerPanel.API.Security.ApiKeys;
using ServerPanel.API.Services;
using ServerPanel.API.Services.Assistant;

namespace ServerPanel.API.Controllers;

/// <summary>
/// Reads the newest Project Zomboid DebugLog of a server and reports which mods raise Lua errors. The analysis is
/// deterministic (<see cref="ZomboidLogAnalyzer"/>); the assistant only explains it. Owner or administrator only.
/// </summary>
[ApiController]
[Authorize]
[ApiKeyAccess(ApiResources.Servers, personal: true)]
[Route("api/servers/{serverId:guid}/assistant/log-report")]
public sealed class ServerLogReportController(PanelDbContext db, NodeFileClient nodes, ZomboidLogReader reader,
    ServerPanel.API.Services.Mods.ZomboidInstalledMods installed) : ControllerBase
{
    private sealed record Target(Guid NodeId, Guid OwnerId, bool IsSuspended, string DockerImage, string? EggName);

    [HttpGet]
    public async Task<IActionResult> Get(Guid serverId, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        var target = await db.Servers.AsNoTracking().Where(row => row.Id == serverId)
            .Select(row => new Target(row.NodeId, row.OwnerId, row.IsSuspended, row.DockerImage, row.Egg != null ? row.Egg.Name : null))
            .SingleOrDefaultAsync(token);
        if (target is null) return NotFound();
        if (!ServerAccess.CanManage(User, target.OwnerId)) return Forbid();
        if (target.IsSuspended) return Conflict();
        if (!nodes.IsConfigured(target.NodeId)) return StatusCode(StatusCodes.Status503ServiceUnavailable);
        if (!$"{target.DockerImage} {target.EggName}".Contains("zomboid", StringComparison.OrdinalIgnoreCase))
            return Conflict(new { code = "not_zomboid", message = "The log analysis is only available for Project Zomboid servers." });

        try
        {
            var read = await reader.ReadLatestAsync(target.NodeId, serverId, token);
            if (read.Status == HttpStatusCode.NotFound) return NotFound(new { code = "no_log", message = "No DebugLog was found for this server." });
            if (read.Report is null)
                return StatusCode(StatusCodes.Status502BadGateway, new { message = "The log file could not be read." });
            var report = read.Report;
            // The log names a mod by the name in its mod.info; tie it back to the Mod ID the server.ini needs (best effort).
            IReadOnlyList<ServerPanel.API.Services.Mods.InstalledMod> known = [];
            try { known = await installed.ReadAsync(target.NodeId, serverId, token); }
            catch (Exception error) when (error is HttpRequestException or JsonException) { }
            return Ok(new
            {
                file = read.File,
                partial = read.Partial,
                report.LinesRead, report.ErrorBlocks,
                mods = report.Mods.Select(mod => new
                {
                    mod.Mod, mod.Occurrences, recommendation = ZomboidLogAnalyzer.Recommend(mod),
                    modId = known.FirstOrDefault(item => string.Equals(item.Name, mod.Mod, StringComparison.OrdinalIgnoreCase) || string.Equals(item.ModId, mod.Mod, StringComparison.OrdinalIgnoreCase))?.ModId,
                    workshopId = known.FirstOrDefault(item => string.Equals(item.Name, mod.Mod, StringComparison.OrdinalIgnoreCase) || string.Equals(item.ModId, mod.Mod, StringComparison.OrdinalIgnoreCase))?.WorkshopId,
                    issues = mod.Issues.Take(5).Select(issue => new
                    {
                        kind = issue.Kind.ToString(), issue.Message, issue.File, issue.Line, issue.Function, issue.Count,
                        issue.FirstSeen, issue.LastSeen,
                    }),
                }),
                vanillaOccurrences = report.Vanilla?.Occurrences ?? 0,
                loadedMods = report.LoadedMods.Take(300),
                summary = ZomboidLogAnalyzer.ToPrompt(report),
            });
        }
        catch (Exception error) when (error is HttpRequestException or JsonException) { return StatusCode(StatusCodes.Status502BadGateway); }
    }

}
