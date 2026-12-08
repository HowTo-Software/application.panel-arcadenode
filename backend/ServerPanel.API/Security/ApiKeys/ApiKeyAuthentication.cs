using System.Security.Claims;
using System.Text.Encodings.Web;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Options;
using ServerPanel.API.Data;
using ServerPanel.API.Models;

namespace ServerPanel.API.Security.ApiKeys;

public static class ApiKeyDefaults
{
    public const string Scheme = "ApiKey";
    /// <summary>Chooses between a session token and an API key from the Authorization header.</summary>
    public const string Selector = "ArcadeNode";
    public const string AuthMethodClaim = "auth_method";
    public const string KeyIdClaim = "api_key_id";
    public const string KindClaim = "api_key_kind";
    public const string AccessClaim = "api_key_access";
    public const string PermissionsClaim = "api_key_permissions";
    public const string IdentifierClaim = "api_key_identifier";

    public static bool IsApiKey(ClaimsPrincipal user) => user.FindFirstValue(AuthMethodClaim) == "api_key";

    public static string? Bearer(HttpRequest request)
    {
        var header = request.Headers.Authorization.ToString();
        return header.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase) ? header[7..].Trim() : null;
    }

    /// <summary>
    /// The public identifier of the key presented in the request, read without touching the database, or <c>null</c>
    /// for requests that carry no well-formed key. Used to give each key its own request budget.
    /// </summary>
    public static string? RateLimitKey(HttpContext context) =>
        Bearer(context.Request) is { } token && ApiKeyTokens.TryParse(token) is { } parsed ? parsed.Identifier : null;

    /// <summary>Selects the API key scheme for tokens that start with an API key prefix; everything else is a session token.</summary>
    public static string SelectScheme(HttpContext context) =>
        Bearer(context.Request) is { } token && (token.StartsWith(ApiKeyTokens.PersonalPrefix, StringComparison.Ordinal) ||
            token.StartsWith(ApiKeyTokens.ApplicationPrefix, StringComparison.Ordinal))
            ? Scheme : JwtBearerDefaults.AuthenticationScheme;
}

/// <summary>
/// Authenticates <c>Authorization: Bearer anp_…</c> / <c>ana_…</c>. A key is rejected when it is unknown, revoked or
/// expired, when its secret does not match, when the request comes from an address outside its allow-list, or when
/// the user behind it is no longer active (and, for application keys, no longer a SuperAdmin).
/// </summary>
public sealed class ApiKeyAuthenticationHandler(IOptionsMonitor<AuthenticationSchemeOptions> options, ILoggerFactory logger, UrlEncoder encoder)
    : AuthenticationHandler<AuthenticationSchemeOptions>(options, logger, encoder)
{
    private static readonly TimeSpan LastUsedResolution = TimeSpan.FromMinutes(5);

    protected override async Task<AuthenticateResult> HandleAuthenticateAsync()
    {
        var parsed = ApiKeyTokens.TryParse(ApiKeyDefaults.Bearer(Request));
        if (parsed is null) return AuthenticateResult.Fail("Invalid API key.");

        var db = Context.RequestServices.GetRequiredService<PanelDbContext>();
        var key = await db.ApiKeys.AsNoTracking().Include(item => item.User)
            .SingleOrDefaultAsync(item => item.Identifier == parsed.Identifier, Context.RequestAborted);

        // Hash even when the key is unknown, so response time does not reveal which identifiers exist.
        var secretMatches = ApiKeyTokens.Matches(parsed.Secret, key?.TokenHash ?? new string('0', 64));
        var now = DateTime.UtcNow;
        if (key is null || !secretMatches || key.Kind != parsed.Kind || key.RevokedAt is not null ||
            (key.ExpiresAt is { } expires && expires <= now) || !key.User.IsActive)
            return AuthenticateResult.Fail("Invalid API key.");
        if (key.Kind == ApiKeyKind.Application && key.User.Role != UserRole.SuperAdmin)
            return AuthenticateResult.Fail("Invalid API key.");

        var address = Context.Connection.RemoteIpAddress;
        if (!ApiKeyIpList.Allows(key.AllowedIps, address)) return AuthenticateResult.Fail("Invalid API key.");

        if (key.LastUsedAt is null || now - key.LastUsedAt > LastUsedResolution)
        {
            await db.ApiKeys.Where(item => item.Id == key.Id).ExecuteUpdateAsync(update => update
                .SetProperty(item => item.LastUsedAt, now).SetProperty(item => item.LastUsedIp, address == null ? null : address.ToString()),
                Context.RequestAborted);
        }

        // A personal key acts as its user. An application key is a service account: it holds the Admin role (never
        // SuperAdmin), and the access filter limits it to the resources it was granted.
        var role = key.Kind == ApiKeyKind.Application ? UserRole.Admin : key.User.Role;
        var claims = new List<Claim>
        {
            new(ClaimTypes.NameIdentifier, key.User.Id.ToString()),
            new(ClaimTypes.Name, key.User.Username),
            new(ClaimTypes.Role, role.ToString()),
            new(ApiKeyDefaults.AuthMethodClaim, "api_key"),
            new(ApiKeyDefaults.KeyIdClaim, key.Id.ToString()),
            new(ApiKeyDefaults.IdentifierClaim, key.Identifier),
            new(ApiKeyDefaults.KindClaim, key.Kind.ToString().ToLowerInvariant()),
            new(ApiKeyDefaults.AccessClaim, ((int)key.Access).ToString()),
            new(ApiKeyDefaults.PermissionsClaim, ApiKeyPermissions.ToClaim(ApiKeyPermissions.Parse(key.Permissions))),
        };
        var principal = new ClaimsPrincipal(new ClaimsIdentity(claims, Scheme.Name, ClaimTypes.Name, ClaimTypes.Role));
        return AuthenticateResult.Success(new AuthenticationTicket(principal, Scheme.Name));
    }

    protected override Task HandleChallengeAsync(AuthenticationProperties properties)
    {
        Response.StatusCode = StatusCodes.Status401Unauthorized;
        return Task.CompletedTask;
    }
}

/// <summary>
/// Declares that an API key may call this controller or action, and which resource it counts as. A request made with
/// an API key to anything without this attribute is refused: keys have to be granted access, never denied it.
/// </summary>
[AttributeUsage(AttributeTargets.Class | AttributeTargets.Method, AllowMultiple = false)]
public sealed class ApiKeyAccessAttribute(string resource, bool personal = false) : Attribute
{
    public string Resource { get; } = resource;
    /// <summary>Whether personal keys (acting as their user) may use it. Application keys use it when they hold the resource.</summary>
    public bool Personal { get; } = personal;
    /// <summary>Set to override the HTTP method when deciding between read and write (a POST that only reads).</summary>
    public bool? Write { get; init; }
}

/// <summary>Enforces <see cref="ApiKeyAccessAttribute"/> on every controller action reached with an API key.</summary>
public sealed class ApiKeyAccessFilter : IAsyncAuthorizationFilter
{
    public Task OnAuthorizationAsync(AuthorizationFilterContext context)
    {
        var user = context.HttpContext.User;
        if (!ApiKeyDefaults.IsApiKey(user)) return Task.CompletedTask;

        var access = context.ActionDescriptor.EndpointMetadata.OfType<ApiKeyAccessAttribute>().LastOrDefault();
        var method = context.HttpContext.Request.Method;
        var write = access?.Write ?? !(HttpMethods.IsGet(method) || HttpMethods.IsHead(method) || HttpMethods.IsOptions(method));
        var kind = user.FindFirstValue(ApiKeyDefaults.KindClaim);

        string? refusal = access is null ? "api_key_not_allowed" : null;
        if (refusal is null && kind == "personal")
        {
            if (!access!.Personal) refusal = "api_key_not_allowed";
            else
            {
                var level = int.TryParse(user.FindFirstValue(ApiKeyDefaults.AccessClaim), out var raw) && Enum.IsDefined((ApiAccessLevel)raw)
                    ? (ApiAccessLevel)raw : ApiAccessLevel.None;
                if (level == ApiAccessLevel.None || (write && level != ApiAccessLevel.Write)) refusal = "api_key_read_only";
            }
        }
        else if (refusal is null)
        {
            var granted = ApiKeyPermissions.FromClaim(user.FindFirstValue(ApiKeyDefaults.PermissionsClaim), access!.Resource);
            if (granted < (write ? ApiAccessLevel.Write : ApiAccessLevel.Read)) refusal = "api_key_permission_missing";
        }

        if (refusal is not null)
            context.Result = new ObjectResult(new { code = refusal, message = "This API key is not allowed to do that." })
            { StatusCode = StatusCodes.Status403Forbidden };
        return Task.CompletedTask;
    }
}
