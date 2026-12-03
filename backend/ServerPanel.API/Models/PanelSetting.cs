using System.ComponentModel.DataAnnotations;

namespace ServerPanel.API.Models;

/// <summary>One panel-wide setting changed by an administrator. Settings that were never changed have no row and use their default.</summary>
public class PanelSetting
{
    [Key]
    [MaxLength(100)]
    public string Key { get; set; } = string.Empty;

    [Required]
    [MaxLength(500)]
    public string Value { get; set; } = string.Empty;

    public DateTime UpdatedAt { get; set; } = DateTime.UtcNow;

    public Guid? UpdatedById { get; set; }
}
