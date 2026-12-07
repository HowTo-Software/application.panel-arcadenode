using System.ComponentModel.DataAnnotations;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using ServerPanel.API.Data;
using ServerPanel.API.Models;
using ServerPanel.API.Services;

namespace ServerPanel.API.Controllers;

public sealed record PlanDto(Guid Id, string Code, string Name, string Description, Guid? EggId, string? CartridgeId, int MemoryLimit,
    int CpuLimit, int DiskLimit, Dictionary<string, JsonElement> Variables, Guid[] AllowedNodeIds, bool IsActive, DateTime CreatedAt, DateTime? UpdatedAt);

public sealed record SavePlanRequest(
    [Required, StringLength(64, MinimumLength = 2)] string Code,
    [Required, StringLength(100, MinimumLength = 1)] string Name,
    [StringLength(500)] string? Description,
    Guid? EggId,
    [StringLength(100)] string? CartridgeId,
    [Range(128, 1048576)] int MemoryLimit,
    [Range(1, 6400)] int CpuLimit,
    [Range(256, 10485760)] int DiskLimit,
    Dictionary<string, JsonElement>? Variables,
    Guid[]? AllowedNodeIds,
    bool IsActive = true);

/// <summary>The catalog of plans an outside system may order. Super administrators only, session sign-in only.</summary>
[ApiController]
[Authorize(Roles = "SuperAdmin", AuthenticationSchemes = JwtBearerDefaults.AuthenticationScheme)]
[Route("api/admin/plans")]
public sealed partial class ProvisioningPlansController(PanelDbContext db, ICartridgeService cartridges) : ControllerBase
{
    private const int MaximumPlans = 200;

    [GeneratedRegex("^[a-z0-9][a-z0-9-]{1,63}$")] private static partial Regex CodePattern();

    internal static PlanDto Map(ProvisioningPlan plan) => new(plan.Id, plan.Code, plan.Name, plan.Description, plan.EggId, plan.CartridgeId,
        plan.MemoryLimit, plan.CpuLimit, plan.DiskLimit, ParseVariables(plan.Variables), ParseNodes(plan.AllowedNodeIds), plan.IsActive, plan.CreatedAt, plan.UpdatedAt);

    internal static Dictionary<string, JsonElement> ParseVariables(string? json)
    {
        try { return JsonSerializer.Deserialize<Dictionary<string, JsonElement>>(json ?? "{}") ?? []; }
        catch (JsonException) { return []; }
    }

    internal static Guid[] ParseNodes(string? json)
    {
        try { return JsonSerializer.Deserialize<Guid[]>(json ?? "[]") ?? []; }
        catch (JsonException) { return []; }
    }

    [HttpGet]
    public async Task<IActionResult> List(CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        var plans = await db.ProvisioningPlans.AsNoTracking().OrderBy(plan => plan.Code).ToListAsync(token);
        return Ok(plans.Select(Map));
    }

    [HttpPost]
    [EnableRateLimiting("sensitive")]
    [RequestSizeLimit(16384)]
    public async Task<IActionResult> Create([FromBody] SavePlanRequest request, CancellationToken token)
    {
        if (await Validate(request, null, token) is { } invalid) return invalid;
        if (await db.ProvisioningPlans.CountAsync(token) >= MaximumPlans) return Conflict(new { message = "You have reached the limit of plans." });
        var plan = new ProvisioningPlan();
        Apply(plan, request);
        db.ProvisioningPlans.Add(plan);
        await db.SaveChangesAsync(token);
        return Ok(Map(plan));
    }

    [HttpPut("{id:guid}")]
    [EnableRateLimiting("sensitive")]
    [RequestSizeLimit(16384)]
    public async Task<IActionResult> Update(Guid id, [FromBody] SavePlanRequest request, CancellationToken token)
    {
        var plan = await db.ProvisioningPlans.SingleOrDefaultAsync(row => row.Id == id, token);
        if (plan is null) return NotFound();
        if (await Validate(request, id, token) is { } invalid) return invalid;
        Apply(plan, request);
        plan.UpdatedAt = DateTime.UtcNow;
        await db.SaveChangesAsync(token);
        return Ok(Map(plan));
    }

    /// <summary>Plans are switched off rather than deleted while records point to them by code.</summary>
    [HttpDelete("{id:guid}")]
    [EnableRateLimiting("sensitive")]
    public async Task<IActionResult> Delete(Guid id, CancellationToken token)
    {
        var plan = await db.ProvisioningPlans.SingleOrDefaultAsync(row => row.Id == id, token);
        if (plan is null) return NotFound();
        if (await db.ProvisioningRecords.AnyAsync(record => record.PlanCode == plan.Code, token))
            return Conflict(new { message = "Servers were created from this plan. Turn it off instead of deleting it." });
        db.ProvisioningPlans.Remove(plan);
        await db.SaveChangesAsync(token);
        return NoContent();
    }

    private static void Apply(ProvisioningPlan plan, SavePlanRequest request)
    {
        plan.Code = request.Code;
        plan.Name = request.Name.Trim();
        plan.Description = request.Description?.Trim() ?? "";
        plan.EggId = request.EggId;
        plan.CartridgeId = string.IsNullOrWhiteSpace(request.CartridgeId) ? null : request.CartridgeId.Trim();
        plan.MemoryLimit = request.MemoryLimit;
        plan.CpuLimit = request.CpuLimit;
        plan.DiskLimit = request.DiskLimit;
        plan.Variables = request.Variables is { Count: > 0 } ? JsonSerializer.Serialize(request.Variables) : null;
        plan.AllowedNodeIds = request.AllowedNodeIds is { Length: > 0 } ? JsonSerializer.Serialize(request.AllowedNodeIds.Distinct()) : null;
        plan.IsActive = request.IsActive;
    }

    private async Task<IActionResult?> Validate(SavePlanRequest request, Guid? existing, CancellationToken token)
    {
        if (!CodePattern().IsMatch(request.Code)) return BadRequest(new { message = "The plan code uses lowercase letters, digits and hyphens (2 to 64 characters)." });
        if (request.Name.Any(char.IsControl) || (request.Description?.Any(char.IsControl) ?? false)) return BadRequest(new { message = "Invalid text." });
        if ((request.EggId is null) == string.IsNullOrWhiteSpace(request.CartridgeId))
            return BadRequest(new { message = "Choose exactly one of egg and cartridge." });
        if (request.EggId is { } eggId && !await db.Eggs.AnyAsync(egg => egg.Id == eggId, token)) return BadRequest(new { message = "The egg does not exist." });
        if (!string.IsNullOrWhiteSpace(request.CartridgeId) && cartridges.GetCartridgeById(request.CartridgeId.Trim()) is null)
            return BadRequest(new { message = "The cartridge does not exist." });
        if (request.Variables is { Count: > 50 } || request.Variables?.Any(pair => pair.Key.Length > 100 || pair.Value.ValueKind is JsonValueKind.Object or JsonValueKind.Array || pair.Value.ToString().Length > 1000) == true)
            return BadRequest(new { message = "Variables must be simple values." });
        if (request.AllowedNodeIds is { Length: > 0 })
        {
            var ids = request.AllowedNodeIds.Distinct().ToArray();
            if (await db.Nodes.CountAsync(node => ids.Contains(node.Id), token) != ids.Length) return BadRequest(new { message = "A node in the list does not exist." });
        }
        if (await db.ProvisioningPlans.AnyAsync(plan => plan.Code == request.Code && plan.Id != existing, token))
            return Conflict(new { message = "A plan with this code already exists." });
        return null;
    }
}
