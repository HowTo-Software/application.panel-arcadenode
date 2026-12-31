using System.ComponentModel.DataAnnotations;

namespace ServerPanel.API.Models;

/// <summary>A label that groups nodes by where they run, as in Pterodactyl.</summary>
public class Location
{
    [Key]
    public Guid Id { get; set; } = Guid.NewGuid();

    [Required]
    [MaxLength(60)]
    public string Name { get; set; } = string.Empty;

    [MaxLength(200)]
    public string Description { get; set; } = string.Empty;

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}
