using System.ComponentModel.DataAnnotations;
using System.Text.Json;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using ServerPanel.API.DTOs;
using ServerPanel.API.Models;
using ServerPanel.API.Security;
using ServerPanel.API.Services;
using ServerPanel.API.Services.Assistant;

namespace ServerPanel.API.Controllers;

[ApiController]
[Authorize]
[Route("api/servers/{serverId:guid}/assistant")]
public sealed class AssistantController(IServerService servers, IDockerService docker, ServerAccess access,
    AssistantContextBuilder contextBuilder, LocalGameAssistant assistant, ZomboidLogReader logReader, NodeFileClient nodes) : ControllerBase
{
    private const int MaximumHistory = 20;
    private const int MaximumHistoryCharacters = 12_000;

    public sealed record StreamRequest(
        [Required, StringLength(2000)] string Question,
        bool IncludeRuntime = false,
        List<AssistantMessage>? History = null,
        [StringLength(80)] string? Section = null,
        [StringLength(4000)] string? ReportedError = null,
        bool IncludeLogAnalysis = false);

    /// <summary>Whether the local assistant is reachable and which model it uses.</summary>
    [HttpGet("status")]
    public async Task<IActionResult> Status(Guid serverId, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        var server = await servers.GetServerByIdAsync(serverId);
        if (server is null) return NotFound();
        if (!await access.AllowsAsync(User, serverId, server.OwnerId, ServerPermission.Assistant, token)) return Forbid();
        var status = await assistant.GetStatusAsync(includeModels: false, token);
        return Ok(new { enabled = status.Enabled, connected = status.Connected, model = status.Model });
    }

    /// <summary>Answers a question and streams the reply as newline-delimited JSON events.</summary>
    [HttpPost("stream")]
    [EnableRateLimiting("assistant")]
    [RequestSizeLimit(64 * 1024)]
    public async Task Stream(Guid serverId, [FromBody] StreamRequest request, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        Response.Headers.XContentTypeOptions = "nosniff";
        var prepared = await PrepareAsync(serverId, request, token);
        if (prepared.Error is not null)
        {
            Response.StatusCode = prepared.Error.Value;
            return;
        }

        await using var events = assistant.StreamAsync(prepared.Request!, token).GetAsyncEnumerator(token);
        if (!await events.MoveNextAsync()) { Response.StatusCode = StatusCodes.Status502BadGateway; return; }
        if (events.Current is LocalGameAssistant.AssistantFailure first) { Response.StatusCode = first.Status; return; }

        Response.ContentType = "application/x-ndjson";
        Response.Headers["X-Accel-Buffering"] = "no";
        do
        {
            var line = events.Current switch
            {
                LocalGameAssistant.AssistantDelta delta => JsonSerializer.Serialize(new { type = "delta", text = delta.Text }),
                LocalGameAssistant.AssistantDone done => JsonSerializer.Serialize(new { type = "done", runtimeIncluded = done.RuntimeIncluded, model = done.Model }),
                LocalGameAssistant.AssistantFailure failure => JsonSerializer.Serialize(new { type = "error", status = failure.Status }),
                _ => null
            };
            if (line is null) continue;
            await Response.WriteAsync(line + "\n", token);
            await Response.Body.FlushAsync(token);
        }
        while (await events.MoveNextAsync());
    }

    /// <summary>Non-streaming variant kept for existing clients.</summary>
    [HttpPost]
    [EnableRateLimiting("assistant")]
    [RequestSizeLimit(64 * 1024)]
    public async Task<IActionResult> Ask(Guid serverId, [FromBody] StreamRequest request, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        var prepared = await PrepareAsync(serverId, request, token);
        if (prepared.Error is { } status) return StatusCode(status);
        var result = await assistant.AskAsync(prepared.Request!, token);
        return result.Answer is not null ? Ok(new { answer = result.Answer, runtimeIncluded = result.RuntimeIncluded }) : StatusCode(result.Status);
    }

    private async Task<(LocalGameAssistant.AssistantRequest? Request, int? Error)> PrepareAsync(Guid serverId, StreamRequest request, CancellationToken token)
    {
        if (string.IsNullOrWhiteSpace(request.Question)) return (null, StatusCodes.Status400BadRequest);
        var history = request.History ?? [];
        if (history.Count > MaximumHistory ||
            history.Any(message => message.Role is not ("user" or "assistant") || message.Content is null || message.Content.Length > MaximumHistoryCharacters))
            return (null, StatusCodes.Status400BadRequest);

        var server = await servers.GetServerByIdAsync(serverId);
        if (server is null) return (null, StatusCodes.Status404NotFound);
        var granted = await access.ResolveAsync(User, serverId, server.OwnerId, token);
        var required = request.IncludeRuntime ? ServerPermission.Assistant | ServerPermission.View : ServerPermission.Assistant;
        if (!ServerAccess.Allows(granted, required)) return (null, StatusCodes.Status403Forbidden);

        Func<CancellationToken, Task<ServerStatsDto?>>? observe = request.IncludeRuntime && !server.IsSuspended &&
            !string.IsNullOrEmpty(server.ContainerId)
            ? cancellation => docker.GetContainerStatsAsync(serverId, cancellation)
            : null;
        // Reading a log needs the same right as the log report: the owner or an administrator.
        ZomboidLogRead? log = null;
        if (request.IncludeLogAnalysis)
        {
            if (!ServerAccess.CanManage(User, server.OwnerId)) return (null, StatusCodes.Status403Forbidden);
            if (!server.DockerImage.Contains("zomboid", StringComparison.OrdinalIgnoreCase)) return (null, StatusCodes.Status409Conflict);
            if (server.IsSuspended || !nodes.IsConfigured(server.NodeId)) return (null, StatusCodes.Status409Conflict);
            try { log = await logReader.ReadLatestAsync(server.NodeId, serverId, token); }
            catch (Exception error) when (error is HttpRequestException or JsonException) { return (null, StatusCodes.Status502BadGateway); }
            if (log.Report is null) return (null, log.Status == System.Net.HttpStatusCode.NotFound ? StatusCodes.Status404NotFound : StatusCodes.Status502BadGateway);
        }
        var context = await contextBuilder.BuildAsync(server, granted, request.Section, request.ReportedError, token, log);
        return (new(server, request.Question.Trim(), history.Select(message => message with { Content = message.Content.Trim() }).ToList(),
            context, observe), null);
    }
}

[ApiController]
[Route("api/admin/assistant")]
[Authorize(Roles = "Admin,SuperAdmin")]
public sealed class AssistantAdminController(LocalGameAssistant assistant) : ControllerBase
{
    public sealed record ModelChoice([Required, StringLength(120)] string Model);

    /// <summary>Connection state, the selected model and every model installed on the Ollama server.</summary>
    [HttpGet]
    public async Task<IActionResult> Get([FromQuery] bool refresh, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        if (refresh) await assistant.DiscoverModelsAsync(token, refresh: true);
        var status = await assistant.GetStatusAsync(includeModels: true, token);
        return Ok(new { enabled = status.Enabled, connected = status.Connected, model = status.Model, canChangeModel = status.CanChangeModel, models = status.Models });
    }

    /// <summary>Selects the model the assistant uses. It must be installed on the connected Ollama server.</summary>
    [HttpPut("model")]
    public async Task<IActionResult> Select([FromBody] ModelChoice choice, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        if (!assistant.IsEnabled) return StatusCode(StatusCodes.Status503ServiceUnavailable);
        if (!LocalGameAssistant.IsValidModel(choice.Model)) return BadRequest();
        var (connected, models) = await assistant.DiscoverModelsAsync(token, refresh: true);
        if (!connected) return StatusCode(StatusCodes.Status502BadGateway);
        if (!models.Contains(choice.Model, StringComparer.Ordinal)) return NotFound();
        if (!assistant.CanChangeModel) return Conflict(new { message = "Configure LocalAssistant:SettingsPath to change the model at runtime." });
        return assistant.TrySelectModel(choice.Model) ? Ok(new { model = choice.Model }) : StatusCode(StatusCodes.Status500InternalServerError);
    }
}
