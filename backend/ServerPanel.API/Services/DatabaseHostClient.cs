using System.Security.Cryptography;
using MySqlConnector;

namespace ServerPanel.API.Services;

/// <summary>
/// Creates and removes the per-server databases on the operator's MySQL/MariaDB host. The administrator account comes from
/// configuration only (<c>DatabaseHost:*</c>, preferably from a secret store) and is never kept in the panel database.
/// Names and passwords are generated here from a safe alphabet, so nothing a user types reaches the SQL text.
/// </summary>
public sealed class DatabaseHostClient(IConfiguration configuration, ILogger<DatabaseHostClient> logger)
{
    private const string PasswordAlphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";

    public bool IsConfigured => !string.IsNullOrWhiteSpace(configuration["DatabaseHost:Host"]) &&
        !string.IsNullOrWhiteSpace(configuration["DatabaseHost:AdminUser"]) && !string.IsNullOrEmpty(configuration["DatabaseHost:AdminPassword"]);

    /// <summary>The address shown to users, which may differ from the one the panel uses to administer the host.</summary>
    public string PublicHost => configuration["DatabaseHost:PublicHost"] ?? configuration["DatabaseHost:Host"] ?? "";
    public int Port => configuration.GetValue("DatabaseHost:Port", 3306);
    public int MaxPerServer => Math.Clamp(configuration.GetValue("DatabaseHost:MaxPerServer", 5), 1, 50);
    private string ClientHost => configuration["DatabaseHost:ClientHost"] is { Length: > 0 } host && host.All(c => char.IsAsciiLetterOrDigit(c) || c is '%' or '.' or '_' or '-' or ':') ? host : "%";

    public static (string Database, string User) NewNames(Guid serverId)
    {
        var suffix = RandomNumberGenerator.GetString("abcdefghijklmnopqrstuvwxyz0123456789", 8);
        var prefix = serverId.ToString("N")[..8];
        return ($"s{prefix}_{suffix}", $"u{prefix}_{suffix}");
    }

    public static string NewPassword() => RandomNumberGenerator.GetString(PasswordAlphabet, 32);

    private static bool SafeName(string value) => value.Length is > 0 and <= 48 && value.All(c => char.IsAsciiLetterOrDigit(c) || c == '_');

    private MySqlConnection Open() => new(new MySqlConnectionStringBuilder
    {
        Server = configuration["DatabaseHost:Host"], Port = (uint)Port, UserID = configuration["DatabaseHost:AdminUser"],
        Password = configuration["DatabaseHost:AdminPassword"], ConnectionTimeout = 5, DefaultCommandTimeout = 15,
        SslMode = Enum.TryParse<MySqlSslMode>(configuration["DatabaseHost:SslMode"], true, out var mode) ? mode : MySqlSslMode.Preferred,
        Pooling = false,
    }.ConnectionString);

    private static async Task RunAsync(MySqlConnection connection, string sql, CancellationToken token)
    {
        await using var command = new MySqlCommand(sql, connection);
        await command.ExecuteNonQueryAsync(token);
    }

    public async Task CreateAsync(string database, string user, string password, CancellationToken token)
    {
        if (!SafeName(database) || !SafeName(user) || !password.All(PasswordAlphabet.Contains)) throw new ArgumentException("Unsafe database identifier.");
        await using var connection = Open();
        await connection.OpenAsync(token);
        try
        {
            await RunAsync(connection, $"CREATE DATABASE `{database}` CHARACTER SET utf8mb4", token);
            await RunAsync(connection, $"CREATE USER '{user}'@'{ClientHost}' IDENTIFIED BY '{password}'", token);
            await RunAsync(connection, $"GRANT ALL PRIVILEGES ON `{database}`.* TO '{user}'@'{ClientHost}'", token);
        }
        catch
        {
            // Leave nothing half-created behind.
            try { await DropAsync(database, user, CancellationToken.None); }
            catch (MySqlException cleanup) { logger.LogWarning("Could not clean up a failed database creation (code {Code}).", cleanup.ErrorCode); }
            throw;
        }
    }

    public async Task RotatePasswordAsync(string user, string password, CancellationToken token)
    {
        if (!SafeName(user) || !password.All(PasswordAlphabet.Contains)) throw new ArgumentException("Unsafe database identifier.");
        await using var connection = Open();
        await connection.OpenAsync(token);
        await RunAsync(connection, $"ALTER USER '{user}'@'{ClientHost}' IDENTIFIED BY '{password}'", token);
    }

    public async Task DropAsync(string database, string user, CancellationToken token)
    {
        if (!SafeName(database) || !SafeName(user)) throw new ArgumentException("Unsafe database identifier.");
        await using var connection = Open();
        await connection.OpenAsync(token);
        await RunAsync(connection, $"DROP DATABASE IF EXISTS `{database}`", token);
        await RunAsync(connection, $"DROP USER IF EXISTS '{user}'@'{ClientHost}'", token);
    }
}
