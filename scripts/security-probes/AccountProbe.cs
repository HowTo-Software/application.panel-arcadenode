using System.Buffers.Binary;
using System.Collections.Concurrent;
using System.Net;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.AspNetCore.Http;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;
using ServerPanel.API.Controllers;
using ServerPanel.API.Data;
using ServerPanel.API.Models;
using ServerPanel.API.Security;
using ServerPanel.API.Security.ApiKeys;
using ServerPanel.API.Services;

namespace SecurityRegression;

/// <summary>Messages the panel would have sent by email.</summary>
public sealed class CapturedMail : IMailTransport
{
    public readonly ConcurrentQueue<(string Recipient, string Body)> Messages = new();

    public Task SendAsync(string recipient, string subject, string body, CancellationToken token)
    {
        Messages.Enqueue((recipient, body));
        return Task.CompletedTask;
    }
}

internal static class AccountProbe
{
    private const string First = "FirstSynthetic123!";
    private const string Second = "SecondSynthetic456!";

    public static async Task RunAsync(SecurityFixture fixture, string password, Func<string, Func<Task>, Task> check)
    {
        static void Require(bool condition, string why) { if (!condition) throw new InvalidOperationException(why); }
        var calls = 0;

        // Every call comes from its own address, so the per-address limits of other probes and of this one stay apart.
        async Task<(int Status, JsonElement Json)> Call(string method, string path, string? bearer = null, object? json = null)
        {
            var sequence = Interlocked.Increment(ref calls);
            var output = new MemoryStream();
            var sent = await fixture.Server.SendAsync(context =>
            {
                context.Connection.RemoteIpAddress = IPAddress.Parse($"203.0.{sequence / 250}.{sequence % 250 + 1}");
                context.Request.Scheme = "https"; context.Request.Host = new HostString("localhost");
                context.Request.Method = method; context.Request.Path = path;
                if (bearer is not null) context.Request.Headers.Authorization = "Bearer " + bearer;
                if (json is null) return;
                var bytes = JsonSerializer.SerializeToUtf8Bytes(json);
                context.Request.ContentType = "application/json";
                context.Request.Body = new MemoryStream(bytes); context.Request.ContentLength = bytes.Length;
            });
            await sent.Response.Body.CopyToAsync(output);
            await fixture.WaitForRequestsAsync();
            var body = output.ToArray();
            var parsed = body.Length > 0 && body[0] is (byte)'{' or (byte)'[' ? JsonDocument.Parse(body).RootElement.Clone() : default;
            return (sent.Response.StatusCode, parsed);
        }
        async Task<string?> SignIn(string username, string secret, string? code = null)
        {
            var (status, json) = await Call("POST", "/api/auth/login", json: new { username, password = secret, totpCode = code });
            return status == 200 ? json.GetProperty("token").GetString() : null;
        }
        async Task<int> Me(string session) => (await Call("GET", "/api/auth/me", session)).Status;

        var superAdmin = await SignIn("admin", password) ?? throw new InvalidOperationException("The administrator could not sign in.");
        var plain = await SignIn("owner", password) ?? throw new InvalidOperationException("The user could not sign in.");
        Guid person = default;
        var link = "";

        try
        {
            await check("Accounts are managed only by a SuperAdmin, never by users or API keys", async () =>
            {
                var target = fixture.OtherId;
                foreach (var session in new[] { plain, null })
                    foreach (var (method, path, body) in new (string, string, object?)[]
                    {
                        ("POST", "/api/admin/users", new { username = "intruder", email = "intruder@example.test", role = "SuperAdmin" }),
                        ("PUT", $"/api/admin/users/{target}", new { email = "taken@example.test", role = "SuperAdmin", isActive = true }),
                        ("POST", $"/api/admin/users/{target}/password-link", null),
                        ("DELETE", $"/api/admin/users/{target}/two-factor", null)
                    })
                        Require((await Call(method, path, session, body)).Status == (session is null ? 401 : 403), $"{method} {path} was not protected");
                foreach (var controller in new[] { typeof(AdminUsersController), typeof(AccountAccessController) })
                    Require(controller.GetCustomAttribute<ApiKeyAccessAttribute>() is null &&
                        controller.GetMethods().All(method => method.GetCustomAttribute<ApiKeyAccessAttribute>() is null),
                        "An API key was granted access to account management");
            });

            await check("A created account gets a password only through its one-time link", async () =>
            {
                var created = await Call("POST", "/api/admin/users", superAdmin,
                    new { username = "new.person", email = "new.person@example.test", role = "User" });
                Require(created.Status == 200, "The account was not created");
                person = created.Json.GetProperty("userId").GetGuid();
                link = created.Json.GetProperty("token").GetString()!;
                Require((await Call("POST", "/api/auth/reset-password", json: new { token = link + "x", password = First })).Status == 400 &&
                    (await Call("POST", "/api/auth/reset-password", json: new { token = link, password = "short" })).Status == 400,
                    "A tampered link or a weak password was accepted");
                Require((await Call("POST", "/api/auth/reset-password", json: new { token = link, password = First })).Status == 204, "The link did not work");
                Require((await Call("POST", "/api/auth/reset-password", json: new { token = link, password = Second })).Status == 400, "A link worked twice");
                Require(await SignIn("new.person", First) is not null && await SignIn("new.person", Second) is null, "The wrong password is in place");
            });

            await check("Role changes and reset links end the sessions that existed before", async () =>
            {
                var session = await SignIn("new.person", First) ?? throw new InvalidOperationException("Sign-in failed.");
                Require((await Call("PUT", $"/api/admin/users/{fixture.AdminId}", superAdmin,
                    new { email = "admin@example.test", role = "User", isActive = true })).Status == 400, "An administrator demoted themself");
                Require((await Call("PUT", $"/api/admin/users/{fixture.AdminId}", superAdmin,
                        new { email = "elsewhere@example.test", role = "SuperAdmin", isActive = true })).Status == 400 &&
                    (await Call("POST", $"/api/admin/users/{fixture.AdminId}/password-link", superAdmin)).Status == 400,
                    "The administrator route changed the caller's own account without the password");
                var found = await Call("GET", "/api/admin/users", superAdmin);
                Require(found.Status == 200 && found.Json.GetArrayLength() > 1, "The user list is missing accounts");
                Require((await Call("PUT", $"/api/admin/users/{person}", superAdmin,
                    new { email = "new.person@example.test", role = "Admin", isActive = true })).Status == 204, "The role was not changed");
                Require(await Me(session) == 401, "A session survived a role change");
                session = await SignIn("new.person", First) ?? throw new InvalidOperationException("Sign-in failed.");
                var issued = await Call("POST", $"/api/admin/users/{person}/password-link", superAdmin);
                var pending = (await Call("POST", $"/api/admin/users/{person}/password-link", superAdmin)).Json.GetProperty("token").GetString();
                Require(await Me(session) == 200, "Creating a link changed the account before it was used");
                Require((await Call("POST", "/api/auth/reset-password",
                    json: new { token = issued.Json.GetProperty("token").GetString(), password = Second })).Status == 204, "The reset link did not work");
                Require(await Me(session) == 401, "A session survived a password reset");
                Require((await Call("POST", "/api/auth/reset-password", json: new { token = pending, password = First })).Status == 400,
                    "An older link still worked after the password changed");
            });

            await check("Two-factor authentication needs the password and a code, and a code works once", async () =>
            {
                var session = await SignIn("new.person", Second) ?? throw new InvalidOperationException("Sign-in failed.");
                Require((await Call("POST", "/api/auth/two-factor/setup", session, new { password = First })).Status == 400, "Setup ignored the password");
                var setup = await Call("POST", "/api/auth/two-factor/setup", session, new { password = Second });
                var secret = Totp.DecodeSecret(setup.Json.GetProperty("secret").GetString())!;
                var setupToken = setup.Json.GetProperty("setupToken").GetString();
                var now = DateTimeOffset.UtcNow.ToUnixTimeSeconds() / 30;
                // Stay clear of the end of a window, so the three codes used below remain valid.
                if (DateTimeOffset.UtcNow.ToUnixTimeSeconds() % 30 > 20)
                {
                    await Task.Delay(TimeSpan.FromSeconds(11));
                    now = DateTimeOffset.UtcNow.ToUnixTimeSeconds() / 30;
                }
                string Code(long step)
                {
                    Span<byte> counter = stackalloc byte[8];
                    BinaryPrimitives.WriteInt64BigEndian(counter, step);
                    var hash = HMACSHA1.HashData(secret, counter);
                    return ((BinaryPrimitives.ReadUInt32BigEndian(hash.AsSpan(hash[^1] & 15)) & 0x7fff_ffff) % 1_000_000).ToString("D6");
                }
                Require((await Call("POST", "/api/auth/two-factor/enable", session, new { setupToken, code = Code(now + 40) })).Status == 400,
                    "A wrong code turned it on");
                Require((await Call("POST", "/api/auth/two-factor/enable", session, new { setupToken, code = Code(now - 1) })).Status == 204,
                    "A right code was refused");
                Require(await Me(session) == 401, "A session survived turning two-factor on");
                Require(await SignIn("new.person", Second) is null && await SignIn("new.person", Second, Code(now - 1)) is null,
                    "Sign-in worked without a new code");
                session = await SignIn("new.person", Second, Code(now)) ?? throw new InvalidOperationException("A current code was refused.");

                var reset = (await Call("POST", $"/api/admin/users/{person}/password-link", superAdmin)).Json.GetProperty("token").GetString();
                Require((await Call("POST", "/api/auth/reset-password", json: new { token = reset, password = First })).Status == 204, "Reset failed");
                Require(await SignIn("new.person", First) is null, "A password reset turned two-factor off");

                // Signing in again would spend the last acceptable code, so the next session is made before disabling.
                session = await SignIn("new.person", First, Code(now + 1)) ?? throw new InvalidOperationException("The next code was refused.");
                Require((await Call("POST", "/api/auth/two-factor/disable", session, new { password = First, code = Code(now + 1) })).Status == 400,
                    "A used code turned two-factor off");
                Require((await Call("DELETE", $"/api/admin/users/{person}/two-factor", superAdmin)).Status == 204, "It could not be removed");
                Require(await Me(session) == 401 && await SignIn("new.person", First) is not null, "Removal did not take effect");
            });

            await check("Forgot-password answers the same for any email and mails only the account's own link", async () =>
            {
                var before = fixture.Mail.Messages.Count;
                var known = await Call("POST", "/api/auth/forgot-password", json: new { email = "new.person@example.test" });
                var unknown = await Call("POST", "/api/auth/forgot-password", json: new { email = "nobody@example.test" });
                Require(known.Status == 202 && unknown.Status == 202, "The answer reveals which addresses exist");
                for (var wait = 0; fixture.Mail.Messages.Count == before && wait < 200; wait++) await Task.Delay(50);
                await Call("POST", "/api/auth/forgot-password", json: new { email = "new.person@example.test" });
                await Task.Delay(500);
                var sent = fixture.Mail.Messages.Skip(before).ToList();
                Require(sent.Count == 1 && sent[0].Recipient == "new.person@example.test", "Wrong or repeated messages were sent");
                var token = Regex.Match(sent[0].Body, @"https://panel\.example\.test/reset-password#(\S+)").Groups[1].Value;
                Require((await Call("POST", "/api/auth/reset-password", json: new { token, password = Second })).Status == 204,
                    "The mailed link did not work");
            });

            await check("Changing the account's email needs the current password", async () =>
            {
                var session = await SignIn("new.person", Second) ?? throw new InvalidOperationException("Sign-in failed.");
                Require((await Call("PUT", "/api/auth/me", session, new { email = "moved@example.test" })).Status == 400 &&
                    (await Call("PUT", "/api/auth/me", session, new { email = "moved@example.test", currentPassword = First })).Status == 400,
                    "A session alone moved the account to another address");
                Require((await Call("PUT", "/api/auth/me", session, new { firstName = "Same", email = "new.person@example.test" })).Status == 200,
                    "Saving the profile without changing the email asked for a password");
                Require((await Call("PUT", "/api/auth/me", session, new { email = "moved@example.test", currentPassword = Second })).Status == 200,
                    "The email could not be changed with the password");
            });
        }
        finally
        {
            using var scope = fixture.Services.CreateScope();
            var db = scope.ServiceProvider.GetRequiredService<PanelDbContext>();
            await db.AuthSessions.Where(row => row.UserId == person).ExecuteDeleteAsync();
            await db.Users.Where(row => row.Id == person).ExecuteDeleteAsync();
        }
    }
}
