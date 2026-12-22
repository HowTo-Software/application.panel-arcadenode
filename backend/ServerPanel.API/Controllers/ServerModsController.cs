using System.ComponentModel.DataAnnotations;
using System.Net;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using ServerPanel.API.Data;
using ServerPanel.API.Models;
using ServerPanel.API.Security;
using ServerPanel.API.Services;
using ServerPanel.API.Services.Assistant;
using ServerPanel.API.Services.Mods;
using ServerPanel.API.Security.ApiKeys;

namespace ServerPanel.API.Controllers;

/// <summary>
/// Mod management for Project Zomboid. A server's mod list lives in its server.ini (<c>Mods=</c> holds Mod IDs,
/// <c>WorkshopItems=</c> holds Workshop item numbers, both separated by semicolons). Once that file exists the
/// container no longer re-reads the environment, so the panel edits the two keys in the file itself, on the node.
/// Only the owner or an administrator can change mods; a running server picks the change up on its next start.
/// </summary>
[ApiKeyAccess(ApiResources.Servers, personal: true)]
[ApiController]
[Authorize]
[Route("api/servers/{serverId:guid}/mods")]
public sealed class ServerModsController(PanelDbContext db, NodeFileClient nodes, SteamWorkshopClient steam,
    ZomboidInstalledMods installed, IServiceScopeFactory scopes) : ControllerBase
{
    private const int MaximumWorkshopItems = 300;
    private const int MaximumModIds = 500;
    private const int MaximumValueCharacters = 16_000;
    private const int EnvironmentValueLimit = 4096;
    private static readonly string[] Keys = ["Mods", "WorkshopItems"];

    public sealed record ApplyMods(
        [Required, MaxLength(MaximumWorkshopItems)] string[] WorkshopIds,
        [Required, MaxLength(MaximumModIds)] string[] ModIds,
        [Required, StringLength(64, MinimumLength = 64)] string Revision);

    public sealed record CollectionRequest([Required, StringLength(300)] string Link);

    private sealed record Target(Guid NodeId, Guid OwnerId, ServerStatus Status, bool IsSuspended, bool MigrationPending,
        string DockerImage, string? Environment, string? EggName);

    /// <summary>The server's current mod lists, read from its server.ini.</summary>
    [HttpGet]
    public async Task<IActionResult> Get(Guid serverId, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        var (target, denied) = await AuthorizeAsync(serverId, token);
        if (denied is not null) return denied;
        var game = DetectGame(target!);
        if (game.Game != "project_zomboid")
            return Ok(new { supported = false, game = game.Game, searchEnabled = false });

        try
        {
            var found = await LocateConfigAsync(target!, serverId, token);
            if (found.Status == HttpStatusCode.NotFound)
                return Ok(new { supported = true, game = game.Game, configFound = false, searchEnabled = steam.SearchEnabled, status = target!.Status.ToString() });
            if (found.Status != HttpStatusCode.OK) return StatusCode((int)found.Status);
            return Ok(new
            {
                supported = true, game = game.Game, configFound = true, searchEnabled = steam.SearchEnabled, path = found.Path,
                status = target!.Status.ToString(), canEdit = CanEdit(target),
                workshopIds = Split(found.Values!["WorkshopItems"]), modIds = Split(found.Values["Mods"]), revision = found.Sha256,
            });
        }
        catch (HttpRequestException) { return StatusCode(StatusCodes.Status502BadGateway); }
    }

    /// <summary>The mods found on the server's volume (mod.info of each Workshop item) and the requirements none of them provides.</summary>
    [HttpGet("installed")]
    public async Task<IActionResult> Installed(Guid serverId, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        var (target, denied) = await AuthorizeAsync(serverId, token);
        if (denied is not null) return denied;
        if (DetectGame(target!).Game != "project_zomboid") return Conflict(new { message = "Mods are only managed here for Project Zomboid." });
        try
        {
            var items = await installed.ReadAsync(target!.NodeId, serverId, token);
            var present = items.Select(item => item.ModId).ToHashSet(StringComparer.Ordinal);
            var missing = items.SelectMany(item => item.Require.Where(id => !present.Contains(id)).Select(id => new { mod = item.ModId, requires = id })).Take(200);
            return Ok(new { items, missingRequirements = missing });
        }
        catch (Exception error) when (error is HttpRequestException or JsonException) { return StatusCode(StatusCodes.Status502BadGateway); }
    }

    /// <summary>Finds a Workshop item by link or number (or by name when a Steam key is configured).</summary>
    [HttpGet("workshop/lookup")]
    public async Task<IActionResult> Lookup(Guid serverId, [FromQuery, Required, StringLength(300)] string q, [FromQuery] int page, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        var (_, denied) = await AuthorizeAsync(serverId, token);
        if (denied is not null) return denied;
        try
        {
            var result = await steam.LookupAsync(q, page, 30, token);
            return Ok(new { items = result.Items, total = result.Total, page = result.Page, perPage = result.PerPage, direct = result.Direct });
        }
        catch (WorkshopException error) { return StatusCode(error.Status, new { message = error.Message }); }
    }

    /// <summary>The Workshop catalog (trending, most subscribed, recently updated). Needs a Steam Web API key.</summary>
    [HttpGet("workshop/browse")]
    public async Task<IActionResult> Browse(Guid serverId, [FromQuery, Required, StringLength(32)] string mode, [FromQuery] int page,
        [FromQuery, MaxLength(8)] string[]? tags, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        var (_, denied) = await AuthorizeAsync(serverId, token);
        if (denied is not null) return denied;
        try
        {
            var result = await steam.BrowseAsync(mode, page, 30, tags ?? [], token);
            return Ok(new { items = result.Items, total = result.Total, page = result.Page, perPage = result.PerPage });
        }
        catch (WorkshopException error) { return StatusCode(error.Status, new { message = error.Message }); }
    }

    public sealed record DetailsRequest([Required, MaxLength(100)] string[] Ids);

    /// <summary>Names, images and detected Mod IDs for Workshop items already installed on the server.</summary>
    [HttpPost("workshop/details")]
    public async Task<IActionResult> Details(Guid serverId, [FromBody] DetailsRequest request, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        var (_, denied) = await AuthorizeAsync(serverId, token);
        if (denied is not null) return denied;
        if (request.Ids.Any(id => !ZomboidModIds.IsWorkshopId(id))) return BadRequest();
        try { return Ok(new { items = await steam.DetailsAsync(request.Ids, token) }); }
        catch (WorkshopException error) { return StatusCode(error.Status, new { message = error.Message }); }
    }

    /// <summary>Lists the items of a public Project Zomboid Workshop collection.</summary>
    [HttpPost("workshop/collection")]
    public async Task<IActionResult> Collection(Guid serverId, [FromBody] CollectionRequest request, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        var (_, denied) = await AuthorizeAsync(serverId, token);
        if (denied is not null) return denied;
        try
        {
            var collection = await steam.CollectionAsync(request.Link, token);
            return Ok(new { collectionId = collection.CollectionId, name = collection.Name, total = collection.Total,
                items = collection.Items, unavailableIds = collection.UnavailableIds });
        }
        catch (WorkshopException error) { return StatusCode(error.Status, new { message = error.Message }); }
    }

    /// <summary>Replaces the server's mod lists. The file must not have changed since <c>revision</c> was read.</summary>
    [HttpPut]
    public async Task<IActionResult> Apply(Guid serverId, [FromBody] ApplyMods request, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        var workshop = request.WorkshopIds.Select(id => id.Trim()).ToArray();
        var mods = request.ModIds.Select(id => id.Trim()).ToArray();
        if (workshop.Any(id => !ZomboidModIds.IsWorkshopId(id)) || mods.Any(id => !ZomboidModIds.IsValidModId(id)) ||
            workshop.Distinct(StringComparer.Ordinal).Count() != workshop.Length || mods.Distinct(StringComparer.Ordinal).Count() != mods.Length)
            return BadRequest(new { message = "Use distinct Workshop numbers and valid Mod IDs." });
        var workshopValue = string.Join(';', workshop);
        var modsValue = string.Join(';', mods);
        if (workshopValue.Length > MaximumValueCharacters || modsValue.Length > MaximumValueCharacters)
            return BadRequest(new { message = "The mod lists are too long." });
        if (!request.Revision.All(char.IsAsciiHexDigit)) return BadRequest();

        var (target, denied) = await AuthorizeAsync(serverId, token);
        if (denied is not null) return denied;
        if (DetectGame(target!).Game != "project_zomboid") return Conflict(new { message = "Mods are only managed here for Project Zomboid." });
        if (!CanEdit(target!)) return Conflict(new { message = "The server's mods cannot be changed right now." });

        await using var lockScope = scopes.CreateAsyncScope();
        var gate = lockScope.ServiceProvider.GetRequiredService<ServerOperationGate>();
        await using var lease = await gate.AcquireAsync(serverId, token);
        try
        {
            // The status can change while waiting for the lock.
            target = await db.Servers.AsNoTracking().Where(row => row.Id == serverId).Select(row => new Target(row.NodeId, row.OwnerId, row.Status,
                row.IsSuspended, row.MigrationPending, row.DockerImage, row.EnvironmentVariables, row.Egg != null ? row.Egg.Name : null)).SingleOrDefaultAsync(token);
            if (target is null) return NotFound();
            if (!CanEdit(target)) return Conflict(new { message = "The server's mods cannot be changed right now." });

            var found = await LocateConfigAsync(target, serverId, token);
            if (found.Status != HttpStatusCode.OK) return StatusCode((int)(found.Status == HttpStatusCode.NotFound ? HttpStatusCode.Conflict : found.Status),
                new { message = "The server configuration file was not found. Start the server once so it is created." });
            if (!string.Equals(found.Sha256, request.Revision, StringComparison.OrdinalIgnoreCase))
                return Conflict(new { message = "The configuration changed. Reload the page and try again.", code = "revision" });

            var status = await nodes.SetIniAsync(target.NodeId, serverId, found.Path!,
                new() { ["Mods"] = modsValue, ["WorkshopItems"] = workshopValue }, found.Sha256, token);
            if (status == HttpStatusCode.PreconditionFailed) return Conflict(new { message = "The configuration changed. Reload the page and try again.", code = "revision" });
            if (status == HttpStatusCode.MethodNotAllowed) return StatusCode(StatusCodes.Status405MethodNotAllowed, new { message = "File changes are disabled on this node." });
            if (status != HttpStatusCode.NoContent) return StatusCode((int)status);

            await SyncEnvironmentAsync(serverId, modsValue, workshopValue, token);
            var refreshed = await nodes.ReadIniAsync(target.NodeId, serverId, found.Path!, Keys, token);
            return Ok(new { workshopIds = workshop, modIds = mods, revision = refreshed.Sha256 ?? found.Sha256 });
        }
        catch (HttpRequestException) { return StatusCode(StatusCodes.Status502BadGateway); }
    }

    /// <summary>
    /// Keeps the stored environment (used for provisioning and by the assistant) in step with the file when the
    /// values fit the environment limits; otherwise the file stays the only source of truth.
    /// </summary>
    private async Task SyncEnvironmentAsync(Guid serverId, string mods, string workshop, CancellationToken token)
    {
        if (mods.Length > EnvironmentValueLimit || workshop.Length > EnvironmentValueLimit) return;
        var server = await db.Servers.SingleOrDefaultAsync(row => row.Id == serverId, token);
        if (server is null) return;
        Dictionary<string, string> environment;
        try { environment = JsonSerializer.Deserialize<Dictionary<string, string>>(server.EnvironmentVariables ?? "{}") ?? []; }
        catch (JsonException) { return; }
        environment["MOD_IDS"] = mods;
        environment["WORKSHOP_IDS"] = workshop;
        server.EnvironmentVariables = JsonSerializer.Serialize(environment);
        await db.SaveChangesAsync(token);
    }

    private static bool CanEdit(Target target) =>
        target.Status is not (ServerStatus.Installing or ServerStatus.Suspended) && !target.IsSuspended && !target.MigrationPending;

    private static string[] Split(string? value) =>
        (value ?? "").Split(';', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).Distinct(StringComparer.Ordinal).ToArray();

    private static AssistantGame DetectGame(Target target) =>
        AssistantGameDetector.Detect(target.DockerImage, target.EggName, ParseEnvironment(target.Environment));

    private static Dictionary<string, string> ParseEnvironment(string? json)
    {
        try { return JsonSerializer.Deserialize<Dictionary<string, string>>(json ?? "{}") ?? []; }
        catch (JsonException) { return []; }
    }

    private sealed record Located(HttpStatusCode Status, string? Path, Dictionary<string, string?>? Values, string? Sha256);

    /// <summary>
    /// The game writes to Zomboid/Server/&lt;name&gt;.ini. Older volumes keep it under data/Server (linked from Zomboid,
    /// which the node refuses to follow) and volumes restored from Pterodactyl under .cache/Server. First one wins.
    /// </summary>
    private async Task<Located> LocateConfigAsync(Target target, Guid serverId, CancellationToken token)
    {
        var environment = ParseEnvironment(target.Environment);
        var name = environment.GetValueOrDefault("SERVER_NAME") ?? "";
        var safe = new string(name.Replace(' ', '_').Where(character => char.IsAsciiLetterOrDigit(character) || character is '_' or '-').ToArray());
        var names = new List<string>();
        // The name the entrypoint actually used comes first.
        var used = environment.GetValueOrDefault("SERVER_NAME_SAFE") ?? "";
        foreach (var candidate in new[] { used, safe.Length > 0 ? safe : "servertest", name })
            if (candidate.Length is > 0 and <= 128 && !candidate.Contains('/') && !candidate.Contains('\\') && !candidate.Contains("..") &&
                !candidate.Any(char.IsControl) && !names.Contains(candidate)) names.Add(candidate);

        var last = HttpStatusCode.NotFound;
        foreach (var root in new[] { "Zomboid/Server", "data/Server", ".cache/Server" })
            foreach (var candidate in names)
            {
                var path = $"{root}/{candidate}.ini";
                var (status, values, sha) = await nodes.ReadIniAsync(target.NodeId, serverId, path, Keys, token);
                if (status == HttpStatusCode.OK) return new(status, path, values, sha);
                if (status != HttpStatusCode.NotFound) last = status;
            }
        return new(last, null, null, null);
    }

    private async Task<(Target? Server, IActionResult? Denied)> AuthorizeAsync(Guid serverId, CancellationToken token)
    {
        var target = await db.Servers.AsNoTracking().Where(row => row.Id == serverId).Select(row => new Target(row.NodeId, row.OwnerId, row.Status,
            row.IsSuspended, row.MigrationPending, row.DockerImage, row.EnvironmentVariables, row.Egg != null ? row.Egg.Name : null))
            .SingleOrDefaultAsync(token);
        if (target is null) return (null, NotFound());
        if (!ServerAccess.CanManage(User, target.OwnerId)) return (null, Forbid());
        if (!nodes.IsConfigured(target.NodeId)) return (null, StatusCode(StatusCodes.Status503ServiceUnavailable));
        return (target, null);
    }
}
