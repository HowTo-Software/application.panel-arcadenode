using System.Security.Cryptography;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using ServerPanel.API.Data;
using ServerPanel.API.Models;
using ServerPanel.API.Security;
using ServerPanel.API.Validation;

namespace ServerPanel.API.Services;

/// <summary>
/// Password links and two-factor authentication. Both are signed, expiring values bound to the account's security stamp,
/// so nothing is stored for them and any change of password, role or second factor cancels what was issued before.
/// </summary>
public sealed class AccountAccess(PanelDbContext db, IDataProtectionProvider protection)
{
    public static readonly TimeSpan AdminLinkLife = TimeSpan.FromHours(24);
    public static readonly TimeSpan EmailLinkLife = TimeSpan.FromHours(1);
    private static readonly TimeSpan SetupLife = TimeSpan.FromMinutes(10);

    private ITimeLimitedDataProtector Links => protection.CreateProtector("ArcadeNode.Account.PasswordLink.v1").ToTimeLimitedDataProtector();
    private ITimeLimitedDataProtector Setups => protection.CreateProtector("ArcadeNode.Account.TotpSetup.v1").ToTimeLimitedDataProtector();
    private IDataProtector Secrets => protection.CreateProtector(Totp.ProtectionPurpose);

    public (string Token, DateTime ExpiresAt) CreatePasswordLink(User user, TimeSpan life) =>
        (Links.Protect($"{user.Id:N}\n{user.SecurityStamp}\n{user.Email}", life), DateTime.UtcNow.Add(life));

    /// <summary>Sets the password named by a link. The new stamp makes the link work only once. Two-factor stays as it is.</summary>
    public async Task<Guid?> RedeemPasswordLinkAsync(string token, string password, CancellationToken cancellationToken)
    {
        if (!new PasswordComplexityAttribute().IsValid(password) || Read(Links, token) is not { Length: 3 } parts ||
            !Guid.TryParse(parts[0], out var id)) return null;
        var (stamp, email) = (parts[1], parts[2]);
        var hash = BCrypt.Net.BCrypt.HashPassword(password);
        var next = Guid.NewGuid().ToString("N");
        var changed = await db.Users.Where(user => user.Id == id && user.SecurityStamp == stamp && user.Email == email && user.IsActive)
            .ExecuteUpdateAsync(set => set.SetProperty(user => user.PasswordHash, hash).SetProperty(user => user.SecurityStamp, next)
                .SetProperty(user => user.FailedLoginAttempts, 0).SetProperty(user => user.LockoutEnd, (DateTime?)null), cancellationToken);
        if (changed != 1) return null;
        await EndSessionsAsync(id, cancellationToken);
        return id;
    }

    public async Task<bool> HasPasswordAsync(Guid id, string? password, CancellationToken cancellationToken)
    {
        if (password is null || !PasswordVerifier.IsVerifiablePassword(password)) return false;
        var hash = await db.Users.Where(user => user.Id == id).Select(user => user.PasswordHash).SingleOrDefaultAsync(cancellationToken);
        return hash is not null && PasswordVerifier.Verify(password, hash);
    }

    /// <summary>A new secret for the authenticator app. It only takes effect once a code from it is confirmed.</summary>
    public async Task<(string Secret, string Uri, string SetupToken)?> BeginTwoFactorAsync(Guid id, string password,
        CancellationToken cancellationToken)
    {
        if (!await HasPasswordAsync(id, password, cancellationToken)) return null;
        var user = await db.Users.AsNoTracking().SingleAsync(row => row.Id == id, cancellationToken);
        if (user.ProtectedTotpSecret is not null) return null;
        var secret = Totp.EncodeSecret(RandomNumberGenerator.GetBytes(20));
        var uri = $"otpauth://totp/ArcadeNode:{System.Uri.EscapeDataString(user.Username)}?secret={secret}&issuer=ArcadeNode";
        return (secret, uri, Setups.Protect($"{user.Id:N}\n{user.SecurityStamp}\n{secret}", SetupLife));
    }

    public async Task<bool> EnableTwoFactorAsync(Guid id, string setupToken, string code, CancellationToken cancellationToken)
    {
        if (Read(Setups, setupToken) is not { Length: 3 } parts || parts[0] != id.ToString("N") ||
            Totp.DecodeSecret(parts[2]) is not { } secret) return false;
        var stamp = parts[1];
        if (Totp.MatchStep(secret, code, DateTimeOffset.UtcNow, null) is not { } step) return false;
        var stored = Secrets.Protect(parts[2]);
        var next = Guid.NewGuid().ToString("N");
        var changed = await db.Users.Where(user => user.Id == id && user.SecurityStamp == stamp && user.ProtectedTotpSecret == null)
            .ExecuteUpdateAsync(set => set.SetProperty(user => user.ProtectedTotpSecret, stored)
                .SetProperty(user => user.LastTotpStep, step).SetProperty(user => user.SecurityStamp, next), cancellationToken);
        if (changed != 1) return false;
        await EndSessionsAsync(id, cancellationToken);
        return true;
    }

    public async Task<bool> DisableTwoFactorAsync(Guid id, string password, string code, CancellationToken cancellationToken)
    {
        if (!await HasPasswordAsync(id, password, cancellationToken)) return false;
        var user = await db.Users.AsNoTracking().SingleAsync(row => row.Id == id, cancellationToken);
        if (user.ProtectedTotpSecret is not { } stored) return false;
        byte[]? secret;
        try { secret = Totp.DecodeSecret(Secrets.Unprotect(stored)); }
        catch (CryptographicException) { return false; }
        if (secret is null || Totp.MatchStep(secret, code, DateTimeOffset.UtcNow, user.LastTotpStep) is null) return false;
        await RemoveTwoFactorAsync(id, cancellationToken);
        return true;
    }

    public async Task RemoveTwoFactorAsync(Guid id, CancellationToken cancellationToken)
    {
        var next = Guid.NewGuid().ToString("N");
        await db.Users.Where(user => user.Id == id).ExecuteUpdateAsync(set => set.SetProperty(user => user.ProtectedTotpSecret, (string?)null)
            .SetProperty(user => user.LastTotpStep, (long?)null).SetProperty(user => user.SecurityStamp, next), cancellationToken);
        await EndSessionsAsync(id, cancellationToken);
    }

    public Task EndSessionsAsync(Guid id, CancellationToken cancellationToken) =>
        db.AuthSessions.Where(session => session.UserId == id).ExecuteDeleteAsync(cancellationToken);

    private static string[]? Read(ITimeLimitedDataProtector protector, string token)
    {
        try { return protector.Unprotect(token).Split('\n'); }
        catch (Exception error) when (error is CryptographicException or FormatException) { return null; }
    }
}
