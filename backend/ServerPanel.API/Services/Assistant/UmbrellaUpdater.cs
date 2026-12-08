using System.IO.Compression;
using System.Text.RegularExpressions;

namespace ServerPanel.API.Services.Assistant;

public sealed record UmbrellaUpdateStatus(bool Enabled, string Repository, string Ref, string? Version, DateTime? LastCheckUtc, DateTime? LastUpdateUtc, string? LastError);

/// <summary>
/// Keeps the Umbrella stubs current. Every few hours it asks GitHub which commit the tracked ref points to; when that differs from
/// the commit in use it downloads that commit, keeps only the <c>library/**/*.lua</c> files, and switches to it in one step
/// (<c>current.txt</c>), so a failed download never leaves the assistant with half a folder. The newest two versions are kept.
/// </summary>
public sealed partial class UmbrellaUpdater(IConfiguration configuration, UmbrellaIndex index, IHttpClientFactory httpClients, ILogger<UmbrellaUpdater> logger) : BackgroundService
{
    public const string PointerFile = "current.txt";
    public const string VersionsFolder = "versions";
    internal const long MaxDownloadBytes = 100L * 1024 * 1024;
    internal const long MaxExtractedBytes = 250L * 1024 * 1024;
    internal const long MaxFileBytes = 4L * 1024 * 1024;
    internal const int MaxFiles = 8000;

    private readonly SemaphoreSlim _running = new(1, 1);
    private DateTime? _lastCheck, _lastUpdate;
    private string? _lastError;

    [GeneratedRegex("^[0-9a-f]{40}$")] private static partial Regex ShaPattern();
    [GeneratedRegex(@"^[A-Za-z0-9_.-]{1,100}/[A-Za-z0-9_.-]{1,100}$")] private static partial Regex RepositoryPattern();
    [GeneratedRegex(@"^[A-Za-z0-9_./-]{1,100}$")] private static partial Regex RefPattern();

    internal static bool IsSha(string value) => ShaPattern().IsMatch(value);

    private string? Root => configuration["Umbrella:Path"] is { Length: > 0 } path ? path : null;
    private string Repository => RepositoryPattern().IsMatch(configuration["Umbrella:Repository"] ?? "") ? configuration["Umbrella:Repository"]! : "PZ-Umbrella/Umbrella";
    private string Ref => configuration["Umbrella:Ref"] is { } value && RefPattern().IsMatch(value) && !value.Contains("..", StringComparison.Ordinal) ? value : "main";
    public bool Enabled => Root is not null && configuration.GetValue("Umbrella:AutoUpdate", true);
    private TimeSpan Interval => TimeSpan.FromHours(Math.Clamp(configuration.GetValue("Umbrella:UpdateHours", 12), 1, 168));

    public UmbrellaUpdateStatus Status() => new(Enabled, Repository, Ref, index.Version, _lastCheck, _lastUpdate, _lastError);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try { await Task.Delay(TimeSpan.FromMinutes(1), stoppingToken); } catch (OperationCanceledException) { return; }
        while (!stoppingToken.IsCancellationRequested)
        {
            if (Enabled) await CheckAsync(stoppingToken);
            try { await Task.Delay(Interval, stoppingToken); } catch (OperationCanceledException) { return; }
        }
    }

    /// <summary>Checks once. Returns true when a newer version was installed. Never throws (the error is kept in the status).</summary>
    public async Task<bool> CheckAsync(CancellationToken token)
    {
        if (Root is not { } root) return false;
        if (!await _running.WaitAsync(0, token)) return false;
        try
        {
            _lastCheck = DateTime.UtcNow;
            using var client = httpClients.CreateClient("Umbrella");
            var updated = await UpdateAsync(client, root, Repository, Ref, token);
            _lastError = null;
            if (updated) { _lastUpdate = DateTime.UtcNow; index.Invalidate(); logger.LogInformation("Umbrella stubs updated to {Version}.", index.Version); }
            return updated;
        }
        catch (Exception error) when (error is not OperationCanceledException)
        {
            _lastError = error is HttpRequestException ? "network" : error is InvalidDataException or InvalidOperationException ? error.Message : error.GetType().Name;
            logger.LogWarning("Umbrella update failed ({ErrorType}).", error.GetType().Name);
            return false;
        }
        finally { _running.Release(); }
    }

    public static async Task<bool> UpdateAsync(HttpClient client, string root, string repository, string reference, CancellationToken token)
    {
        using var shaRequest = new HttpRequestMessage(HttpMethod.Get, $"https://api.github.com/repos/{repository}/commits/{reference}");
        shaRequest.Headers.Accept.ParseAdd("application/vnd.github.sha");
        using var shaResponse = await client.SendAsync(shaRequest, token);
        shaResponse.EnsureSuccessStatusCode();
        var sha = (await shaResponse.Content.ReadAsStringAsync(token)).Trim();
        if (!IsSha(sha)) throw new InvalidDataException("GitHub did not answer with a commit.");

        Directory.CreateDirectory(root);
        var pointer = Path.Combine(root, PointerFile);
        var target = Path.Combine(root, VersionsFolder, sha);
        if (Directory.Exists(target) && File.Exists(pointer) && File.ReadAllText(pointer).Trim() == sha) return false;

        var scratch = Path.Combine(root, VersionsFolder, ".tmp-" + Guid.NewGuid().ToString("N"));
        var archive = scratch + ".zip";
        Directory.CreateDirectory(Path.Combine(root, VersionsFolder));
        try
        {
            using (var response = await client.GetAsync($"https://codeload.github.com/{repository}/zip/{sha}", HttpCompletionOption.ResponseHeadersRead, token))
            {
                response.EnsureSuccessStatusCode();
                await using var source = await response.Content.ReadAsStreamAsync(token);
                await using var file = new FileStream(archive, FileMode.CreateNew, FileAccess.Write, FileShare.None);
                await CopyLimitedAsync(source, file, MaxDownloadBytes, token);
            }
            var files = ExtractLibrary(archive, scratch);
            if (files == 0) throw new InvalidDataException("The download had no Umbrella stubs.");
            if (Directory.Exists(target)) Directory.Delete(target, true);
            Directory.Move(scratch, target);
            var next = pointer + ".new";
            await File.WriteAllTextAsync(next, sha, token);
            File.Move(next, pointer, true);
            Prune(Path.Combine(root, VersionsFolder), sha);
            return true;
        }
        finally
        {
            try { if (File.Exists(archive)) File.Delete(archive); } catch (IOException) { }
            try { if (Directory.Exists(scratch)) Directory.Delete(scratch, true); } catch (IOException) { }
        }
    }

    /// <summary>Extracts only <c>library/**/*.lua</c>, refusing odd paths and anything over the limits. Returns the number of files.</summary>
    internal static int ExtractLibrary(string archivePath, string destination)
    {
        Directory.CreateDirectory(destination);
        var full = Path.GetFullPath(destination) + Path.DirectorySeparatorChar;
        long total = 0;
        var count = 0;
        using var zip = ZipFile.OpenRead(archivePath);
        foreach (var entry in zip.Entries)
        {
            var name = entry.FullName;
            var slash = name.IndexOf('/');
            if (slash < 0 || name.EndsWith('/')) continue;
            var relative = name[(slash + 1)..];
            if (!relative.StartsWith("library/", StringComparison.Ordinal) || !relative.EndsWith(".lua", StringComparison.OrdinalIgnoreCase)) continue;
            if (relative.Contains('\\') || relative.Contains(':') || relative.Split('/').Any(part => part is ".." or "." or "")) continue;
            if (entry.Length > MaxFileBytes) continue;
            if (++count > MaxFiles) throw new InvalidDataException("The download has too many files.");
            var path = Path.GetFullPath(Path.Combine(destination, relative));
            if (!path.StartsWith(full, StringComparison.Ordinal)) continue;
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            using var input = entry.Open();
            using var output = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None);
            total += CopyLimited(input, output, MaxFileBytes);
            if (total > MaxExtractedBytes) throw new InvalidDataException("The download is too large once extracted.");
        }
        return count;
    }

    private static long CopyLimited(Stream input, Stream output, long limit)
    {
        var buffer = new byte[81920];
        long total = 0;
        int read;
        while ((read = input.Read(buffer)) > 0)
        {
            total += read;
            if (total > limit) throw new InvalidDataException("A file is larger than allowed.");
            output.Write(buffer, 0, read);
        }
        return total;
    }

    private static async Task CopyLimitedAsync(Stream input, Stream output, long limit, CancellationToken token)
    {
        var buffer = new byte[81920];
        long total = 0;
        int read;
        while ((read = await input.ReadAsync(buffer, token)) > 0)
        {
            total += read;
            if (total > limit) throw new InvalidDataException("The download is larger than allowed.");
            await output.WriteAsync(buffer.AsMemory(0, read), token);
        }
    }

    private static void Prune(string versions, string keep)
    {
        try
        {
            var old = new DirectoryInfo(versions).GetDirectories().Where(dir => IsSha(dir.Name) && dir.Name != keep)
                .OrderByDescending(dir => dir.CreationTimeUtc).Skip(1);
            foreach (var dir in old) dir.Delete(true);
        }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }
}
