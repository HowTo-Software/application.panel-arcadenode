using System.Security.Cryptography;
using System.Text;
using Microsoft.Extensions.Caching.Memory;

namespace ServerPanel.API.Security;

/// <summary>
/// Limits wrong passwords per account and source address. Five failures from one address block that address for that
/// account only, so someone typing the owner's name cannot lock the owner out from another address. The account-wide
/// lockout in the database is a much higher ceiling for guessing spread over many addresses.
/// </summary>
public sealed class LoginThrottle(IMemoryCache cache)
{
    public const int MaxFailuresPerAddress = 5;
    public static readonly TimeSpan Window = TimeSpan.FromMinutes(15);

    private sealed class Counter { public int Failures; }

    private static string Key(Guid userId, string address)
    {
        var hash = SHA256.HashData(Encoding.UTF8.GetBytes(userId.ToString("N") + "|" + address));
        return "login-throttle:" + Convert.ToHexString(hash, 0, 12);
    }

    public bool IsBlocked(Guid userId, string address) =>
        cache.TryGetValue(Key(userId, address), out Counter? counter) && counter is { Failures: >= MaxFailuresPerAddress };

    public void RecordFailure(Guid userId, string address)
    {
        var counter = cache.GetOrCreate(Key(userId, address), entry =>
        {
            entry.AbsoluteExpirationRelativeToNow = Window;
            entry.Size = 1;
            return new Counter();
        })!;
        Interlocked.Increment(ref counter.Failures);
    }

    public void Clear(Guid userId, string address) => cache.Remove(Key(userId, address));
}
