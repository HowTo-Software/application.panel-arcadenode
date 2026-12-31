using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using ServerPanel.API.Data;
using ServerPanel.API.Models;
using ServerPanel.API.Security;
using ServerPanel.API.Services.Sftp;

namespace ServerPanel.API.Controllers;

/// <summary>Where to point an SFTP program for one server.</summary>
[ApiController]
[Authorize]
[Route("api/servers/{serverId:guid}/sftp")]
public sealed class ServerSftpController(PanelDbContext db, ServerAccess access, SftpOptions options) : ControllerBase
{
    public sealed record SftpAddress(bool Enabled, string Host, int Port, string Username, bool TwoFactorBlocked);

    [HttpGet]
    public async Task<IActionResult> Get(Guid serverId, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        var server = await db.Servers.AsNoTracking().Where(row => row.Id == serverId)
            .Select(row => new { row.OwnerId, row.Identifier }).SingleOrDefaultAsync(token);
        if (server is null) return NotFound();
        if (!await access.AllowsAsync(User, serverId, server.OwnerId, ServerPermission.FileList, token)) return Forbid();
        var userId = ServerAccess.UserId(User);
        var user = await db.Users.AsNoTracking().Where(row => row.Id == userId)
            .Select(row => new { row.Username, TwoFactor = row.ProtectedTotpSecret != null }).SingleOrDefaultAsync(token);
        if (user is null) return Forbid();
        var host = string.IsNullOrWhiteSpace(options.PublicHost) ? Request.Host.Host : options.PublicHost.Trim();
        return Ok(new SftpAddress(options.Enabled, host, options.PublicPort ?? options.Port, $"{user.Username}.{server.Identifier}", user.TwoFactor));
    }
}
