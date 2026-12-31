using System.ComponentModel.DataAnnotations;

namespace ServerPanel.API.Models;

public class Node
{
    [Key]
    public Guid Id { get; set; } = Guid.NewGuid();

    [Required]
    [MaxLength(100)]
    public string Name { get; set; } = string.Empty;

    [MaxLength(500)]
    public string Description { get; set; } = string.Empty;

    [Required]
    [MaxLength(255)]
    public string Fqdn { get; set; } = string.Empty; // Fully Qualified Domain Name

    /// <summary>The IP or domain players see for this node. It replaces <see cref="Fqdn"/> in what the panel shows; null falls back to it.</summary>
    [MaxLength(253)]
    public string? PublicAddress { get; set; }

    [Required]
    public int DaemonPort { get; set; } = 8080;

    [Required]
    public int SftpPort { get; set; } = 2022;

    public bool UseSsl { get; set; } = false;

    public bool BehindProxy { get; set; } = false;

    // Resource Configuration
    public int TotalMemory { get; set; } = 0; // MB (0 = unlimited)

    public int TotalDisk { get; set; } = 0; // MB (0 = unlimited)

    public int MemoryOverallocate { get; set; } = 0; // Percentage

    public int DiskOverallocate { get; set; } = 0; // Percentage

    /// <summary>Memory (MB) kept for the host itself. It is taken off the capacity servers can be placed on.</summary>
    public int ReservedMemory { get; set; } = 0;

    /// <summary>Disk (MB) kept for the host itself.</summary>
    public int ReservedDisk { get; set; } = 0;

    // Docker Configuration
    [Required]
    public string DockerEndpoint { get; set; } = "";

    public string? DaemonToken { get; set; }

    // Status
    public bool IsOnline { get; set; } = false;

    public bool IsMaintenanceMode { get; set; } = false;

    [ConcurrencyCheck]
    public Guid ReservationVersion { get; set; } = Guid.NewGuid();

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;

    public DateTime? LastCheckedAt { get; set; }

    public Guid? LocationId { get; set; }

    public Location? Location { get; set; }

    // Navigation
    public ICollection<GameServer> Servers { get; set; } = new List<GameServer>();
    public ICollection<Allocation> Allocations { get; set; } = new List<Allocation>();

    // Calculated properties
    public long AllocatedMemory => Servers.Sum(s => (long)s.MemoryLimit);
    public long AllocatedDisk => Servers.Sum(s => (long)s.DiskLimit);
    public int ServerCount => Servers.Count;
}
