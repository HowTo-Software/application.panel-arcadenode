using System.Net;
using System.Security.Claims;
using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using ServerPanel.API.Data;
using ServerPanel.API.Models;
using ServerPanel.API.Security;

namespace ServerPanel.API.Services.Sftp;

/// <summary>Who signed in. The security stamp ends the access when the password or role changes.</summary>
public sealed record SftpIdentity(Guid UserId, string Username, string SecurityStamp, Guid ServerId, string Address);

/// <summary>A server's files on its node, with the same permissions, suspension rules and operation lock as the web file manager.</summary>
public sealed class NodeSftpFiles(IServiceScopeFactory scopes, NodeFileClient nodes, SftpIdentity identity) : ISftpFiles
{
    private const int MaxEntries = 20_000;
    private static readonly TimeSpan SnapshotLife = TimeSpan.FromSeconds(5);
    private sealed record Snapshot(Guid NodeId, ServerPermission Permissions, DateTime Taken);
    private Snapshot? _snapshot;
    // What each open upload needs, so a permission removed during the transfer stops the file from being replaced.
    private readonly Dictionary<string, ServerPermission> _uploads = new(StringComparer.Ordinal);

    private async Task<Guid> AuthorizeAsync(ServerPermission required, bool fresh, CancellationToken token)
    {
        if (fresh || _snapshot is null || DateTime.UtcNow - _snapshot.Taken > SnapshotLife)
        {
            await using var scope = scopes.CreateAsyncScope();
            _snapshot = await LoadAsync(scope.ServiceProvider, token);
        }
        if (!ServerAccess.Allows(_snapshot.Permissions, required))
            throw new SftpException(SftpStatus.PermissionDenied, "You do not have this permission on the server.");
        return _snapshot.NodeId;
    }

    private async Task<Snapshot> LoadAsync(IServiceProvider services, CancellationToken token)
    {
        var db = services.GetRequiredService<PanelDbContext>();
        var user = await db.Users.AsNoTracking().SingleOrDefaultAsync(row => row.Id == identity.UserId, token);
        var server = await db.Servers.AsNoTracking().SingleOrDefaultAsync(row => row.Id == identity.ServerId, token);
        if (user is not { IsActive: true } || user.SecurityStamp.ToString() != identity.SecurityStamp || server is null)
            throw new SftpException(SftpStatus.PermissionDenied, "Your access ended. Sign in again.");
        if (server.IsSuspended || server.MigrationPending || server.Status is ServerStatus.Installing or ServerStatus.Suspended ||
            string.IsNullOrEmpty(server.ContainerId))
            throw new SftpException(SftpStatus.PermissionDenied, "The server's files are not available right now.");
        var actor = new ClaimsPrincipal(new ClaimsIdentity(
            [new Claim(ClaimTypes.NameIdentifier, user.Id.ToString()), new Claim(ClaimTypes.Role, user.Role.ToString())], "sftp"));
        var permissions = await services.GetRequiredService<ServerAccess>().ResolveAsync(actor, server.Id, server.OwnerId, token)
            ?? throw new SftpException(SftpStatus.PermissionDenied, "You no longer have access to this server.");
        if (!nodes.IsConfigured(server.NodeId)) throw new SftpException(SftpStatus.Failure, "The server's node is not available.");
        return new Snapshot(server.NodeId, permissions, DateTime.UtcNow);
    }

    /// <summary>A change: fresh permission check and the server's operation lock, then an activity entry.</summary>
    private async Task ChangeAsync(ServerPermission required, string? action, string path, Func<Guid, Task<HttpStatusCode>> operation,
        CancellationToken token)
    {
        await using var lockScope = scopes.CreateAsyncScope();
        await using var lease = await lockScope.ServiceProvider.GetRequiredService<ServerOperationGate>().AcquireAsync(identity.ServerId, token);
        var nodeId = await AuthorizeAsync(required, fresh: true, token);
        var status = await operation(nodeId);
        Ensure(status);
        if (action is not null) await LogAsync(action, path, token);
    }

    private async Task LogAsync(string action, string path, CancellationToken token)
    {
        // Not the lock's scope: its transaction is rolled back on release.
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<PanelDbContext>();
        var route = $"/sftp/servers/{identity.ServerId}/{action}/{path}";
        db.AuditLogs.Add(new AuditLog
        {
            UserId = identity.UserId, Username = identity.Username, Method = "SFTP", ServerId = identity.ServerId,
            Path = route.Length > 2048 ? route[..2048] : route, StatusCode = 200, IpAddress = identity.Address
        });
        await db.SaveChangesAsync(token);
    }

    private static void Ensure(HttpStatusCode status)
    {
        if ((int)status is >= 200 and < 300) return;
        throw status switch
        {
            HttpStatusCode.NotFound => new SftpException(SftpStatus.NoSuchFile, "No such file."),
            HttpStatusCode.Conflict => new SftpException(SftpStatus.Failure, "That name is already taken."),
            HttpStatusCode.RequestEntityTooLarge => new SftpException(SftpStatus.Failure, "Too large."),
            HttpStatusCode.MethodNotAllowed => new SftpException(SftpStatus.PermissionDenied, "The node does not accept changes."),
            _ => new SftpException(SftpStatus.Failure, $"The node refused the operation ({(int)status}).")
        };
    }

    public async Task<SftpEntry?> StatAsync(string path, CancellationToken token)
    {
        var nodeId = await AuthorizeAsync(ServerPermission.FileList, fresh: false, token);
        var (status, entry) = await nodes.StatAsync(nodeId, identity.ServerId, path, token);
        if (status == HttpStatusCode.NotFound) return null;
        Ensure(status);
        return entry is null ? null
            : new SftpEntry(path[(path.LastIndexOf('/') + 1)..], entry.IsDirectory, entry.Size, entry.Modified, entry.Mode);
    }

    private sealed record Page(List<PageEntry> Entries, bool Truncated, string? NextCursor);
    private sealed record PageEntry(string Name, bool IsDirectory, string? Mode, long? Size, DateTimeOffset? Modified);
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);

    public async Task<IReadOnlyList<SftpEntry>> ListAsync(string path, CancellationToken token)
    {
        var nodeId = await AuthorizeAsync(ServerPermission.FileList, fresh: false, token);
        var entries = new List<SftpEntry>();
        string? cursor = null;
        var restarts = 0;
        while (entries.Count < MaxEntries)
        {
            var (status, bytes) = await nodes.ListAsync(nodeId, identity.ServerId, path, cursor, null, token);
            // The folder changed between two pages (a running game writes all the time): start the listing again.
            if (status == HttpStatusCode.Conflict)
            {
                if (++restarts > 3) throw new SftpException(SftpStatus.Failure, "The folder is changing. Try again.");
                entries.Clear();
                cursor = null;
                continue;
            }
            Ensure(status);
            var page = JsonSerializer.Deserialize<Page>(bytes!, Json) ?? throw new SftpException(SftpStatus.Failure, "Invalid listing.");
            entries.AddRange(page.Entries.Select(entry => new SftpEntry(entry.Name, entry.IsDirectory, entry.Size ?? 0,
                entry.Modified ?? DateTimeOffset.UnixEpoch, entry.Mode)));
            cursor = page.Truncated ? page.NextCursor : null;
            if (cursor is null) break;
        }
        return entries;
    }

    public async Task<byte[]> ReadAsync(string path, long offset, int length, CancellationToken token)
    {
        var nodeId = await AuthorizeAsync(ServerPermission.FileRead, fresh: false, token);
        var (status, bytes) = await nodes.ReadRangeAsync(nodeId, identity.ServerId, path, offset, length, token);
        Ensure(status);
        return bytes ?? [];
    }

    public async Task<string> OpenWriteAsync(string path, bool exists, bool keep, CancellationToken token)
    {
        var upload = Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16));
        var required = exists ? ServerPermission.FileUpdate : ServerPermission.FileCreate;
        await ChangeAsync(required, null, path, node => nodes.OpenStagedAsync(node, identity.ServerId, upload, path, keep, token), token);
        _uploads[upload] = required;
        return upload;
    }

    public async Task WriteAsync(string path, string upload, long offset, ReadOnlyMemory<byte> data, CancellationToken token)
    {
        // The staging file is invisible, so chunks need no operation lock; the permission is still checked.
        var nodeId = await AuthorizeAsync(Required(upload), fresh: false, token);
        Ensure(await nodes.WriteStagedAsync(nodeId, identity.ServerId, upload, path, offset, data, token));
    }

    public Task CommitAsync(string path, string upload, CancellationToken token) =>
        ChangeAsync(Required(upload), "upload", path,
            node => nodes.CommitStagedAsync(node, identity.ServerId, upload, path, token), token);

    public async Task AbortAsync(string path, string upload, CancellationToken token)
    {
        // Cleaning up works even after the access ended: it only removes this session's own staging file.
        if (_snapshot is { } snapshot) await nodes.CancelUploadSessionAsync(snapshot.NodeId, identity.ServerId, upload, path, token);
    }

    private ServerPermission Required(string upload) => _uploads.TryGetValue(upload, out var required)
        ? required : throw new SftpException(SftpStatus.Failure, "Unknown upload.");

    public Task MakeDirectoryAsync(string path, CancellationToken token) =>
        ChangeAsync(ServerPermission.FileCreate, "mkdir", path,
            node => nodes.CreateDirectoryAsync(node, identity.ServerId, path, token), token);

    public Task RenameAsync(string source, string destination, CancellationToken token) =>
        ChangeAsync(ServerPermission.FileUpdate, "rename", source,
            node => nodes.MoveAsync(node, identity.ServerId, source, destination, token), token);

    /// <summary>Same permission and node route as the web file manager. An unchanged mode needs no permission.</summary>
    public async Task ChangeModeAsync(string path, int mode, CancellationToken token)
    {
        var entry = await StatAsync(path, token) ?? throw new SftpException(SftpStatus.NoSuchFile, "No such file.");
        var requested = Convert.ToString(mode & 0x1ff, 8).PadLeft(3, '0');
        if (entry.Mode == requested) return;
        var slash = path.LastIndexOf('/');
        await ChangeAsync(ServerPermission.FileUpdate, "chmod", path, node => nodes.ChangePermissionsAsync(node, identity.ServerId,
            slash < 0 ? "" : path[..slash], [path[(slash + 1)..]], requested, token), token);
    }

    public async Task RemoveAsync(string path, bool directory, CancellationToken token)
    {
        var entry = await StatAsync(path, token) ?? throw new SftpException(SftpStatus.NoSuchFile, "No such file.");
        if (entry.IsDirectory != directory) throw new SftpException(SftpStatus.Failure, directory ? "Not a directory." : "That is a directory.");
        // The node deletes folders with their content; SFTP only removes empty ones.
        if (directory && (await ListAsync(path, token)).Count > 0) throw new SftpException(SftpStatus.Failure, "The folder is not empty.");
        var slash = path.LastIndexOf('/');
        await ChangeAsync(ServerPermission.FileDelete, "delete", path, node => nodes.DeleteEntriesAsync(node, identity.ServerId,
            slash < 0 ? "" : path[..slash], [path[(slash + 1)..]], token), token);
    }
}
