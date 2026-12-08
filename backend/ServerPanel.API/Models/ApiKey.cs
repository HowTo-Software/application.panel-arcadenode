using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace ServerPanel.API.Models;

public enum ApiKeyKind
{
    /// <summary>Acts as the user who created it, with that user's own permissions (optionally read-only).</summary>
    Personal = 0,
    /// <summary>Automation credential created by a SuperAdmin, with a level (none, read, write) per resource.</summary>
    Application = 1
}

/// <summary>What a key may do with a resource. Write implies read.</summary>
public enum ApiAccessLevel
{
    None = 0,
    Read = 1,
    Write = 2
}

/// <summary>
/// An API credential. The secret is shown once, when the key is created, and only its SHA-256 is stored: the
/// secret is 256 bits of randomness, so a fast hash is enough and lookups stay cheap. <see cref="Identifier"/>
/// is the public half used to find the row.
/// </summary>
public class ApiKey
{
    [Key]
    public Guid Id { get; set; } = Guid.NewGuid();

    public ApiKeyKind Kind { get; set; } = ApiKeyKind.Personal;

    [Required]
    [MaxLength(100)]
    public string Identifier { get; set; } = string.Empty;

    /// <summary>Hex SHA-256 of the secret half of the token.</summary>
    [Required]
    [MaxLength(64)]
    public string TokenHash { get; set; } = string.Empty;

    [MaxLength(200)]
    public string Name { get; set; } = string.Empty;

    /// <summary>Personal keys only: whether the key may change anything or only read.</summary>
    public ApiAccessLevel Access { get; set; } = ApiAccessLevel.Read;

    /// <summary>Application keys only: JSON object mapping a resource name to "read" or "write".</summary>
    public string? Permissions { get; set; }

    /// <summary>JSON array of IP addresses or CIDR ranges the key may be used from. Empty means any address.</summary>
    public string? AllowedIps { get; set; }

    public DateTime? ExpiresAt { get; set; }
    public DateTime? RevokedAt { get; set; }
    public DateTime? LastUsedAt { get; set; }

    [MaxLength(45)]
    public string? LastUsedIp { get; set; }

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;

    // Foreign keys
    [Required]
    public Guid UserId { get; set; }

    [ForeignKey("UserId")]
    public User User { get; set; } = null!;
}
