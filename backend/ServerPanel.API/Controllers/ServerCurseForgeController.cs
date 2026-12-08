using System.ComponentModel.DataAnnotations;
using System.Net;
using System.Text.Json;
using ArcadeNode.Transfers;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using ServerPanel.API.Data;
using ServerPanel.API.Models;
using ServerPanel.API.Security;
using ServerPanel.API.Security.ApiKeys;
using ServerPanel.API.Services;
using ServerPanel.API.Services.Assistant;
using ServerPanel.API.Services.Mods;

namespace ServerPanel.API.Controllers;

/// <summary>
/// Minecraft Java mods from CurseForge. The server's Minecraft version and mod loader come from its own settings, and
/// only files built for exactly that version and loader can be installed. The file is downloaded by the node, from a
/// CurseForge CDN address only, straight into the server's mods folder. Owner or administrator only.
/// </summary>
[ApiController]
[Authorize]
[ApiKeyAccess(ApiResources.Servers, personal: true)]
[Route("api/servers/{serverId:guid}/mods/curseforge")]
public sealed class ServerCurseForgeController(PanelDbContext db, NodeFileClient nodes, CurseForgeClient curseForge) : ControllerBase
{
    public sealed record InstallRequest([Range(1, int.MaxValue)] int ModId, [Range(1, int.MaxValue)] int FileId);

    private sealed record Target(Guid NodeId, Guid OwnerId, bool IsSuspended, string DockerImage, string? Environment, string? EggName);

    private sealed record Compatibility(bool Supported, string? Reason, string? Version, string? Loader, int LoaderType);

    /// <summary>What the panel could read about the server, and whether mods can be installed.</summary>
    [HttpGet]
    public async Task<IActionResult> Get(Guid serverId, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        var (target, denied) = await AuthorizeAsync(serverId, token);
        if (denied is not null) return denied;
        var game = DetectGame(target!);
        if (game.Game != "minecraft") return Ok(new { supported = false, game = game.Game, configured = curseForge.IsConfigured });
        var compatibility = Check(game);
        return Ok(new
        {
            supported = compatibility.Supported, reason = compatibility.Reason, game = game.Game, edition = game.Edition,
            version = compatibility.Version, loader = compatibility.Loader, configured = curseForge.IsConfigured,
        });
    }

    [HttpGet("search")]
    public async Task<IActionResult> Search(Guid serverId, [FromQuery, StringLength(100)] string? q, [FromQuery] int index, [FromQuery] string? sort,
        CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        var (target, denied) = await AuthorizeAsync(serverId, token);
        if (denied is not null) return denied;
        var compatibility = Check(DetectGame(target!));
        if (!compatibility.Supported) return Conflict(new { code = compatibility.Reason, message = Reasons[compatibility.Reason!] });
        try
        {
            var result = await curseForge.SearchAsync(q ?? "", compatibility.Version!, compatibility.LoaderType, index, sort, token);
            return Ok(new { items = result.Items, index = result.Index, pageSize = result.PageSize, total = result.Total });
        }
        catch (CurseForgeException error) { return StatusCode(error.Status, new { message = error.Message }); }
    }

    [HttpGet("{modId:int}/files")]
    public async Task<IActionResult> Files(Guid serverId, int modId, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        var (target, denied) = await AuthorizeAsync(serverId, token);
        if (denied is not null) return denied;
        var compatibility = Check(DetectGame(target!));
        if (!compatibility.Supported) return Conflict(new { code = compatibility.Reason, message = Reasons[compatibility.Reason!] });
        try
        {
            var files = await curseForge.FilesAsync(modId, compatibility.Version!, compatibility.LoaderType, token);
            // The panel decides what is installable: a trusted address and a safe name, or the file is listed as unavailable.
            return Ok(new
            {
                items = files.Select(file => new
                {
                    file.Id, file.DisplayName, file.FileName, file.Release, file.Date, file.Length,
                    installable = ModDownloadPolicy.IsValidFileName(file.FileName) && file.Length is > 0 and <= ModDownloadPolicy.MaximumBytes,
                }),
            });
        }
        catch (CurseForgeException error) { return StatusCode(error.Status, new { message = error.Message }); }
    }

    /// <summary>The .jar and .zip files in the server's mods folder.</summary>
    [HttpGet("installed")]
    public async Task<IActionResult> Installed(Guid serverId, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        var (target, denied) = await AuthorizeAsync(serverId, token);
        if (denied is not null) return denied;
        try
        {
            var (status, bytes) = await nodes.ListAsync(target!.NodeId, serverId, ModDownloadPolicy.Directory, null, null, token);
            if (status == HttpStatusCode.NotFound) return Ok(new { items = Array.Empty<string>() });
            if (bytes is null) return StatusCode((int)status);
            using var document = JsonDocument.Parse(bytes);
            var names = document.RootElement.TryGetProperty("entries", out var entries) && entries.ValueKind == JsonValueKind.Array
                ? entries.EnumerateArray()
                    .Where(entry => entry.TryGetProperty("isDirectory", out var dir) && dir.ValueKind == JsonValueKind.False)
                    .Select(entry => entry.TryGetProperty("name", out var name) ? name.GetString() ?? "" : "")
                    .Where(name => name.EndsWith(".jar", StringComparison.OrdinalIgnoreCase) || name.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
                    .Order(StringComparer.OrdinalIgnoreCase).ToArray() : [];
            return Ok(new { items = names });
        }
        catch (Exception error) when (error is HttpRequestException or JsonException) { return StatusCode(StatusCodes.Status502BadGateway); }
    }

    [HttpPost("install")]
    [RequestSizeLimit(1024)]
    public async Task<IActionResult> Install(Guid serverId, [FromBody] InstallRequest request, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        var (target, denied) = await AuthorizeAsync(serverId, token);
        if (denied is not null) return denied;
        var compatibility = Check(DetectGame(target!));
        if (!compatibility.Supported) return Conflict(new { code = compatibility.Reason, message = Reasons[compatibility.Reason!] });
        try
        {
            var file = (await curseForge.FilesAsync(request.ModId, compatibility.Version!, compatibility.LoaderType, token))
                .FirstOrDefault(item => item.Id == request.FileId);
            if (file is null)
                return Conflict(new { code = "file_incompatible", message = "The selected file is not compatible with this server version and mod loader." });
            if (!ModDownloadPolicy.IsValidFileName(file.FileName) || file.Length is <= 0 or > ModDownloadPolicy.MaximumBytes)
                return Conflict(new { code = "file_unsupported", message = "This file cannot be installed automatically." });

            var url = file.DownloadUrl ?? await curseForge.DownloadUrlAsync(file.ModId, file.Id, token);
            if (!ModDownloadPolicy.IsTrustedUrl(url))
                return Conflict(new { code = "download_unavailable", message = "This author does not provide a supported server download for this file." });

            var status = await nodes.PullAsync(target!.NodeId, serverId, url!, file.FileName, file.Length, file.Sha1, token);
            return status switch
            {
                HttpStatusCode.Created => Ok(new { fileName = file.FileName, installed = true }),
                HttpStatusCode.Conflict => Conflict(new { code = "already_installed", message = "This mod file is already installed." }),
                HttpStatusCode.MethodNotAllowed => StatusCode(StatusCodes.Status405MethodNotAllowed, new { message = "File changes are disabled on this node." }),
                HttpStatusCode.UnprocessableEntity => StatusCode(StatusCodes.Status422UnprocessableEntity,
                    new { code = "integrity", message = "The downloaded file did not match what CurseForge published. Nothing was installed." }),
                HttpStatusCode.NotFound => StatusCode(StatusCodes.Status501NotImplemented,
                    new { code = "node_outdated", message = "This node cannot download mods yet. Update the node service." }),
                _ => StatusCode((int)status)
            };
        }
        catch (CurseForgeException error) { return StatusCode(error.Status, new { message = error.Message }); }
        catch (HttpRequestException) { return StatusCode(StatusCodes.Status502BadGateway); }
    }

    private static readonly Dictionary<string, string> Reasons = new()
    {
        ["not_minecraft"] = "CurseForge mods are available for Minecraft servers only.",
        ["bedrock"] = "Minecraft Bedrock was detected. This installer handles Java mods only.",
        ["not_configured"] = "CurseForge is not configured by the administrator.",
        ["version_unknown"] = "The Minecraft version could not be read from this server. Set its version to an exact version such as 1.20.1.",
        ["loader_unknown"] = "The mod loader could not be read from this server. Set the server type to Forge, Fabric, Quilt or NeoForge.",
        ["loader_plugins"] = "This server runs plugins (Paper, Spigot or similar), not mods. Individual CurseForge mods need Forge, Fabric, Quilt or NeoForge.",
        ["loader_vanilla"] = "This server is Vanilla. Individual CurseForge mods need Forge, Fabric, Quilt or NeoForge.",
    };

    private Compatibility Check(AssistantGame game)
    {
        if (game.Game != "minecraft") return new(false, "not_minecraft", null, null, 0);
        if (game.Edition == "bedrock") return new(false, "bedrock", null, null, 0);
        if (!curseForge.IsConfigured) return new(false, "not_configured", game.Version, game.Loader, 0);
        if (game.Version is null) return new(false, "version_unknown", null, game.Loader, 0);
        if (game.Loader is null) return new(false, "loader_unknown", game.Version, null, 0);
        if (game.Loader == "vanilla") return new(false, "loader_vanilla", game.Version, game.Loader, 0);
        if (CurseForgeClient.LoaderType(game.Loader) is not { } type) return new(false, "loader_plugins", game.Version, game.Loader, 0);
        return new(true, null, game.Version, game.Loader, type);
    }

    private static AssistantGame DetectGame(Target target)
    {
        Dictionary<string, string> environment;
        try { environment = JsonSerializer.Deserialize<Dictionary<string, string>>(target.Environment ?? "{}") ?? []; }
        catch (JsonException) { environment = []; }
        return AssistantGameDetector.Detect(target.DockerImage, target.EggName, environment);
    }

    private async Task<(Target? Server, IActionResult? Denied)> AuthorizeAsync(Guid serverId, CancellationToken token)
    {
        var target = await db.Servers.AsNoTracking().Where(row => row.Id == serverId)
            .Select(row => new Target(row.NodeId, row.OwnerId, row.IsSuspended, row.DockerImage, row.EnvironmentVariables, row.Egg != null ? row.Egg.Name : null))
            .SingleOrDefaultAsync(token);
        if (target is null) return (null, NotFound());
        if (!ServerAccess.CanManage(User, target.OwnerId)) return (null, Forbid());
        if (target.IsSuspended) return (null, Conflict());
        if (!nodes.IsConfigured(target.NodeId)) return (null, StatusCode(StatusCodes.Status503ServiceUnavailable));
        return (target, null);
    }
}
