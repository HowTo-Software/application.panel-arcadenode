using System.ComponentModel.DataAnnotations;
using System.Data;
using System.Security.Claims;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using ServerPanel.API.Data;
using ServerPanel.API.Models;
using ServerPanel.API.Services;

namespace ServerPanel.API.Controllers;

/// <summary>
/// Accounts managed by a SuperAdmin. Nobody chooses another person's password: the administrator hands over a one-time
/// link and the person sets it.
/// </summary>
[ApiController]
[Route("api/admin/users")]
[Authorize(Roles = "SuperAdmin")]
public sealed class AdminUsersController(PanelDbContext db, AccountAccess access) : ControllerBase
{
    public sealed record NewUser(
        [Required, RegularExpression("^[A-Za-z0-9._-]{3,100}$")] string Username,
        [Required, EmailAddress, MaxLength(255)] string Email,
        [MaxLength(50)] string? FirstName, [MaxLength(50)] string? LastName, UserRole Role);
    public sealed record UserChange(
        [Required, EmailAddress, MaxLength(255)] string Email,
        [MaxLength(50)] string? FirstName, [MaxLength(50)] string? LastName, UserRole Role, bool IsActive);
    public sealed record PasswordLink(Guid UserId, string Token, DateTime ExpiresAt);

    private bool IsSelf(Guid id) => User.FindFirst(ClaimTypes.NameIdentifier)?.Value == id.ToString();

    [HttpPost]
    public async Task<IActionResult> Create(NewUser input, CancellationToken token)
    {
        if (!Enum.IsDefined(input.Role)) return BadRequest(new { message = "Unknown role." });
        if (await db.Users.AnyAsync(user => user.Username == input.Username || user.Email == input.Email, token))
            return Conflict(new { message = "That username or email is already in use." });
        var user = new User
        {
            Username = input.Username, Email = input.Email, FirstName = input.FirstName ?? "", LastName = input.LastName ?? "",
            Role = input.Role,
            // Unusable until the person opens the link.
            PasswordHash = BCrypt.Net.BCrypt.HashPassword(Convert.ToHexString(RandomNumberGenerator.GetBytes(32)))
        };
        db.Users.Add(user);
        await db.SaveChangesAsync(token);
        return Ok(Link(user));
    }

    [HttpPut("{id:guid}")]
    public async Task<IActionResult> Update(Guid id, UserChange input, CancellationToken token)
    {
        if (!Enum.IsDefined(input.Role)) return BadRequest(new { message = "Unknown role." });
        // One's own account is changed on the account page, which asks for the current password.
        if (IsSelf(id)) return BadRequest(new { message = "Change your own account on the account page." });
        // Serializable: two administrators demoting each other at once must not leave the panel without any.
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, token);
        var user = await db.Users.SingleOrDefaultAsync(row => row.Id == id, token);
        if (user is null) return NotFound();
        var changesAccess = user.Role != input.Role || user.IsActive != input.IsActive;
        if (user.Role == UserRole.SuperAdmin && changesAccess &&
            !await db.Users.AnyAsync(row => row.Id != id && row.Role == UserRole.SuperAdmin && row.IsActive, token))
            return BadRequest(new { message = "The panel needs at least one active SuperAdmin." });
        if (await db.Users.AnyAsync(row => row.Id != id && row.Email == input.Email, token))
            return Conflict(new { message = "That email is already in use." });

        // Changing what the account may do signs it out everywhere.
        var endSessions = changesAccess || user.Email != input.Email;
        user.Email = input.Email;
        user.FirstName = input.FirstName ?? "";
        user.LastName = input.LastName ?? "";
        user.Role = input.Role;
        user.IsActive = input.IsActive;
        if (endSessions) user.SecurityStamp = Guid.NewGuid().ToString("N");
        await db.SaveChangesAsync(token);
        if (endSessions) await access.EndSessionsAsync(id, token);
        await transaction.CommitAsync(token);
        return NoContent();
    }

    [HttpPost("{id:guid}/password-link")]
    public async Task<IActionResult> CreatePasswordLink(Guid id, CancellationToken token)
    {
        if (IsSelf(id)) return BadRequest(new { message = "Change your own password on the account page." });
        var user = await db.Users.AsNoTracking().SingleOrDefaultAsync(row => row.Id == id, token);
        if (user is null) return NotFound();
        if (!user.IsActive) return BadRequest(new { message = "Activate the account first." });
        return Ok(Link(user));
    }

    [HttpDelete("{id:guid}/two-factor")]
    public async Task<IActionResult> RemoveTwoFactor(Guid id, CancellationToken token)
    {
        if (IsSelf(id)) return BadRequest(new { message = "Turn off your own two-factor authentication on your account page." });
        if (!await db.Users.AnyAsync(user => user.Id == id, token)) return NotFound();
        await access.RemoveTwoFactorAsync(id, token);
        return NoContent();
    }

    private PasswordLink Link(User user)
    {
        var link = access.CreatePasswordLink(user, AccountAccess.AdminLinkLife);
        return new PasswordLink(user.Id, link.Token, link.ExpiresAt);
    }
}
