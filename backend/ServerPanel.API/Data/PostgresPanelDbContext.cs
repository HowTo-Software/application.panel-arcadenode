using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Design;

namespace ServerPanel.API.Data;

/// <summary>
/// The panel model on PostgreSQL. It has its own migrations (<c>Migrations/Postgres</c>), so the SQL Server chain stays
/// untouched. Identity columns use <c>citext</c> because SQL Server compares text without regard to case by default, and the
/// panel relies on that (a login typed as "Admin" finds "admin", and two accounts cannot differ only by case).
/// </summary>
public sealed class PostgresPanelDbContext : PanelDbContext
{
    static PostgresPanelDbContext() => PostgresSupport.EnableLegacyTimestamps();

    public PostgresPanelDbContext(DbContextOptions<PostgresPanelDbContext> options) : base(options)
    {
    }

    protected override void OnModelCreating(ModelBuilder modelBuilder)
    {
        base.OnModelCreating(modelBuilder);
        modelBuilder.HasPostgresExtension("citext");
        modelBuilder.Entity<Models.User>(entity =>
        {
            entity.Property(user => user.Username).HasColumnType("citext");
            entity.Property(user => user.Email).HasColumnType("citext");
        });
        modelBuilder.Entity<Models.Node>().Property(node => node.Fqdn).HasColumnType("citext");
    }
}

public static class PostgresSupport
{
    /// <summary>
    /// The code stores UTC times in <c>DateTime</c> values and sometimes reads them back with an unspecified kind (as it does on
    /// SQL Server). Npgsql's legacy behavior maps them to <c>timestamp without time zone</c> and accepts any kind, which keeps
    /// both databases behaving the same. Must run before the first Npgsql connection.
    /// </summary>
    public static void EnableLegacyTimestamps() => AppContext.SetSwitch("Npgsql.EnableLegacyTimestampBehavior", true);

    public static bool IsPostgres(string? provider) =>
        string.Equals(provider, "PostgreSQL", StringComparison.OrdinalIgnoreCase) || string.Equals(provider, "Postgres", StringComparison.OrdinalIgnoreCase);
}

/// <summary>Design-time only (<c>dotnet ef migrations add --context PostgresPanelDbContext</c>).</summary>
public sealed class PostgresPanelDbContextFactory : IDesignTimeDbContextFactory<PostgresPanelDbContext>
{
    public PostgresPanelDbContext CreateDbContext(string[] args)
    {
        PostgresSupport.EnableLegacyTimestamps();
        var connectionString = Environment.GetEnvironmentVariable("ConnectionStrings__DefaultConnection")
            ?? "Host=localhost;Database=arcadenode;Username=placeholder;Password=placeholder";
        var options = new DbContextOptionsBuilder<PostgresPanelDbContext>().UseNpgsql(connectionString).Options;
        return new PostgresPanelDbContext(options);
    }
}
