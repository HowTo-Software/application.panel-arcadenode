using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging;
using Renci.SshNet;
using Renci.SshNet.Common;
using ServerPanel.API.Data;
using ServerPanel.API.Models;
using ServerPanel.API.Services;
using ServerPanel.API.Services.Sftp;

namespace SecurityRegression;

/// <summary>An in-memory game volume behind the node's file routes, as far as SFTP uses them.</summary>
public sealed class FakeVolume
{
    public readonly ConcurrentDictionary<string, byte[]> Files = new(StringComparer.Ordinal);
    public readonly ConcurrentDictionary<string, bool> Directories = new(StringComparer.Ordinal);
    public readonly ConcurrentDictionary<string, byte[]> Staged = new(StringComparer.Ordinal);
    public readonly ConcurrentDictionary<string, string> Modes = new(StringComparer.Ordinal);
    /// <summary>How many of the next listings answer that the folder changed.</summary>
    public int ChangingListings;

    public (int Status, object? Response) Handle(string path, string method, byte[] body, string queryString)
    {
        var query = QueryHelpers.ParseQuery(queryString);
        string Q(string name) => query.TryGetValue(name, out var value) ? value.ToString() : "";
        var route = path[(path.IndexOf("/files", StringComparison.Ordinal) + 6)..];
        var name = Q("path");
        var modified = DateTimeOffset.UnixEpoch.AddDays(20000);

        if (route == "/stat")
        {
            if (name.Length == 0 || Directories.ContainsKey(name)) return (200, new { isDirectory = true, size = 0L, modified, mode = "750" });
            return Files.TryGetValue(name, out var file)
                ? (200, new { isDirectory = false, size = (long)file.Length, modified, mode = Modes.GetValueOrDefault(name, "640") }) : (404, null);
        }
        if (route is "" or "/page")
        {
            if (ChangingListings > 0)
            {
                ChangingListings--;
                return (409, null);
            }
            var prefix = name.Length == 0 ? "" : name + "/";
            var entries = Directories.Keys.Select(key => (key, directory: true)).Concat(Files.Keys.Select(key => (key, directory: false)))
                .Where(entry => entry.key.StartsWith(prefix, StringComparison.Ordinal) && !entry.key[prefix.Length..].Contains('/'))
                .Select(entry => new
                {
                    name = entry.key[prefix.Length..], isDirectory = entry.directory, isLink = false,
                    size = entry.directory ? (long?)null : Files[entry.key].Length, modified
                }).ToArray();
            return (200, new { entries, truncated = false });
        }
        if (route == "/range")
        {
            if (!Files.TryGetValue(name, out var file)) return (404, null);
            var offset = (int)Math.Min(long.Parse(Q("offset")), file.Length);
            return (200, file.AsSpan(offset, Math.Min(int.Parse(Q("length")), file.Length - offset)).ToArray());
        }
        if (route.StartsWith("/staged/", StringComparison.Ordinal))
        {
            var id = route.Split('/')[2];
            if (route.EndsWith("/commit", StringComparison.Ordinal))
            {
                if (!Staged.TryRemove(id, out var done)) return (404, null);
                Files[name] = done;
                return (204, null);
            }
            if (method == "POST")
            {
                Staged[id] = Q("keep") == "true" && Files.TryGetValue(name, out var current) ? current.ToArray() : [];
                return (204, null);
            }
            var data = Staged[id];
            var at = int.Parse(Q("offset"));
            if (data.Length < at + body.Length) Array.Resize(ref data, at + body.Length);
            body.CopyTo(data, at);
            Staged[id] = data;
            return (204, null);
        }
        if (route.StartsWith("/upload-sessions/", StringComparison.Ordinal))
        {
            Staged.TryRemove(route.Split('/')[2], out _);
            return (204, null);
        }
        using var json = JsonDocument.Parse(body.Length == 0 ? "{}"u8.ToArray() : body);
        string J(string property) => json.RootElement.GetProperty(property).GetString() ?? "";
        if (route == "/directories") return Directories.TryAdd(J("path"), true) ? (201, null) : (409, null);
        if (route == "/chmod")
        {
            var folder = J("directory");
            foreach (var entry in json.RootElement.GetProperty("entries").EnumerateArray())
                Modes[folder.Length == 0 ? entry.GetString()! : folder + "/" + entry.GetString()] = J("mode");
            return (204, null);
        }
        if (route == "/move")
        {
            if (Files.ContainsKey(J("destination")) || !Files.TryRemove(J("source"), out var moved)) return (409, null);
            Files[J("destination")] = moved;
            return (204, null);
        }
        if (route == "/delete")
        {
            var directory = J("directory");
            foreach (var entry in json.RootElement.GetProperty("entries").EnumerateArray())
            {
                var full = directory.Length == 0 ? entry.GetString()! : directory + "/" + entry.GetString();
                Files.TryRemove(full, out _);
                Directories.TryRemove(full, out _);
            }
            return (204, null);
        }
        return (404, null);
    }
}

internal static class SftpProbe
{
    public static async Task RunAsync(SecurityFixture fixture, string password, Func<string, Func<Task>, Task> check)
    {
        var volume = new FakeVolume();
        volume.Directories["Server"] = true;
        volume.Files["Server/test.ini"] = Encoding.UTF8.GetBytes("PVP=true\n");
        fixture.FirstNode.Volume = volume;
        // Its own configuration: registering the node in the application's would change what other probes see.
        var enrollment = fixture.Enrollment(fixture.FirstNode);
        var prefix = $"FileNodes:{fixture.NodeId:D}";
        var config = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
        {
            [$"{prefix}:Endpoint"] = enrollment.Endpoint,
            [$"{prefix}:ClientCertificatePath"] = enrollment.ClientCertificatePath,
            [$"{prefix}:ClientKeyPath"] = enrollment.ClientKeyPath,
            [$"{prefix}:ServerCertificateSha256"] = fixture.ServerCertificate.GetCertHashString(HashAlgorithmName.SHA256)
        }).Build();
        using var nodeFiles = new NodeFileClient(config);

        var hostKey = Path.Combine(fixture.Root, "sftp_host.pem");
        var server = new SftpServer(new SftpOptions { Enabled = true, Port = 0, HostKeyPath = hostKey },
            fixture.Services.GetRequiredService<IServiceScopeFactory>(), nodeFiles,
            fixture.Services.GetRequiredService<ILogger<SftpServer>>());
        await server.StartAsync(CancellationToken.None);
        for (var wait = 0; server.BoundPort == 0 && wait < 200; wait++) await Task.Delay(50);
        if (server.BoundPort == 0) throw new InvalidOperationException("The SFTP server did not start.");

        SftpClient Connect(string user, string secret)
        {
            var client = new SftpClient("127.0.0.1", server.BoundPort, user, secret);
            client.ConnectionInfo.Timeout = TimeSpan.FromSeconds(20);
            client.Connect();
            return client;
        }
        void Refused(string user, string secret, string why)
        {
            try { using var client = Connect(user, secret); }
            catch (Exception error) when (error is SshException) { return; }
            throw new InvalidOperationException(why);
        }
        static void Denied(Action action, string why)
        {
            try { action(); }
            catch (Exception error) when (error is SshException) { return; }
            throw new InvalidOperationException(why);
        }
        static void Require(bool condition, string why) { if (!condition) throw new InvalidOperationException(why); }
        async Task Database(Func<PanelDbContext, Task> change)
        {
            using var scope = fixture.Services.CreateScope();
            await change(scope.ServiceProvider.GetRequiredService<PanelDbContext>());
        }

        try
        {
            await check("SFTP signs in only with the right password and access to the named server", () =>
            {
                Refused("owner.audit001", "wrong-password", "A wrong password signed in");
                Refused("other.audit001", password, "A user without access signed in");
                Refused("owner.nothing0", password, "An unknown server was accepted");
                Refused("owner", password, "A login without a server was accepted");
                using var client = Connect("owner.audit001", password);
                Require(client.ListDirectory("/").Any(entry => entry.Name == "Server" && entry.IsDirectory), "The root listing is missing its folder");
                return Task.CompletedTask;
            });
            await check("SFTP uploads, downloads, renames and deletes inside the server folder", async () =>
            {
                using var client = Connect("owner.audit001", password);
                var large = RandomNumberGenerator.GetBytes(5 * 1024 * 1024 + 123);
                client.UploadFile(new MemoryStream(large), "/Server/map.bin");
                Require(volume.Files["Server/map.bin"].AsSpan().SequenceEqual(large), "The upload arrived damaged");
                var back = new MemoryStream();
                client.DownloadFile("/Server/map.bin", back);
                Require(back.ToArray().AsSpan().SequenceEqual(large), "The download arrived damaged");
                client.UploadFile(new MemoryStream("PVP=false\n"u8.ToArray()), "/Server/test.ini", canOverride: true);
                Require(Encoding.UTF8.GetString(volume.Files["Server/test.ini"]) == "PVP=false\n", "Overwriting kept old content");
                client.RenameFile("/Server/map.bin", "/Server/old.bin");
                client.CreateDirectory("/backup");
                client.UploadFile(new MemoryStream([1, 2, 3]), "/backup/a.txt");
                Denied(() => client.DeleteDirectory("/backup"), "A folder with files was removed");
                client.DeleteFile("/backup/a.txt");
                client.DeleteDirectory("/backup");
                client.UploadFile(new MemoryStream([9]), "/../../escape.txt");
                Require(volume.Files.ContainsKey("escape.txt") && !volume.Files.Keys.Any(key => key.Contains("..")), "A path left the server folder");
                Require(!volume.Files.ContainsKey("Server/map.bin") && volume.Staged.IsEmpty, "Rename or cleanup failed");
                await Database(async db => Require(await db.AuditLogs.AnyAsync(log => log.Method == "SFTP" && log.ServerId == fixture.ServerId),
                    "SFTP changes are missing from the activity log"));
            });
            await check("SFTP applies permission changes and survives a folder that changes while it is listed", () =>
            {
                using var client = Connect("owner.audit001", password);
                client.ChangePermissions("/Server/test.ini", 755);
                Require(volume.Modes.GetValueOrDefault("Server/test.ini") == "755", "A permission change was reported but not applied");
                volume.ChangingListings = 2;
                Require(client.ListDirectory("/Server").Any(entry => entry.Name == "test.ini"), "A changing folder was not listed again");
                volume.ChangingListings = 100;
                Denied(() => client.ListDirectory("/Server").ToList(), "An endlessly changing folder was reported as complete");
                volume.ChangingListings = 0;
                return Task.CompletedTask;
            });
            await check("SFTP answers every new connection", () =>
            {
                for (var connection = 0; connection < 60; connection++)
                {
                    using var client = Connect("owner.audit001", password);
                    Require(client.Exists("/Server"), "A new connection did not answer");
                    client.Disconnect();
                }
                return Task.CompletedTask;
            });
            await check("SFTP follows member permissions and ends access during a session", async () =>
            {
                var member = new ServerMember
                {
                    ServerId = fixture.ServerId, UserId = fixture.OtherId,
                    Permissions = ServerPermission.FileList | ServerPermission.FileRead
                };
                await Database(async db => { db.ServerMembers.Add(member); await db.SaveChangesAsync(); });
                try
                {
                    using var client = Connect("other.audit001", password);
                    client.DownloadFile("/Server/test.ini", new MemoryStream());
                    Denied(() => client.UploadFile(new MemoryStream([1]), "/Server/new.ini"), "A read-only member uploaded");
                    Denied(() => client.DeleteFile("/Server/test.ini"), "A read-only member deleted");
                    await Database(async db => await db.ServerMembers.Where(row => row.ServerId == fixture.ServerId && row.UserId == fixture.OtherId).ExecuteDeleteAsync());
                    await Task.Delay(TimeSpan.FromSeconds(6));
                    Denied(() => client.ListDirectory("/").ToList(), "A removed member kept listing files");
                }
                finally { await Database(async db => await db.ServerMembers.Where(row => row.ServerId == fixture.ServerId && row.UserId == fixture.OtherId).ExecuteDeleteAsync()); }

                using var owner = Connect("owner.audit001", password);
                await Database(async db => await db.Servers.Where(row => row.Id == fixture.ServerId).ExecuteUpdateAsync(set => set.SetProperty(row => row.IsSuspended, true)));
                try { Denied(() => owner.UploadFile(new MemoryStream([1]), "/Server/suspended.ini"), "A suspended server accepted a file"); }
                finally { await Database(async db => await db.Servers.Where(row => row.Id == fixture.ServerId).ExecuteUpdateAsync(set => set.SetProperty(row => row.IsSuspended, false))); }
                Require(!volume.Files.ContainsKey("Server/new.ini") && !volume.Files.ContainsKey("Server/suspended.ini"), "A refused upload changed files");
            });
            await check("SFTP refuses accounts that use two-factor authentication", async () =>
            {
                await Database(async db => await db.Users.Where(row => row.Id == fixture.OwnerId).ExecuteUpdateAsync(set => set.SetProperty(row => row.ProtectedTotpSecret, "protected")));
                try { Refused("owner.audit001", password, "Two-factor authentication was bypassed"); }
                finally { await Database(async db => await db.Users.Where(row => row.Id == fixture.OwnerId).ExecuteUpdateAsync(set => set.SetProperty(row => row.ProtectedTotpSecret, (string?)null))); }
            });
        }
        finally
        {
            await server.StopAsync(CancellationToken.None);
            fixture.FirstNode.Volume = null;
        }
    }
}
