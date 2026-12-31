using System.Runtime.Versioning;
using System.Security.Cryptography;
using System.Text;
using ArcadeNode.Node;

namespace SecurityRegression;

/// <summary>The node's side of SFTP on a real Linux volume.</summary>
[SupportedOSPlatform("linux")]
internal static class SftpVolumeProbe
{
    public static async Task RunAsync(string root)
    {
        var volume = Directory.CreateDirectory(Path.Combine(root, "sftp-volume")).FullName;
        Directory.CreateDirectory(Path.Combine(volume, "Server"));
        var script = Path.Combine(volume, "Server", "start.sh");
        await File.WriteAllTextAsync(script, "old");
        const UnixFileMode executable = UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute | UnixFileMode.GroupRead;
        File.SetUnixFileMode(script, executable);
        using var files = new LinuxGameFiles(volume);
        var token = CancellationToken.None;

        static void Require(bool condition, string why) { if (!condition) throw new InvalidOperationException(why); }
        static string Id() => Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16));
        async Task Upload(string path, string content, long offset = 0, bool keep = false)
        {
            var id = Id();
            var bytes = Encoding.UTF8.GetBytes(content);
            Require(await files.OpenStagedWriteAsync(path, id, keep, token), "A staging file was refused");
            await files.WriteStagedAsync(path, id, offset, new MemoryStream(bytes), bytes.Length, token);
            Require(await files.CommitStagedAsync(path, id, token), "A staged file was not published");
        }

        Require(files.Stat("") is { IsDirectory: true } && files.Stat("Server/start.sh") is { IsDirectory: false, Size: 3 } &&
            files.Stat("Server/missing") is null, "Stat reported the wrong entry");

        await Upload("Server/start.sh", "new content");
        Require(await File.ReadAllTextAsync(script) == "new content" && File.GetUnixFileMode(script) == executable,
            "Overwriting lost content or permissions");
        await Upload("Server/start.sh", "!", offset: 11, keep: true);
        Require(await File.ReadAllTextAsync(script) == "new content!", "Resuming an upload did not keep the existing bytes");
        await Upload("Server/added.txt", "added");
        Require(await File.ReadAllTextAsync(Path.Combine(volume, "Server", "added.txt")) == "added", "A new file was not created");

        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes("added")));
        var note = Path.Combine(volume, "Server", "added.txt");
        File.SetUnixFileMode(note, executable);
        Require(await files.EditTextAsync("Server/added.txt", "edited", hash, token) && File.GetUnixFileMode(note) == executable,
            "A text edit changed the file's permissions");

        foreach (var path in new[] { "../outside", "Server/../../outside", "/etc/passwd" })
        {
            try
            {
                await files.OpenStagedWriteAsync(path, Id(), false, token);
                throw new InvalidOperationException("A staged upload left the volume.");
            }
            catch (Exception error) when (error is ArgumentException or IOException) { }
        }
        var folder = Id();
        Require(!await files.OpenStagedWriteAsync("Server", folder, false, token), "A directory was opened as a file");
    }
}
