using Microsoft.Win32.SafeHandles;
using ArcadeNode.Transfers;

namespace ArcadeNode.Node;

/// <summary>
/// File access for SFTP: a single entry's details, reading a slice, and writing at any offset into a staging file that
/// replaces the final name when the client closes it. Staging files use the upload-session prefix, so listings hide them
/// and the abandoned-upload sweep removes those nobody commits.
/// </summary>
public sealed partial class LinuxGameFiles
{
    public sealed record EntryDetails(bool IsDirectory, long Size, DateTimeOffset Modified, string Mode);

    /// <summary>An empty path is the volume itself. Links and special files are reported as missing.</summary>
    public EntryDetails? Stat(string relativePath)
    {
        SafeFileHandle handle;
        try { handle = Resolve(relativePath.Length == 0 ? "." : ValidatePath(relativePath)); }
        catch (IOException) { return null; }
        using (handle)
        {
            var info = Describe(handle, StatType | StatMode | StatSize | StatModificationTime);
            var type = info.Mode & FileTypeMask;
            if (type != DirectoryType && type != RegularFileType) return null;
            return new EntryDetails(type == DirectoryType, type == DirectoryType ? 0 : (long)Math.Min(info.Size, long.MaxValue),
                ModificationTime(info), Convert.ToString(info.Mode & PermissionBits, 8).PadLeft(3, '0'));
        }
    }

    /// <summary>Creates the staging file. With <paramref name="keep"/> it starts as a copy of the current file (resume and append).</summary>
    public async Task<bool> OpenStagedWriteAsync(string relativePath, string sessionId, bool keep, CancellationToken token)
    {
        RequireSession(sessionId, 0);
        await _edits.WaitAsync(token);
        try
        {
            using var directory = OpenParent(relativePath, out var name);
            var exists = EntryExists(directory, name);
            if (exists && Stat(relativePath) is not { IsDirectory: false }) return false;
            using var data = OpenStaged(directory, DataName(sessionId), create: true);
            RandomAccess.SetLength(data, 0);
            if (keep && exists)
            {
                await using var current = OpenRead(relativePath);
                if (current.Length > GameFileTransfer.MaximumSessionBytes) return false;
                var buffer = new byte[1024 * 1024];
                long offset = 0;
                int read;
                while ((read = await current.ReadAsync(buffer, token)) > 0)
                {
                    await RandomAccess.WriteAsync(data, buffer.AsMemory(0, read), offset, token);
                    offset += read;
                }
            }
            return true;
        }
        finally { _edits.Release(); }
    }

    public async Task WriteStagedAsync(string relativePath, string sessionId, long offset, Stream source, long length, CancellationToken token)
    {
        RequireSession(sessionId, 0);
        if (offset < 0 || length < 0 || offset > GameFileTransfer.MaximumSessionBytes - length)
            throw new ArgumentOutOfRangeException(nameof(offset));
        using var directory = OpenParent(relativePath, out _);
        using var data = OpenStaged(directory, DataName(sessionId), create: false);
        var buffer = new byte[64 * 1024];
        var remaining = length;
        while (remaining > 0)
        {
            var piece = buffer.AsMemory(0, (int)Math.Min(buffer.Length, remaining));
            await source.ReadExactlyAsync(piece, token);
            await RandomAccess.WriteAsync(data, piece, offset, token);
            offset += piece.Length;
            remaining -= piece.Length;
        }
    }

    /// <summary>Publishes the staged file under its final name, replacing a regular file. A directory is never replaced.</summary>
    public async Task<bool> CommitStagedAsync(string relativePath, string sessionId, CancellationToken token)
    {
        RequireSession(sessionId, 0);
        await _edits.WaitAsync(token);
        try
        {
            using var directory = OpenParent(relativePath, out var name);
            using (var data = OpenStaged(directory, DataName(sessionId), create: false)) RandomAccess.FlushToDisk(data);
            if (EntryExists(directory, name))
            {
                if (Stat(relativePath) is not { IsDirectory: false } current) return false;
                // The new content keeps the permissions of the file it replaces (start scripts stay executable).
                using var staged = OpenStaged(directory, DataName(sessionId), create: false);
                staged.SetUnixFileMode((UnixFileMode)Convert.ToInt32(current.Mode, 8));
            }
            token.ThrowIfCancellationRequested();
            try
            {
                var targetPath = relativePath.Length == 0 ? "." : ValidatePath(relativePath);
                var parentPath = Path.GetDirectoryName(targetPath);
                if (string.IsNullOrEmpty(parentPath)) parentPath = ".";
                var stagedName = Path.GetFileName(DataName(sessionId));
                var stagedPath = Path.Combine(parentPath, stagedName);
                File.Move(stagedPath, targetPath, overwrite: true);
            }
            catch (IOException)
            {
                throw OpenFailure();
            }
            return true;
        }
        finally { _edits.Release(); }
    }
}
