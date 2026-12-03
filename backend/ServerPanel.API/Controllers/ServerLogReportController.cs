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
public sealed class ServerLogReportController(PanelDbContext db, NodeFileClient nodes) : ControllerBase
{
    private static readonly string[] LogFolders = ["Zomboid/Logs", "Logs"];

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
            foreach (var folder in LogFolders)
            {
                var (status, listing) = await nodes.ListAsync(target.NodeId, serverId, folder, null, null, token);
                if (status == HttpStatusCode.NotFound || listing is null) continue;
                var newest = Newest(listing);
                if (newest is null) continue;
                var (downloaded, bytes) = await nodes.DownloadAsync(target.NodeId, serverId, $"{folder}/{newest}", token);
                if (bytes is null)
                    return StatusCode(downloaded == HttpStatusCode.RequestEntityTooLarge ? StatusCodes.Status413PayloadTooLarge : StatusCodes.Status502BadGateway,
                        new { message = "The log file could not be read." });
                var report = ZomboidLogAnalyzer.Analyze(Lines(bytes));
                return Ok(new
                {
                    file = newest,
                    report.LinesRead, report.ErrorBlocks,
                    mods = report.Mods.Select(mod => new
                    {
                        mod.Mod, mod.Occurrences, recommendation = ZomboidLogAnalyzer.Recommend(mod),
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
            return NotFound(new { code = "no_log", message = "No DebugLog was found for this server." });
        }
        catch (Exception error) when (error is HttpRequestException or JsonException) { return StatusCode(StatusCodes.Status502BadGateway); }
    }

    /// <summary>The newest DebugLog by file name: they start with the date and time.</summary>
    private static string? Newest(byte[] listing)
    {
        using var document = JsonDocument.Parse(listing);
        if (!document.RootElement.TryGetProperty("entries", out var entries) || entries.ValueKind != JsonValueKind.Array) return null;
        return entries.EnumerateArray()
            .Where(entry => entry.TryGetProperty("isDirectory", out var dir) && dir.ValueKind == JsonValueKind.False)
            .Select(entry => entry.TryGetProperty("name", out var name) ? name.GetString() ?? "" : "")
            .Where(name => name.Contains("DebugLog", StringComparison.OrdinalIgnoreCase) && name.EndsWith(".txt", StringComparison.OrdinalIgnoreCase))
            .OrderByDescending(name => name, StringComparer.Ordinal).FirstOrDefault();
    }

    private static IEnumerable<string> Lines(byte[] bytes)
    {
        using var reader = new StreamReader(new MemoryStream(bytes), Encoding.UTF8);
        while (reader.ReadLine() is { } line) yield return line;
    }
}
