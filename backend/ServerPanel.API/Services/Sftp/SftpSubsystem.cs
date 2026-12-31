using System.Buffers.Binary;
using System.Linq;
using System.Text;

namespace ServerPanel.API.Services.Sftp;

/// <summary>
/// SFTP protocol version 3 over one channel. Requests are answered in order. Uploads go to a staging file that only
/// replaces the real one when the client closes it, so a dropped connection never leaves half a file in place.
/// </summary>
public sealed class SftpSubsystem(Stream stream, ISftpFiles files, ILogger logger)
{
    private const int MaxPacket = 512 * 1024;
    private const int ReadBlock = 1024 * 1024;
    private const int WriteBlock = 2 * 1024 * 1024;
    private const int MaxReply = 256 * 1024;
    private const int MaxHandles = 64;

    private const byte Init = 1, Version = 2, Open = 3, Close = 4, Read = 5, Write = 6, LStat = 7, FStat = 8, SetStat = 9,
        FSetStat = 10, OpenDir = 11, ReadDir = 12, Remove = 13, MkDir = 14, RmDir = 15, RealPath = 16, Stat = 17, Rename = 18,
        Status = 101, Handle = 102, Data = 103, Name = 104, Attrs = 105;

    private const uint FlagWrite = 0x2, FlagAppend = 0x4, FlagCreate = 0x8, FlagTruncate = 0x10, FlagExclusive = 0x20;

    private sealed class FileHandle
    {
        public required string Path;
        public string? Upload;
        public bool Append;
        public long Size;
        public DateTimeOffset Modified = DateTimeOffset.UtcNow;
        // Read: the block that starts at BufferStart. Write: bytes not sent yet, which start at BufferStart.
        public byte[] Buffer = [];
        public long BufferStart;
        public int BufferLength;
        public bool Failed;
        public IReadOnlyList<SftpEntry>? Entries;
        public int Next;
        // Permissions asked for during an upload: applied once the file is in place.
        public int? Mode;
    }

    private readonly Dictionary<string, FileHandle> _handles = new(StringComparer.Ordinal);
    private int _nextHandle;

    public async Task RunAsync(CancellationToken token)
    {
        var header = new byte[4];
        try
        {
            while (await stream.ReadAtLeastAsync(header, 4, throwOnEndOfStream: false, token) == 4)
            {
                var length = BinaryPrimitives.ReadUInt32BigEndian(header);
                if (length is < 1 or > MaxPacket) return;
                var packet = new byte[length];
                await stream.ReadExactlyAsync(packet, token);
                await HandleAsync(packet, token);
            }
        }
        finally
        {
            // Unfinished uploads are discarded.
            foreach (var handle in _handles.Values.Where(handle => handle.Upload is not null))
            {
                try { await files.AbortAsync(handle.Path, handle.Upload!, CancellationToken.None); }
                catch (OperationCanceledException) { throw; }
                catch (IOException error) { logger.LogDebug(error, "Could not discard an unfinished SFTP upload."); }
                catch (UnauthorizedAccessException error) { logger.LogDebug(error, "Could not discard an unfinished SFTP upload."); }
                catch (InvalidOperationException error) { logger.LogDebug(error, "Could not discard an unfinished SFTP upload."); }
            }
            _handles.Clear();
        }
    }

    private async Task HandleAsync(byte[] packet, CancellationToken token)
    {
        var reader = new Reader(packet);
        var type = reader.Byte();
        if (type == Init)
        {
            await SendAsync(new Writer(Version).UInt32(3), token);
            return;
        }
        uint id = 0;
        try
        {
            id = reader.UInt32();
            var reply = await DispatchAsync(type, id, reader, token);
            await SendAsync(reply, token);
        }
        catch (SftpException error) { await SendAsync(StatusReply(id, error.Status, error.Message), token); }
        catch (Exception error) when (error is ArgumentException or InvalidDataException)
        {
            await SendAsync(StatusReply(id, SftpStatus.BadMessage, "Invalid request."), token);
        }
        catch (Exception error) when (error is not OperationCanceledException and not ObjectDisposedException)
        {
            logger.LogWarning(error, "SFTP request failed.");
            await SendAsync(StatusReply(id, SftpStatus.Failure, "The operation failed."), token);
        }
    }

    private async Task<Writer> DispatchAsync(byte type, uint id, Reader reader, CancellationToken token)
    {
        switch (type)
        {
            case RealPath:
            {
                var path = Normalize(reader.String());
                return new Writer(Name).UInt32(id).UInt32(1).String("/" + path).String("/" + path).UInt32(0);
            }
            case Stat or LStat:
                return AttributesReply(id, await RequireAsync(Normalize(reader.String()), token));
            case FStat:
            {
                var handle = Get(reader.String());
                return AttributesReply(id, handle.Entries is not null
                    ? new SftpEntry("", true, 0, handle.Modified)
                    : new SftpEntry("", false, handle.Size, handle.Modified));
            }
            // Only permissions are applied. Times and owners belong to the node and are accepted without effect.
            case SetStat:
            {
                var path = NotRoot(reader.String());
                if (reader.Permissions() is { } mode) await files.ChangeModeAsync(path, mode, token);
                return StatusReply(id, SftpStatus.Ok);
            }
            case FSetStat:
            {
                var handle = Get(reader.String());
                if (reader.Permissions() is { } mode)
                {
                    if (handle.Upload is not null) handle.Mode = mode;
                    else await files.ChangeModeAsync(handle.Path, mode, token);
                }
                return StatusReply(id, SftpStatus.Ok);
            }
            case OpenDir:
            {
                var path = Normalize(reader.String());
                if (!(await RequireAsync(path, token)).IsDirectory) throw new SftpException(SftpStatus.Failure, "Not a directory.");
                var entries = await files.ListAsync(path, token);
                return HandleReply(id, new FileHandle { Path = path, Entries = entries });
            }
            case ReadDir:
            {
                var handle = Get(reader.String());
                if (handle.Entries is null) throw new SftpException(SftpStatus.Failure, "Not a directory.");
                if (handle.Next >= handle.Entries.Count) return StatusReply(id, SftpStatus.Eof);
                var batch = handle.Entries.Skip(handle.Next).Take(100).ToList();
                handle.Next += batch.Count;
                var reply = new Writer(Name).UInt32(id).UInt32((uint)batch.Count);
                foreach (var entry in batch) reply.String(entry.Name).String(LongName(entry)).Attributes(entry);
                return reply;
            }
            case Open: return await OpenAsync(id, reader, token);
            case Read: return await ReadAsync(id, reader, token);
            case Write: return await WriteAsync(id, reader, token);
            case Close:
            {
                var key = reader.String();
                var handle = Get(key);
                _handles.Remove(key);
                if (handle.Upload is not null) await FinishAsync(handle, token);
                return StatusReply(id, SftpStatus.Ok);
            }
            case Remove:
                await files.RemoveAsync(NotRoot(reader.String()), directory: false, token);
                return StatusReply(id, SftpStatus.Ok);
            case RmDir:
                await files.RemoveAsync(NotRoot(reader.String()), directory: true, token);
                return StatusReply(id, SftpStatus.Ok);
            case MkDir:
                await files.MakeDirectoryAsync(NotRoot(reader.String()), token);
                return StatusReply(id, SftpStatus.Ok);
            case Rename:
            {
                var source = NotRoot(reader.String());
                await files.RenameAsync(source, NotRoot(reader.String()), token);
                return StatusReply(id, SftpStatus.Ok);
            }
            default:
                return StatusReply(id, SftpStatus.Unsupported, "Not supported.");
        }
    }

    private async Task<Writer> OpenAsync(uint id, Reader reader, CancellationToken token)
    {
        var path = NotRoot(reader.String());
        var flags = reader.UInt32();
        var current = await files.StatAsync(path, token);
        if (current?.IsDirectory == true) throw new SftpException(SftpStatus.Failure, "That is a directory.");
        if ((flags & FlagWrite) == 0)
        {
            if (current is null) throw new SftpException(SftpStatus.NoSuchFile, "No such file.");
            return HandleReply(id, new FileHandle { Path = path, Size = current.Size, Modified = current.Modified });
        }
        if (current is null && (flags & FlagCreate) == 0) throw new SftpException(SftpStatus.NoSuchFile, "No such file.");
        if (current is not null && (flags & FlagExclusive) != 0) throw new SftpException(SftpStatus.Failure, "The file already exists.");
        if (_handles.Count >= MaxHandles) throw new SftpException(SftpStatus.Failure, "Too many open files.");
        var keep = current is not null && (flags & FlagTruncate) == 0;
        var upload = await files.OpenWriteAsync(path, current is not null, keep, token);
        return HandleReply(id, new FileHandle
        {
            Path = path, Upload = upload, Append = (flags & FlagAppend) != 0, Size = keep ? current!.Size : 0
        });
    }

    private async Task<Writer> ReadAsync(uint id, Reader reader, CancellationToken token)
    {
        var handle = Get(reader.String());
        var offset = reader.Int64();
        var wanted = (int)Math.Min(reader.UInt32(), MaxReply);
        if (handle.Upload is not null || handle.Entries is not null) throw new SftpException(SftpStatus.Failure, "Not open for reading.");
        if (offset < 0) throw new ArgumentException("Invalid offset.");
        if (offset < handle.BufferStart || offset >= handle.BufferStart + handle.BufferLength)
        {
            handle.Buffer = await files.ReadAsync(handle.Path, offset, ReadBlock, token);
            handle.BufferStart = offset;
            handle.BufferLength = handle.Buffer.Length;
        }
        var start = (int)(offset - handle.BufferStart);
        var count = Math.Min(wanted, handle.BufferLength - start);
        return count <= 0 ? StatusReply(id, SftpStatus.Eof) : new Writer(Data).UInt32(id).Bytes(handle.Buffer.AsSpan(start, count));
    }

    private async Task<Writer> WriteAsync(uint id, Reader reader, CancellationToken token)
    {
        var handle = Get(reader.String());
        var offset = reader.Int64();
        var data = reader.Blob();
        if (handle.Upload is null) throw new SftpException(SftpStatus.Failure, "Not open for writing.");
        if (handle.Failed) throw new SftpException(SftpStatus.Failure, "This upload already failed.");
        if (handle.Append) offset = handle.Size;
        if (offset < 0 || offset > long.MaxValue - data.Length) throw new ArgumentException("Invalid offset.");
        if (handle.BufferLength > 0 && (offset != handle.BufferStart + handle.BufferLength || handle.BufferLength + data.Length > WriteBlock))
            await FlushAsync(handle, token);
        if (handle.BufferLength == 0) handle.BufferStart = offset;
        if (handle.Buffer.Length == 0) handle.Buffer = new byte[WriteBlock];
        data.Span.CopyTo(handle.Buffer.AsSpan(handle.BufferLength));
        handle.BufferLength += data.Length;
        handle.Size = Math.Max(handle.Size, offset + data.Length);
        return StatusReply(id, SftpStatus.Ok);
    }

    private async Task FlushAsync(FileHandle handle, CancellationToken token)
    {
        if (handle.BufferLength == 0) return;
        try { await files.WriteAsync(handle.Path, handle.Upload!, handle.BufferStart, handle.Buffer.AsMemory(0, handle.BufferLength), token); }
        catch
        {
            handle.Failed = true;
            throw;
        }
        handle.BufferLength = 0;
    }

    private async Task FinishAsync(FileHandle handle, CancellationToken token)
    {
        try
        {
            if (handle.Failed) throw new SftpException(SftpStatus.Failure, "The upload failed; the file was not changed.");
            await FlushAsync(handle, token);
            await files.CommitAsync(handle.Path, handle.Upload!, token);
        }
        catch
        {
            await files.AbortAsync(handle.Path, handle.Upload!, CancellationToken.None);
            throw;
        }
        if (handle.Mode is { } mode) await files.ChangeModeAsync(handle.Path, mode, token);
    }

    private async Task<SftpEntry> RequireAsync(string path, CancellationToken token) =>
        await files.StatAsync(path, token) ?? throw new SftpException(SftpStatus.NoSuchFile, "No such file.");

    private FileHandle Get(string key) =>
        _handles.TryGetValue(key, out var handle) ? handle : throw new SftpException(SftpStatus.Failure, "Unknown handle.");

    private Writer HandleReply(uint id, FileHandle handle)
    {
        if (_handles.Count >= MaxHandles) throw new SftpException(SftpStatus.Failure, "Too many open files.");
        var key = (++_nextHandle).ToString(System.Globalization.CultureInfo.InvariantCulture);
        _handles[key] = handle;
        return new Writer(Handle).UInt32(id).String(key);
    }

    private static Writer AttributesReply(uint id, SftpEntry entry) => new Writer(Attrs).UInt32(id).Attributes(entry);

    private static Writer StatusReply(uint id, SftpStatus status, string message = "") =>
        new Writer(Status).UInt32(id).UInt32((uint)status).String(message).String("");

    /// <summary>"/a/./b/../c" becomes "a/c"; going above the root stays at the root.</summary>
    public static string Normalize(string path)
    {
        var parts = new List<string>();
        foreach (var part in path.Split('/').Where(part => part is not "" and not "."))
        {
            if (part == "..") { if (parts.Count > 0) parts.RemoveAt(parts.Count - 1); }
            else parts.Add(part);
        }
        return string.Join('/', parts);
    }

    private static string NotRoot(string path) =>
        Normalize(path) is { Length: > 0 } relative ? relative : throw new SftpException(SftpStatus.PermissionDenied, "That is the server's root folder.");

    private static string LongName(SftpEntry entry) => string.Create(System.Globalization.CultureInfo.InvariantCulture,
        $"{(entry.IsDirectory ? "drwxr-x---" : "-rw-r-----")}    1 server   server   {entry.Size,12} {entry.Modified.UtcDateTime:MMM dd  yyyy} {entry.Name}");

    private async Task SendAsync(Writer writer, CancellationToken token)
    {
        await stream.WriteAsync(writer.Finish(), token);
        await stream.FlushAsync(token);
    }

    private sealed class Reader(byte[] packet)
    {
        private int _position;

        private ReadOnlyMemory<byte> Take(int count)
        {
            if (count < 0 || count > packet.Length - _position) throw new InvalidDataException("Truncated SFTP packet.");
            var slice = packet.AsMemory(_position, count);
            _position += count;
            return slice;
        }

        public byte Byte() => Take(1).Span[0];
        public uint UInt32() => BinaryPrimitives.ReadUInt32BigEndian(Take(4).Span);
        public long Int64() => BinaryPrimitives.ReadInt64BigEndian(Take(8).Span);
        public ReadOnlyMemory<byte> Blob() => Take(checked((int)UInt32()));
        public string String() => Encoding.UTF8.GetString(Blob().Span);

        /// <summary>The permission bits of an ATTRS block, when it carries them.</summary>
        public int? Permissions()
        {
            var flags = UInt32();
            if ((flags & 0x1) != 0) Int64();
            if ((flags & 0x2) != 0) { UInt32(); UInt32(); }
            return (flags & 0x4) != 0 ? (int)(UInt32() & 0x1ff) : null;
        }
    }

    private sealed class Writer
    {
        private readonly MemoryStream _body = new();

        public Writer(byte type) { _body.Write([0, 0, 0, 0]); _body.WriteByte(type); }

        public Writer UInt32(uint value)
        {
            Span<byte> bytes = stackalloc byte[4];
            BinaryPrimitives.WriteUInt32BigEndian(bytes, value);
            _body.Write(bytes);
            return this;
        }

        private void UInt64(ulong value)
        {
            Span<byte> bytes = stackalloc byte[8];
            BinaryPrimitives.WriteUInt64BigEndian(bytes, value);
            _body.Write(bytes);
        }

        public Writer Bytes(ReadOnlySpan<byte> value)
        {
            UInt32((uint)value.Length);
            _body.Write(value);
            return this;
        }

        public Writer String(string value) => Bytes(Encoding.UTF8.GetBytes(value));

        public Writer Attributes(SftpEntry entry)
        {
            const uint sizePermissionsTimes = 0x1 | 0x4 | 0x8;
            var mode = entry.Mode is { Length: > 0 } text ? Convert.ToUInt32(text, 8) : entry.IsDirectory ? 0x1e8u : 0x1a0u;
            var time = (uint)Math.Clamp(entry.Modified.ToUnixTimeSeconds(), 0, uint.MaxValue);
            UInt32(sizePermissionsTimes);
            UInt64((ulong)Math.Max(0, entry.Size));
            UInt32(mode | (entry.IsDirectory ? 0x4000u : 0x8000u));
            return UInt32(time).UInt32(time);
        }

        public ReadOnlyMemory<byte> Finish()
        {
            var bytes = _body.ToArray();
            BinaryPrimitives.WriteUInt32BigEndian(bytes, (uint)(bytes.Length - 4));
            return bytes;
        }
    }
}
