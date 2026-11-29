using System.ComponentModel.DataAnnotations;
using System.Security.Claims;
using System.Text.Json;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using ServerPanel.API.Data;
using ServerPanel.API.Models;
using ServerPanel.API.Security;
using ServerPanel.API.Security.ApiKeys;

namespace ServerPanel.API.Controllers;

public sealed record ApiKeyDto(Guid Id, string Kind, string Identifier, string Name, string Access,
    IReadOnlyDictionary<string, string> Permissions, IReadOnlyList<string> AllowedIps, DateTime? ExpiresAt,
    DateTime? LastUsedAt, string? LastUsedIp, DateTime CreatedAt, string? CreatedBy);

public sealed record CreatedApiKeyDto(ApiKeyDto Key, string Token);

public sealed record CreatePersonalKeyRequest(
    [Required, StringLength(200, MinimumLength = 1)] string Name,
    bool AllowWrite = false,
    string[]? AllowedIps = null,
    [Range(1, 730)] int? ExpiresInDays = null);

public sealed record CreateApplicationKeyRequest(
    [Required, StringLength(200, MinimumLength = 1)] string Name,
    [Required] Dictionary<string, string> Permissions,
    string[]? AllowedIps = null,
    [Range(1, 730)] int? ExpiresInDays = null);

/// <summary>
/// Creating and revoking keys needs a signed-in session. An API key can never manage keys (that would let a stolen
/// key mint more), so both controllers accept the session scheme only.
/// </summary>
internal static class ApiKeyMapping
{
    public static ApiKeyDto Map(ApiKey key, string? createdBy = null) => new(key.Id, key.Kind.ToString().ToLowerInvariant(), key.Identifier,
        key.Name, key.Access.ToString().ToLowerInvariant(),
        ApiKeyPermissions.Parse(key.Permissions).ToDictionary(pair => pair.Key, pair => pair.Value.ToString().ToLowerInvariant()),
        ApiKeyIpList.Parse(key.AllowedIps), key.ExpiresAt, key.LastUsedAt, key.LastUsedIp, key.CreatedAt, createdBy);

    public static string Prefix(ApiKeyKind kind) => kind == ApiKeyKind.Application ? ApiKeyTokens.ApplicationPrefix : ApiKeyTokens.PersonalPrefix;
}

[ApiController]
[Route("api/account/api-keys")]
[Authorize(AuthenticationSchemes = JwtBearerDefaults.AuthenticationScheme)]
public sealed class ApiKeysController(PanelDbContext db) : ControllerBase
{
    private const int MaximumPersonalKeys = 25;

    [HttpGet]
    public async Task<IActionResult> List(CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        if (UserId() is not { } userId) return Unauthorized();
        var keys = await db.ApiKeys.AsNoTracking().Where(key => key.UserId == userId && key.Kind == ApiKeyKind.Personal)
            .OrderByDescending(key => key.CreatedAt).ToListAsync(token);
        return Ok(keys.Select(key => ApiKeyMapping.Map(key)));
    }

    [HttpPost]
    [EnableRateLimiting("sensitive")]
    [RequestSizeLimit(8192)]
    public async Task<IActionResult> Create([FromBody] CreatePersonalKeyRequest request, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        if (UserId() is not { } userId) return Unauthorized();
        if (request.Name.Any(char.IsControl) || string.IsNullOrWhiteSpace(request.Name)) return BadRequest(new { message = "Invalid key name." });
        var ips = ApiKeyIpList.Normalize(request.AllowedIps);
        if (ips is null) return BadRequest(new { message = "Use valid IP addresses or CIDR ranges (up to 20)." });

        var now = DateTime.UtcNow;
        var active = await db.ApiKeys.CountAsync(key => key.UserId == userId && key.Kind == ApiKeyKind.Personal &&
            (key.ExpiresAt == null || key.ExpiresAt > now), token);
        if (active >= MaximumPersonalKeys) return Conflict(new { message = "You have reached the limit of 25 API keys." });

        var created = ApiKeyTokens.Generate(ApiKeyKind.Personal);
        var key = new ApiKey
        {
            Kind = ApiKeyKind.Personal, Identifier = created.Identifier, TokenHash = created.TokenHash, Name = request.Name.Trim(),
            Access = request.AllowWrite ? ApiAccessLevel.Write : ApiAccessLevel.Read, UserId = userId,
            AllowedIps = ips.Length == 0 ? null : JsonSerializer.Serialize(ips),
            ExpiresAt = request.ExpiresInDays is { } days ? now.AddDays(days) : null,
        };
        db.ApiKeys.Add(key);
        await db.SaveChangesAsync(token);
        return Ok(new CreatedApiKeyDto(ApiKeyMapping.Map(key), created.Token));
    }

    [HttpDelete("{id:guid}")]
    [EnableRateLimiting("sensitive")]
    public async Task<IActionResult> Delete(Guid id, CancellationToken token)
    {
        if (UserId() is not { } userId) return Unauthorized();
        var removed = await db.ApiKeys.Where(key => key.Id == id && key.UserId == userId && key.Kind == ApiKeyKind.Personal).ExecuteDeleteAsync(token);
        return removed == 0 ? NotFound() : NoContent();
    }

    private Guid? UserId() => Guid.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var id) ? id : null;
}

[ApiController]
[Route("api/admin/api-keys")]
[Authorize(Roles = "SuperAdmin", AuthenticationSchemes = JwtBearerDefaults.AuthenticationScheme)]
public sealed class ApplicationApiKeysController(PanelDbContext db) : ControllerBase
{
    private const int MaximumApplicationKeys = 100;

    /// <summary>The resources a key can be granted, so clients never hard-code them.</summary>
    [HttpGet("resources")]
    public IActionResult Resources() => Ok(ApiResources.Grantable);

    [HttpGet]
    public async Task<IActionResult> List(CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        var keys = await db.ApiKeys.AsNoTracking().Include(key => key.User).Where(key => key.Kind == ApiKeyKind.Application)
            .OrderByDescending(key => key.CreatedAt).ToListAsync(token);
        return Ok(keys.Select(key => ApiKeyMapping.Map(key, key.User.Username)));
    }

    [HttpPost]
    [EnableRateLimiting("sensitive")]
    [RequestSizeLimit(8192)]
    public async Task<IActionResult> Create([FromBody] CreateApplicationKeyRequest request, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        if (!Guid.TryParse(User.FindFirstValue(ClaimTypes.NameIdentifier), out var userId)) return Unauthorized();
        if (request.Name.Any(char.IsControl) || string.IsNullOrWhiteSpace(request.Name)) return BadRequest(new { message = "Invalid key name." });
        var permissions = ApiKeyPermissions.Validate(request.Permissions);
        if (permissions is null) return BadRequest(new { message = "Choose at least one valid resource with the level read or write." });
        var ips = ApiKeyIpList.Normalize(request.AllowedIps);
        if (ips is null) return BadRequest(new { message = "Use valid IP addresses or CIDR ranges (up to 20)." });
        if (await db.ApiKeys.CountAsync(key => key.Kind == ApiKeyKind.Application, token) >= MaximumApplicationKeys)
            return Conflict(new { message = "The limit of 100 application keys was reached." });

        var created = ApiKeyTokens.Generate(ApiKeyKind.Application);
        var key = new ApiKey
        {
            Kind = ApiKeyKind.Application, Identifier = created.Identifier, TokenHash = created.TokenHash, Name = request.Name.Trim(),
            Permissions = ApiKeyPermissions.Serialize(permissions), UserId = userId,
            AllowedIps = ips.Length == 0 ? null : JsonSerializer.Serialize(ips),
            ExpiresAt = request.ExpiresInDays is { } days ? DateTime.UtcNow.AddDays(days) : null,
        };
        db.ApiKeys.Add(key);
        await db.SaveChangesAsync(token);
        return Ok(new CreatedApiKeyDto(ApiKeyMapping.Map(key, User.FindFirstValue(ClaimTypes.Name)), created.Token));
    }

    [HttpDelete("{id:guid}")]
    [EnableRateLimiting("sensitive")]
    public async Task<IActionResult> Delete(Guid id, CancellationToken token) =>
        await db.ApiKeys.Where(key => key.Id == id && key.Kind == ApiKeyKind.Application).ExecuteDeleteAsync(token) == 0 ? NotFound() : NoContent();
}
