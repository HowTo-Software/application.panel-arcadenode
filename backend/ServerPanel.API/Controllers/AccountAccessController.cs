using System.ComponentModel.DataAnnotations;
using System.Security.Claims;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;
using ServerPanel.API.Data;
using ServerPanel.API.Services;
using ServerPanel.API.Validation;

namespace ServerPanel.API.Controllers;

/// <summary>Password links and the account's own two-factor authentication. API keys cannot use any of it.</summary>
[ApiController]
[Route("api/auth")]
public sealed class AccountAccessController(AccountAccess access, PasswordResetMailer mailer, PanelDbContext db) : ControllerBase
{
    public sealed record ForgotPassword([Required, EmailAddress, MaxLength(255)] string Email);
    public sealed record ResetPassword([Required, MaxLength(2048)] string Token, [Required, PasswordComplexity] string Password);
    public sealed record TwoFactorStart([Required, MaxLength(72)] string Password);
    public sealed record TwoFactorEnable([Required, MaxLength(2048)] string SetupToken, [Required, MaxLength(6)] string Code);
    public sealed record TwoFactorDisable([Required, MaxLength(72)] string Password, [Required, MaxLength(6)] string Code);

    private Guid UserId => Guid.Parse(User.FindFirst(ClaimTypes.NameIdentifier)!.Value);

    [HttpGet("options")]
    public IActionResult Options() => Ok(new { passwordResetByEmail = mailer.Enabled });

    [HttpPost("forgot-password")]
    [EnableRateLimiting("sensitive")]
    public IActionResult Forgot(ForgotPassword input)
    {
        mailer.Request(input.Email.Trim());
        return Accepted();
    }

    [HttpPost("reset-password")]
    [EnableRateLimiting("sensitive")]
    public async Task<IActionResult> Reset(ResetPassword input, CancellationToken token)
    {
        var user = await access.RedeemPasswordLinkAsync(input.Token, input.Password, token);
        if (user is null) return BadRequest(new { message = "This link is invalid, expired or already used." });
        HttpContext.Items["AuditUserId"] = user.Value;
        return NoContent();
    }

    [Authorize]
    [HttpGet("two-factor")]
    public async Task<IActionResult> TwoFactor(CancellationToken token) =>
        Ok(new { enabled = await db.Users.AnyAsync(user => user.Id == UserId && user.ProtectedTotpSecret != null, token) });

    [Authorize]
    [HttpPost("two-factor/setup")]
    [EnableRateLimiting("sensitive")]
    public async Task<IActionResult> Setup(TwoFactorStart input, CancellationToken token) =>
        await access.BeginTwoFactorAsync(UserId, input.Password, token) is { } setup
            ? Ok(new { setup.Secret, setup.Uri, setup.SetupToken })
            : BadRequest(new { message = "Check your current password." });

    [Authorize]
    [HttpPost("two-factor/enable")]
    [EnableRateLimiting("sensitive")]
    public async Task<IActionResult> Enable(TwoFactorEnable input, CancellationToken token) =>
        await access.EnableTwoFactorAsync(UserId, input.SetupToken, input.Code, token)
            ? NoContent() : BadRequest(new { message = "That code is not valid. Try the next one." });

    [Authorize]
    [HttpPost("two-factor/disable")]
    [EnableRateLimiting("sensitive")]
    public async Task<IActionResult> Disable(TwoFactorDisable input, CancellationToken token) =>
        await access.DisableTwoFactorAsync(UserId, input.Password, input.Code, token)
            ? NoContent() : BadRequest(new { message = "Check your current password and the code." });
}
