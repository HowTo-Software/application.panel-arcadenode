using System.ComponentModel.DataAnnotations;
using System.ComponentModel.DataAnnotations.Schema;

namespace ServerPanel.API.Models;

/// <summary>
/// What an outside system (the sales site) may order: a fixed game, version and set of resources. The outside system names a
/// plan by its code and never sends resources, so it cannot ask for more than the operator defined.
/// </summary>
public class ProvisioningPlan
{
    [Key]
    public Guid Id { get; set; } = Guid.NewGuid();

    /// <summary>Stable lowercase code the outside system uses (letters, digits and hyphens).</summary>
    [Required, MaxLength(64)]
    public string Code { get; set; } = string.Empty;

    [Required, MaxLength(100)]
    public string Name { get; set; } = string.Empty;

    [MaxLength(500)]
    public string Description { get; set; } = string.Empty;

    /// <summary>Exactly one of <see cref="EggId"/> and <see cref="CartridgeId"/> is set.</summary>
    public Guid? EggId { get; set; }

    [MaxLength(100)]
    public string? CartridgeId { get; set; }

    public int MemoryLimit { get; set; } = 2048;
    public int CpuLimit { get; set; } = 100;
    public int DiskLimit { get; set; } = 10240;

    /// <summary>JSON object with the variables the plan fixes (for example the game version).</summary>
    public string? Variables { get; set; }

    /// <summary>JSON array of node ids the plan may be placed on. Empty means any node.</summary>
    public string? AllowedNodeIds { get; set; }

    public bool IsActive { get; set; } = true;
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public DateTime? UpdatedAt { get; set; }
}

public enum ProvisioningState
{
    /// <summary>Claimed by a request that is still creating the server (or crashed while doing so).</summary>
    Pending = 0,
    Active = 1,
    /// <summary>Suspended and flagged as cancelled; the data is kept until the outside system deletes it.</summary>
    Cancelled = 2
}

/// <summary>
/// Ties a server to the application key and the external id (the order, on the outside system) that created it. The pair is
/// unique, which makes creation idempotent, and a key only ever sees records it created.
/// </summary>
public class ProvisioningRecord
{
    [Key]
    public Guid Id { get; set; } = Guid.NewGuid();

    public Guid ApiKeyId { get; set; }

    [Required, MaxLength(128)]
    public string ExternalId { get; set; } = string.Empty;

    [MaxLength(64)]
    public string PlanCode { get; set; } = string.Empty;

    public Guid OwnerId { get; set; }
    public Guid? ServerId { get; set; }

    [ForeignKey("ServerId")]
    public GameServer? Server { get; set; }

    public ProvisioningState State { get; set; } = ProvisioningState.Pending;
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public DateTime? CancelledAt { get; set; }
}
