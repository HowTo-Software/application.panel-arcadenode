using System.ComponentModel.DataAnnotations;

namespace ServerPanel.API.Models;

/// <summary>
/// A database created for one server on the operator's database host. The password is never stored: it is shown once
/// when the database is created or its password is rotated.
/// </summary>
public class ServerDatabase
{
    [Key]
    public Guid Id { get; set; } = Guid.NewGuid();

    public Guid ServerId { get; set; }
    public GameServer Server { get; set; } = null!;

    [Required, MaxLength(48)]
    public string DatabaseName { get; set; } = string.Empty;

    [Required, MaxLength(32)]
    public string Username { get; set; } = string.Empty;

    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
    public DateTime? PasswordChangedAt { get; set; }
}
