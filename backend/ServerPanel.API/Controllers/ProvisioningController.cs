using System.ComponentModel.DataAnnotations;
using System.Security.Claims;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using ServerPanel.API.Data;
using ServerPanel.API.DTOs;
using ServerPanel.API.Models;
using ServerPanel.API.Security.ApiKeys;
using ServerPanel.API.Services;

namespace ServerPanel.API.Controllers;

public sealed record ProvisionRequest(
    [Required, StringLength(128, MinimumLength = 1)] string ExternalId,
    [Required, StringLength(64, MinimumLength = 2)] string PlanCode,
    [Required, EmailAddress, StringLength(320)] string OwnerEmail,
    [Required, StringLength(100, MinimumLength = 1)] string Name,
    Dictionary<string, JsonElement>? Variables = null);

/// <summary>
/// What an outside system (the sales site) uses to order and manage servers. Only an application key holding the
/// <c>provisioning</c> resource may call it, orders always name a plan from the catalog (never raw resources), creation
/// is idempotent per external id, and a key only ever reaches the servers it created itself.
/// </summary>
[ApiController]
[Authorize]
[ApiKeyAccess(ApiResources.Provisioning)]
[Route("api/provisioning")]
public sealed partial class ProvisioningController(PanelDbContext db, IServerService servers, ILogger<ProvisioningController> logger) : ControllerBase
{
    private static readonly TimeSpan PendingExpiry = TimeSpan.FromMinutes(10);

    [GeneratedRegex(@"^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$")] private static partial Regex ExternalIdPattern();

    private Guid? KeyId() =>
        ApiKeyDefaults.IsApiKey(User) && User.FindFirstValue(ApiKeyDefaults.KindClaim) == "application" &&
        Guid.TryParse(User.FindFirstValue(ApiKeyDefaults.KeyIdClaim), out var id) ? id : null;

    /// <summary>The active plans the key may order.</summary>
    [HttpGet("plans")]
    public async Task<IActionResult> Plans(CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        if (KeyId() is null) return Forbid();
        var plans = await db.ProvisioningPlans.AsNoTracking().Where(plan => plan.IsActive).OrderBy(plan => plan.Code).ToListAsync(token);
        return Ok(plans.Select(plan => new { plan.Code, plan.Name, plan.Description, plan.MemoryLimit, plan.CpuLimit, plan.DiskLimit }));
    }

    /// <summary>Orders a server. Repeating the same external id returns the same server instead of creating another.</summary>
    [HttpPost("servers")]
    [RequestSizeLimit(16384)]
    public async Task<IActionResult> Create([FromBody] ProvisionRequest request, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        if (KeyId() is not { } keyId) return Forbid();
        if (!ExternalIdPattern().IsMatch(request.ExternalId)) return BadRequest(new { code = "invalid_external_id", message = "The external id uses letters, digits and . _ : - (up to 128 characters)." });
        if (request.Name.Any(char.IsControl)) return BadRequest(new { message = "Invalid name." });
        if (request.Variables is { Count: > 20 } || request.Variables?.Any(pair => pair.Key.Length > 100 || pair.Value.ValueKind is JsonValueKind.Object or JsonValueKind.Array or JsonValueKind.Null || pair.Value.ToString().Length > 500) == true)
            return BadRequest(new { code = "invalid_variables", message = "Variables must be simple values." });

        var existing = await db.ProvisioningRecords.Include(record => record.Server).SingleOrDefaultAsync(record => record.ApiKeyId == keyId && record.ExternalId == request.ExternalId, token);
        if (existing is not null)
        {
            if (existing.State == ProvisioningState.Pending && DateTime.UtcNow - existing.CreatedAt >= PendingExpiry)
            {
                // A request that died while creating the server left only the claim: free it so the order can be retried.
                db.ProvisioningRecords.Remove(existing);
                await db.SaveChangesAsync(token);
            }
            else return await Existing(existing, request, token);
        }

        var plan = await db.ProvisioningPlans.AsNoTracking().SingleOrDefaultAsync(row => row.Code == request.PlanCode && row.IsActive, token);
        if (plan is null) return NotFound(new { code = "plan_not_found", message = "The plan does not exist or is not available." });
        var owner = await db.Users.AsNoTracking().Where(user => user.Email == request.OwnerEmail && user.IsActive).Select(user => new { user.Id }).FirstOrDefaultAsync(token);
        if (owner is null) return UnprocessableEntity(new { code = "owner_not_found", message = "No active account has this email." });

        var claim = new ProvisioningRecord { ApiKeyId = keyId, ExternalId = request.ExternalId, PlanCode = plan.Code, OwnerId = owner.Id };
        db.ProvisioningRecords.Add(claim);
        try { await db.SaveChangesAsync(token); }
        catch (DbUpdateException)
        {
            // Another request with the same external id won the claim.
            db.Entry(claim).State = EntityState.Detached;
            var winner = await db.ProvisioningRecords.Include(record => record.Server).SingleOrDefaultAsync(record => record.ApiKeyId == keyId && record.ExternalId == request.ExternalId, token);
            return winner is null ? Conflict(new { code = "in_progress", message = "Try again." }) : await Existing(winner, request, token);
        }

        try
        {
            var server = await PlaceAsync(plan, request, owner.Id, token);
            if (server is null)
            {
                await Release(claim);
                return Conflict(new { code = "no_capacity", message = "No node has room for this plan right now." });
            }
            claim.ServerId = server.Id;
            claim.State = ProvisioningState.Active;
            await db.SaveChangesAsync(CancellationToken.None);
            return Created($"api/provisioning/servers/{Uri.EscapeDataString(request.ExternalId)}", Describe(claim, server));
        }
        catch (ValidationException error)
        {
            await Release(claim);
            return UnprocessableEntity(new { code = "invalid_order", message = error.Message });
        }
        catch (Exception error) when (error is not OperationCanceledException)
        {
            await Release(claim);
            logger.LogError("Provisioning failed for an order ({ErrorType}).", error.GetType().Name);
            return StatusCode(StatusCodes.Status502BadGateway, new { code = "provisioning_failed", message = "The server could not be created. Try again." });
        }
    }

    [HttpGet("servers/{externalId}")]
    public async Task<IActionResult> Get(string externalId, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        if (await Find(externalId, token) is not { } record) return NotFound();
        return Ok(await DescribeAsync(record, token));
    }

    [HttpPost("servers/{externalId}/suspend")]
    public Task<IActionResult> Suspend(string externalId, CancellationToken token) => Change(externalId, suspend: true, cancel: false, token);

    [HttpPost("servers/{externalId}/unsuspend")]
    public Task<IActionResult> Unsuspend(string externalId, CancellationToken token) => Change(externalId, suspend: false, cancel: false, token);

    /// <summary>Cancels the order: the server is suspended and marked cancelled, and its data stays until it is deleted.</summary>
    [HttpPost("servers/{externalId}/cancel")]
    public Task<IActionResult> Cancel(string externalId, CancellationToken token) => Change(externalId, suspend: true, cancel: true, token);

    /// <summary>Permanently deletes the server and its data. Only an order that was cancelled first can be deleted.</summary>
    [HttpDelete("servers/{externalId}")]
    public async Task<IActionResult> Delete(string externalId, CancellationToken token)
    {
        if (await Find(externalId, token) is not { } record) return NotFound();
        if (record.State != ProvisioningState.Cancelled) return Conflict(new { code = "not_cancelled", message = "Cancel the order before deleting it." });
        try
        {
            if (record.ServerId is { } serverId && !await servers.DeleteServerAsync(serverId)) logger.LogWarning("A cancelled order pointed to a server that was already gone.");
        }
        catch (ValidationException error) { return Conflict(new { code = "delete_blocked", message = error.Message }); }
        db.ProvisioningRecords.Remove(record);
        await db.SaveChangesAsync(token);
        return NoContent();
    }

    private async Task<IActionResult> Change(string externalId, bool suspend, bool cancel, CancellationToken token)
    {
        if (await Find(externalId, token) is not { } record) return NotFound();
        if (record.ServerId is not { } serverId) return Conflict(new { code = "no_server", message = "This order has no server." });
        try { if (!await servers.SuspendServerAsync(serverId, suspend)) return NotFound(); }
        catch (ValidationException error) { return Conflict(new { code = "change_blocked", message = error.Message }); }
        record.State = cancel ? ProvisioningState.Cancelled : ProvisioningState.Active;
        record.CancelledAt = cancel ? DateTime.UtcNow : null;
        await db.SaveChangesAsync(token);
        return Ok(await DescribeAsync(record, token));
    }

    private async Task<ProvisioningRecord?> Find(string externalId, CancellationToken token)
    {
        if (KeyId() is not { } keyId || !ExternalIdPattern().IsMatch(externalId)) return null;
        return await db.ProvisioningRecords.SingleOrDefaultAsync(record => record.ApiKeyId == keyId && record.ExternalId == externalId, token);
    }

    private async Task<IActionResult> Existing(ProvisioningRecord record, ProvisionRequest request, CancellationToken token)
    {
        if (!string.Equals(record.PlanCode, request.PlanCode, StringComparison.Ordinal))
            return Conflict(new { code = "external_id_conflict", message = "This external id was already used for a different order." });
        if (record.State == ProvisioningState.Pending)
        {
            Response.Headers.RetryAfter = "5";
            return Conflict(new { code = "in_progress", message = "The server is still being created." });
        }
        return Ok(await DescribeAsync(record, token));
    }

    private async Task Release(ProvisioningRecord claim)
    {
        db.ProvisioningRecords.Remove(claim);
        await db.SaveChangesAsync(CancellationToken.None);
    }

    /// <summary>Tries the plan's nodes in turn and returns the first server that fits; null when none has room.</summary>
    private async Task<ServerDto?> PlaceAsync(ProvisioningPlan plan, ProvisionRequest request, Guid ownerId, CancellationToken token)
    {
        var allowed = ProvisioningPlansController.ParseNodes(plan.AllowedNodeIds);
        var nodes = await db.Nodes.AsNoTracking().Where(node => !node.IsMaintenanceMode && (allowed.Length == 0 || allowed.Contains(node.Id)))
            .OrderBy(node => node.Servers.Count).Select(node => node.Id).ToListAsync(token);
        var variables = new Dictionary<string, object>();
        foreach (var (key, value) in request.Variables ?? []) variables[key] = Plain(value);
        foreach (var (key, value) in ProvisioningPlansController.ParseVariables(plan.Variables)) variables[key] = Plain(value);
        foreach (var nodeId in nodes)
        {
            try
            {
                return plan.EggId is { } eggId
                    ? await servers.CreateServerFromEggAsync(eggId, new CreateEggServerRequest(request.Name.Trim(), null, nodeId, plan.MemoryLimit, plan.CpuLimit, plan.DiskLimit, null, variables, null), ownerId)
                    : await servers.CreateServerFromCartridgeAsync(new CreateCartridgeServerRequest(request.Name.Trim(), null, nodeId, plan.CartridgeId!, plan.MemoryLimit, plan.CpuLimit, plan.DiskLimit, null, variables, null), ownerId);
            }
            catch (ValidationException error) when (error.Message.Contains("capacity", StringComparison.OrdinalIgnoreCase) || error.Message.Contains("port", StringComparison.OrdinalIgnoreCase)) { }
        }
        return null;
    }

    private static object Plain(JsonElement value) => value.ValueKind switch
    {
        JsonValueKind.Number when value.TryGetInt64(out var number) => number,
        JsonValueKind.Number => value.GetDouble(),
        JsonValueKind.True => true,
        JsonValueKind.False => false,
        _ => value.ToString(),
    };

    private async Task<object> DescribeAsync(ProvisioningRecord record, CancellationToken token) =>
        Describe(record, record.ServerId is { } id ? await servers.GetServerByIdAsync(id) : null);

    private static object Describe(ProvisioningRecord record, ServerDto? server) => new
    {
        externalId = record.ExternalId, planCode = record.PlanCode, state = record.State.ToString().ToLowerInvariant(),
        createdAt = record.CreatedAt, cancelledAt = record.CancelledAt,
        server = server is null ? null : new
        {
            server.Id, server.Identifier, server.Name, status = server.Status.ToString().ToLowerInvariant(), isSuspended = server.IsSuspended,
            address = server.IpAddress, server.Port, server.MemoryLimit, server.CpuLimit, server.DiskLimit, node = server.NodeName,
        },
    };
}
