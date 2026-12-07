using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using MySqlConnector;
using ServerPanel.API.Data;
using ServerPanel.API.Models;
using ServerPanel.API.Security;
using ServerPanel.API.Security.ApiKeys;
using ServerPanel.API.Services;

namespace ServerPanel.API.Controllers;

/// <summary>
/// Databases for a server on the operator's database host. The owner and administrators can create, rotate the password
/// of, and delete them. A password is returned once, by the request that sets it, and is not stored.
/// </summary>
[ApiController]
[Authorize]
[ApiKeyAccess(ApiResources.Servers, personal: true)]
[Route("api/servers/{serverId:guid}/databases")]
public sealed class ServerDatabasesController(PanelDbContext db, DatabaseHostClient host, ILogger<ServerDatabasesController> logger) : ControllerBase
{
    private async Task<(Guid? Owner, IActionResult? Denied)> AuthorizeAsync(Guid serverId, CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        var owner = await db.Servers.AsNoTracking().Where(s => s.Id == serverId).Select(s => (Guid?)s.OwnerId).SingleOrDefaultAsync(token);
        if (owner is null) return (null, NotFound());
        if (!ServerAccess.CanManage(User, owner.Value)) return (null, Forbid());
        return (owner, null);
    }

    private IActionResult NotConfigured() => StatusCode(StatusCodes.Status503ServiceUnavailable,
        new { code = "database_host_missing", message = "No database host is configured on this panel." });

    [HttpGet]
    public async Task<IActionResult> List(Guid serverId, CancellationToken token)
    {
        var (_, denied) = await AuthorizeAsync(serverId, token);
        if (denied is not null) return denied;
        var items = await db.ServerDatabases.AsNoTracking().Where(row => row.ServerId == serverId).OrderBy(row => row.CreatedAt)
            .Select(row => new { row.Id, row.DatabaseName, row.Username, row.CreatedAt, row.PasswordChangedAt }).ToListAsync(token);
        return Ok(new { configured = host.IsConfigured, host = host.IsConfigured ? host.PublicHost : null, port = host.Port, maximum = host.MaxPerServer, items });
    }

    [HttpPost]
    [RequestSizeLimit(256)]
    public async Task<IActionResult> Create(Guid serverId, CancellationToken token)
    {
        var (_, denied) = await AuthorizeAsync(serverId, token);
        if (denied is not null) return denied;
        if (!host.IsConfigured) return NotConfigured();
        if (await db.ServerDatabases.CountAsync(row => row.ServerId == serverId, token) >= host.MaxPerServer)
            return Conflict(new { message = "This server reached its database limit." });

        var (name, user) = DatabaseHostClient.NewNames(serverId);
        var password = DatabaseHostClient.NewPassword();
        try { await host.CreateAsync(name, user, password, token); }
        catch (Exception error) when (error is MySqlException or TimeoutException or InvalidOperationException)
        {
            logger.LogWarning("Creating a server database failed ({ErrorType}).", error.GetType().Name);
            return StatusCode(StatusCodes.Status502BadGateway, new { message = "The database host refused the request." });
        }
        var row = new ServerDatabase { ServerId = serverId, DatabaseName = name, Username = user };
        db.ServerDatabases.Add(row);
        try { await db.SaveChangesAsync(token); }
        catch
        {
            await host.DropAsync(name, user, CancellationToken.None);
            throw;
        }
        return Ok(new { row.Id, row.DatabaseName, row.Username, password, host = host.PublicHost, port = host.Port });
    }

    [HttpPost("{databaseId:guid}/rotate-password")]
    [RequestSizeLimit(256)]
    public async Task<IActionResult> Rotate(Guid serverId, Guid databaseId, CancellationToken token)
    {
        var (_, denied) = await AuthorizeAsync(serverId, token);
        if (denied is not null) return denied;
        if (!host.IsConfigured) return NotConfigured();
        var row = await db.ServerDatabases.SingleOrDefaultAsync(item => item.Id == databaseId && item.ServerId == serverId, token);
        if (row is null) return NotFound();
        var password = DatabaseHostClient.NewPassword();
        try { await host.RotatePasswordAsync(row.Username, password, token); }
        catch (Exception error) when (error is MySqlException or TimeoutException or InvalidOperationException)
        {
            logger.LogWarning("Rotating a database password failed ({ErrorType}).", error.GetType().Name);
            return StatusCode(StatusCodes.Status502BadGateway, new { message = "The database host refused the request." });
        }
        row.PasswordChangedAt = DateTime.UtcNow;
        await db.SaveChangesAsync(token);
        return Ok(new { row.Id, row.DatabaseName, row.Username, password, host = host.PublicHost, port = host.Port });
    }

    [HttpDelete("{databaseId:guid}")]
    public async Task<IActionResult> Delete(Guid serverId, Guid databaseId, CancellationToken token)
    {
        var (_, denied) = await AuthorizeAsync(serverId, token);
        if (denied is not null) return denied;
        if (!host.IsConfigured) return NotConfigured();
        var row = await db.ServerDatabases.SingleOrDefaultAsync(item => item.Id == databaseId && item.ServerId == serverId, token);
        if (row is null) return NotFound();
        try { await host.DropAsync(row.DatabaseName, row.Username, token); }
        catch (Exception error) when (error is MySqlException or TimeoutException or InvalidOperationException)
        {
            logger.LogWarning("Deleting a server database failed ({ErrorType}).", error.GetType().Name);
            return StatusCode(StatusCodes.Status502BadGateway, new { message = "The database host refused the request." });
        }
        db.ServerDatabases.Remove(row);
        await db.SaveChangesAsync(token);
        return NoContent();
    }
}
