using System.Buffers;
using System.Security.Cryptography;
using ArcadeNode.Transfers;

namespace ArcadeNode.Node;

public sealed partial class LinuxGameFiles
{
    /// <summary>
    /// Stores a downloaded file under a new name. The data is written to an unnamed file and published only when
    /// exactly <paramref name="length"/> bytes arrived and, if given, their SHA-1 matches, so a failed or tampered
    /// download leaves nothing behind. Returns <c>false</c> when the name already exists.
    /// </summary>
    public async Task<bool> PullNewAsync(string relativePath, Stream source, long length, string? sha1Hex, CancellationToken token)
    {
        if (length is <= 0 or > ModDownloadPolicy.MaximumBytes) throw new ArgumentOutOfRangeException(nameof(length));
        if (sha1Hex is not null && (sha1Hex.Length != 40 || !sha1Hex.All(char.IsAsciiHexDigit)))
            throw new ArgumentException("Invalid checksum.", nameof(sha1Hex));

        await _edits.WaitAsync(token);
        try
        {
            using var directory = OpenParent(relativePath, out var name);
            if (EntryExists(directory, name)) return false;
            return await PublishAsync(directory, name, async (file, cancellation) =>
            {
                using var hash = IncrementalHash.CreateHash(HashAlgorithmName.SHA1);
                var buffer = ArrayPool<byte>.Shared.Rent(64 * 1024);
                try
                {
                    var remaining = length;
                    while (remaining > 0)
                    {
                        var chunk = buffer.AsMemory(0, (int)Math.Min(buffer.Length, remaining));
                        await source.ReadExactlyAsync(chunk, cancellation);
                        hash.AppendData(chunk.Span);
                        await file.WriteAsync(chunk, cancellation);
                        remaining -= chunk.Length;
                    }
                }
                finally { ArrayPool<byte>.Shared.Return(buffer, clearArray: true); }
                if (sha1Hex is not null && !CryptographicOperations.FixedTimeEquals(hash.GetHashAndReset(), Convert.FromHexString(sha1Hex)))
                    throw new InvalidDataException("The downloaded file does not match its published checksum.");
            }, replacing: false, token);
        }
        finally { _edits.Release(); }
    }
}
