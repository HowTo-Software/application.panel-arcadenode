using ServerPanel.API.DTOs;
using ServerPanel.API.Models;

namespace ServerPanel.API.Services;

public interface IAuthService
{
    Task<ServerPanel.API.Models.User?> VerifyPasswordAsync(string login, string password, string address);
    Task<AuthResponse?> LoginAsync(LoginRequest request);
    Task<(AuthResponse? Response, string? Error)> RegisterAsync(RegisterRequest request);
    Task<UserDto?> GetUserByIdAsync(Guid id);
    Task<PagedResult<UserDto>> GetAllUsersAsync(int page = 1, int pageSize = 50, string? search = null);
    Task<bool> UpdateUserAsync(Guid id, string? firstName, string? lastName, string? email);
    Task<bool> ChangePasswordAsync(Guid id, string currentPassword, string newPassword);
    Task LogoutAsync(Guid userId, Guid sessionId);
    Task<bool> DeleteUserAsync(Guid id);
}
