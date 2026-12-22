using System.Buffers;
using System.Collections.Concurrent;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;
using ArcadeNode.Transfers;
using Microsoft.Win32.SafeHandles;

namespace ArcadeNode.Node;

/// <summary>
/// Resumable, chunked uploads. A session keeps a sparse staging file and a small metadata file next to the
/// final name. Both use the reserved <c>.arcadenode-upload-</c> prefix, which listings hide and game paths reject.
/// The final name only ever points at a complete, verified file (atomic no-replace rename).
/// </summary>
public sealed partial class LinuxGameFiles
{
    private const ulong OpenReadWrite = 2;
    private const ulong OpenCreate = 0x40;
    private readonly ConcurrentDictionary<string, SemaphoreSlim> _sessionLocks = new();

    public sealed record UploadSessionState(IReadOnlyList<int> Completed, int ChunkBytes);

    public enum ChunkOutcome { Stored, ChecksumMismatch }

    /// <summary>The staged data does not cover every chunk yet.</summary>
    public sealed class UploadIncompleteException : IOException;

    private sealed record SessionMeta(string Name, long Size, string Chunks);

    private static string DataName(string sessionId) => GameArchiveExtraction.UploadSessionPrefix + sessionId;
    private static string MetaName(string sessionId) => DataName(sessionId) + ".meta";

    private static void RequireSession(string sessionId, long size)
    {
        if (sessionId.Length != 32 || sessionId.AsSpan().IndexOfAnyExcept("0123456789abcdef") >= 0)
            throw new ArgumentException("Invalid upload session.", nameof(sessionId));
        if (size is < 0 or > GameFileTransfer.MaximumSessionBytes)
            throw new ArgumentOutOfRangeException(nameof(size));
    }

    private SemaphoreSlim SessionLock(string sessionId) => _sessionLocks.GetOrAdd(sessionId, _ => new SemaphoreSlim(1, 1));

    private static SafeFileHandle OpenStaged(SafeFileHandle directory, string name, bool create)
    {
        var options = new OpenOptions
        {
            Flags = CloseOnExec | OpenReadWrite | (create ? OpenCreate : 0UL),
            Mode = create ? 0x1a0UL : 0UL, // 0640; openat2 rejects a mode (EINVAL) when nothing is created
            Resolve = Beneath | NoSymlinks | NoMagicLinks | NoMountCrossings
        };
        var descriptor = OpenRelative(OpenAt2, directory, name, in options, 24);
        if (descriptor < 0) throw OpenFailure();
        var handle = new SafeFileHandle((nint)descriptor, ownsHandle: true);
        try
        {
            var info = Describe(handle, StatType | StatLinks);
            if ((info.Mode & FileTypeMask) != RegularFileType || info.Links != 1)
                throw new IOException("The upload staging entry is not a regular file.");
            return handle;
        }
        catch { handle.Dispose(); throw; }
    }

    private static SessionMeta? ReadMeta(SafeFileHandle handle)
    {
        var length = RandomAccess.GetLength(handle);
        if (length is 0 or > 4096) return null;
        var buffer = new byte[(int)length];
        if (RandomAccess.Read(handle, buffer, 0) != buffer.Length) return null;
        try { return JsonSerializer.Deserialize<SessionMeta>(buffer); }
        catch (JsonException) { return null; }
    }

    private static void WriteMeta(SafeFileHandle handle, SessionMeta meta)
    {
        var bytes = JsonSerializer.SerializeToUtf8Bytes(meta);
        RandomAccess.SetLength(handle, 0);
        RandomAccess.Write(handle, bytes, 0);
        RandomAccess.FlushToDisk(handle);
    }

    private static bool[] Decode(SessionMeta meta, int count)
    {
        var flags = new bool[count];
        try
        {
            var packed = Convert.FromBase64String(meta.Chunks);
            for (var index = 0; index < count && index / 8 < packed.Length; index++)
                flags[index] = (packed[index / 8] & (1 << (index % 8))) != 0;
        }
        catch (FormatException) { Array.Clear(flags); }
        return flags;
    }

    private static string Encode(bool[] flags)
    {
        var packed = new byte[(flags.Length + 7) / 8];
        for (var index = 0; index < flags.Length; index++)
            if (flags[index]) packed[index / 8] |= (byte)(1 << (index % 8));
        return Convert.ToBase64String(packed);
    }

    /// <summary>Creates or resumes a session. Returns <c>null</c> when the final name already exists.</summary>
    public async Task<UploadSessionState?> OpenUploadSessionAsync(string relativePath, string sessionId, long size, CancellationToken token)
    {
        RequireSession(sessionId, size);
        await _edits.WaitAsync(token);
        try
        {
            using var directory = OpenParent(relativePath, out var name);
            if (EntryExists(directory, name)) return null;
            var gate = SessionLock(sessionId);
            await gate.WaitAsync(token);
            try
            {
                using var meta = OpenStaged(directory, MetaName(sessionId), create: true);
                using var data = OpenStaged(directory, DataName(sessionId), create: true);
                var count = GameFileTransfer.ChunkCount(size);
                var current = ReadMeta(meta);
                if (current is null || current.Name != name || current.Size != size ||
                    RandomAccess.GetLength(data) != size)
                {
                    // A different or damaged session: start clean. The data file is sparse, so this costs no space.
                    RandomAccess.SetLength(data, 0);
                    RandomAccess.SetLength(data, size);
                    current = new SessionMeta(name, size, Encode(new bool[count]));
                    WriteMeta(meta, current);
                }
                var flags = Decode(current, count);
                return new UploadSessionState(
                    Enumerable.Range(0, count).Where(index => flags[index]).ToArray(), GameFileTransfer.SessionChunkBytes);
            }
            finally { gate.Release(); }
        }
        finally { _edits.Release(); }
    }

    /// <summary>Stores one chunk after verifying its SHA-256. Chunks can arrive in any order and in parallel.</summary>
    public async Task<ChunkOutcome> WriteUploadChunkAsync(string relativePath, string sessionId, long size, int index,
        string expectedSha256, Stream source, long length, CancellationToken token)
    {
        RequireSession(sessionId, size);
        var count = GameFileTransfer.ChunkCount(size);
        if (index < 0 || index >= count || length != GameFileTransfer.ChunkLength(size, index) ||
            expectedSha256.Length != 64 || !expectedSha256.All(char.IsAsciiHexDigit))
            throw new ArgumentException("Invalid chunk.");

        using var directory = OpenParent(relativePath, out var name);
        using var data = OpenStaged(directory, DataName(sessionId), create: false);
        using var meta = OpenStaged(directory, MetaName(sessionId), create: false);
        var recorded = ReadMeta(meta);
        if (recorded is null || recorded.Name != name || recorded.Size != size || RandomAccess.GetLength(data) != size)
            throw new FileNotFoundException("The upload session no longer matches.");

        using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        var buffer = ArrayPool<byte>.Shared.Rent(64 * 1024);
        try
        {
            var offset = (long)index * GameFileTransfer.SessionChunkBytes;
            var remaining = length;
            while (remaining > 0)
            {
                var piece = buffer.AsMemory(0, (int)Math.Min(buffer.Length, remaining));
                await source.ReadExactlyAsync(piece, token);
                hash.AppendData(piece.Span);
                await RandomAccess.WriteAsync(data, piece, offset, token);
                offset += piece.Length;
                remaining -= piece.Length;
            }
        }
        finally { ArrayPool<byte>.Shared.Return(buffer, clearArray: true); }

        if (!CryptographicOperations.FixedTimeEquals(hash.GetHashAndReset(), Convert.FromHexString(expectedSha256)))
            return ChunkOutcome.ChecksumMismatch;
        RandomAccess.FlushToDisk(data);

        var gate = SessionLock(sessionId);
        await gate.WaitAsync(token);
        try
        {
            var latest = ReadMeta(meta);
            if (latest is null || latest.Name != name || latest.Size != size)
                throw new FileNotFoundException("The upload session no longer matches.");
            var flags = Decode(latest, count);
            flags[index] = true;
            WriteMeta(meta, latest with { Chunks = Encode(flags) });
        }
        finally { gate.Release(); }
        return ChunkOutcome.Stored;
    }

    /// <summary>
    /// Verifies that every chunk arrived, hashes the whole file and publishes it under its final name.
    /// Returns <c>null</c> when the name was taken in the meantime (the staged data is kept).
    /// </summary>
    public async Task<string?> CompleteUploadSessionAsync(string relativePath, string sessionId, long size, CancellationToken token)
    {
        RequireSession(sessionId, size);
        var count = GameFileTransfer.ChunkCount(size);
        using var directory = OpenParent(relativePath, out var name);
        var gate = SessionLock(sessionId);
        await gate.WaitAsync(token);
        try
        {
            using var data = OpenStaged(directory, DataName(sessionId), create: false);
            string sha256;
            using (var meta = OpenStaged(directory, MetaName(sessionId), create: false))
            {
                var recorded = ReadMeta(meta);
                if (recorded is null || recorded.Name != name || recorded.Size != size || RandomAccess.GetLength(data) != size)
                    throw new FileNotFoundException("The upload session no longer matches.");
                if (Decode(recorded, count).Any(done => !done)) throw new UploadIncompleteException();
            }

            // Hash outside the volume edit lock: a 10 GiB read must not block unrelated file operations.
            using (var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA256))
            {
                var buffer = ArrayPool<byte>.Shared.Rent(1024 * 1024);
                try
                {
                    long offset = 0;
                    while (offset < size)
                    {
                        var read = await RandomAccess.ReadAsync(data, buffer.AsMemory(0, (int)Math.Min(buffer.Length, size - offset)), offset, token);
                        if (read == 0) throw new IOException("The staged upload is shorter than expected.");
                        hash.AppendData(buffer, 0, read);
                        offset += read;
                    }
                }
                finally { ArrayPool<byte>.Shared.Return(buffer, clearArray: true); }
                sha256 = Convert.ToHexStringLower(hash.GetHashAndReset());
            }

            await _edits.WaitAsync(token);
            try
            {
                token.ThrowIfCancellationRequested();
                if (RenameNoReplaceNative(directory, DataName(sessionId), directory, name, NoReplace) != 0)
                {
                    if (Marshal.GetLastPInvokeError() == AlreadyExists) return null;
                    throw OpenFailure();
                }
                UnlinkNative(directory, MetaName(sessionId), 0);
                return sha256;
            }
            finally { _edits.Release(); }
        }
        finally { gate.Release(); }
    }

    /// <summary>Discards the staged data of a session. Missing sessions are not an error.</summary>
    public async Task CancelUploadSessionAsync(string relativePath, string sessionId, CancellationToken token)
    {
        RequireSession(sessionId, 0);
        using var directory = OpenParent(relativePath, out _);
        var gate = SessionLock(sessionId);
        await gate.WaitAsync(token);
        try
        {
            UnlinkNative(directory, DataName(sessionId), 0);
            UnlinkNative(directory, MetaName(sessionId), 0);
        }
        finally { gate.Release(); }
    }
}
