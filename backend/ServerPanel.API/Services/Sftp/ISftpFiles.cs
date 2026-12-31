namespace ServerPanel.API.Services.Sftp;

/// <summary>SFTP status codes (draft-ietf-secsh-filexfer-02).</summary>
public enum SftpStatus : uint { Ok = 0, Eof = 1, NoSuchFile = 2, PermissionDenied = 3, Failure = 4, BadMessage = 5, Unsupported = 8 }

public sealed class SftpException(SftpStatus status, string message) : Exception(message)
{
    public SftpStatus Status { get; } = status;
}

public sealed record SftpEntry(string Name, bool IsDirectory, long Size, DateTimeOffset Modified, string? Mode = null);

/// <summary>
/// The files of one server as one signed-in user may use them. Paths are relative ("" is the root) and already free of
/// "." and "..". Every call checks access again and throws <see cref="SftpException"/> when it is refused.
/// </summary>
public interface ISftpFiles
{
    Task<SftpEntry?> StatAsync(string path, CancellationToken token);
    Task<IReadOnlyList<SftpEntry>> ListAsync(string path, CancellationToken token);
    Task<byte[]> ReadAsync(string path, long offset, int length, CancellationToken token);
    Task<string> OpenWriteAsync(string path, bool exists, bool keep, CancellationToken token);
    Task WriteAsync(string path, string upload, long offset, ReadOnlyMemory<byte> data, CancellationToken token);
    Task CommitAsync(string path, string upload, CancellationToken token);
    Task AbortAsync(string path, string upload, CancellationToken token);
    Task MakeDirectoryAsync(string path, CancellationToken token);
    Task ChangeModeAsync(string path, int mode, CancellationToken token);
    Task RemoveAsync(string path, bool directory, CancellationToken token);
    Task RenameAsync(string source, string destination, CancellationToken token);
}
