using System.Reflection;
using System.Security.Cryptography;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Logging.Abstractions;
using ServerPanel.API.Controllers;
using ServerPanel.API.Data;
using ServerPanel.API.Models;
using ServerPanel.API.Security;
using ServerPanel.API.Services;
using ServerPanel.API.Services.Sftp;

namespace SecurityRegression;

/// <summary>
/// The operation lock is a real transaction only on a real database, where it is rolled back on release. Whatever is
/// saved while holding it must survive, which the in-memory lock of the other probes cannot show.
/// </summary>
internal static class SqlServerSaves
{
    public static async Task RunAsync(PanelDbContext setup, string runtimeConnection, IWebHostEnvironment environment, CancellationToken token)
    {
        using var fixture = new DisposableFixture();
        var node = new FakeDockerNode(fixture.Value) { Volume = new FakeVolume() };
        await node.StartAsync();
        try
        {
            var owner = new User
            {
                Username = "lock-owner", Email = "lock-owner@example.test", Role = UserRole.User,
                PasswordHash = BCrypt.Net.BCrypt.HashPassword("Synthetic9!")
            };
            var machine = new Node { Name = "Lock", Fqdn = "lock.example.test", DockerEndpoint = node.Endpoint, TotalMemory = 8192, TotalDisk = 8192 };
            var server = new GameServer
            {
                Name = "Lock", Identifier = "lock0001", DockerImage = "audit/synthetic:secure", MemoryLimit = 1024, Port = 25565,
                OwnerId = owner.Id, NodeId = machine.Id, ContainerId = "before", Status = ServerStatus.Stopped
            };
            setup.AddRange(owner, machine, server);
            await setup.SaveChangesAsync(token);

            var prefix = $"FileNodes:{machine.Id:D}";
            var configuration = new ConfigurationBuilder().AddInMemoryCollection(new Dictionary<string, string?>
            {
                [$"{prefix}:Endpoint"] = node.Endpoint,
                [$"{prefix}:ClientCertificatePath"] = Path.Combine(fixture.Value.Root, "client.pem"),
                [$"{prefix}:ClientKeyPath"] = Path.Combine(fixture.Value.Root, "client.key"),
                [$"{prefix}:ServerCertificateSha256"] = fixture.Value.ServerCertificate.GetCertHashString(HashAlgorithmName.SHA256),
                ["Docker:Nodes:0:Endpoint"] = node.Endpoint, ["Docker:Nodes:0:ClientCertificatePath"] = "c",
                ["Docker:Nodes:0:ClientKeyPath"] = "k", ["Docker:Nodes:0:CaCertificatePath"] = "a",
                ["Docker:Nodes:0:Mounts:0:Name"] = "maps", ["Docker:Nodes:0:Mounts:0:Source"] = "/srv/arcadenode-mounts/maps",
                ["Docker:Nodes:0:Mounts:0:Target"] = "/mnt/maps"
            }).Build();
            var services = new ServiceCollection();
            services.AddLogging();
            services.AddSingleton(environment);
            services.AddDbContext<PanelDbContext>(options => options.UseSqlServer(runtimeConnection));
            services.AddScoped<ServerOperationGate>();
            services.AddScoped<ServerAccess>();
            await using var provider = services.BuildServiceProvider();

            await using (var request = provider.CreateAsyncScope())
            {
                var controller = new MountsController(request.ServiceProvider.GetRequiredService<PanelDbContext>(),
                    new DockerEnrollment(configuration, environment));
                var result = await controller.Set(server.Id, new MountsController.ServerMounts(["maps"]),
                    provider.GetRequiredService<IServiceScopeFactory>(), DispatchProxy.Create<IDockerService, Rebuild>(),
                    NullLogger<MountsController>.Instance, token);
                if (result is not NoContentResult) throw new InvalidOperationException("SQL Server did not accept the mount.");
            }
            var saved = await setup.Servers.AsNoTracking().SingleAsync(row => row.Id == server.Id, token);
            if (saved.Mounts is null || saved.ContainerId != "after")
                throw new InvalidOperationException("The mount and its container were not saved under the operation lock.");

            using var files = new NodeFileClient(configuration);
            var sftp = new NodeSftpFiles(provider.GetRequiredService<IServiceScopeFactory>(), files,
                new SftpIdentity(owner.Id, owner.Username, owner.SecurityStamp.ToString(), server.Id, "127.0.0.1"));
            await sftp.MakeDirectoryAsync("locked", token);
            if (!await setup.AuditLogs.AsNoTracking().AnyAsync(log => log.ServerId == server.Id && log.Method == "SFTP", token))
                throw new InvalidOperationException("The SFTP activity entry was lost with the operation lock.");
        }
        finally { await node.DisposeAsync(); }
    }

    private sealed class DisposableFixture : IDisposable
    {
        public SecurityFixture Value { get; } = new();
        public void Dispose()
        {
            try { Directory.Delete(Value.Root, recursive: true); }
            catch (IOException) { }
        }
    }

    /// <summary>Stands in for Docker: only what assigning a mount calls.</summary>
    public class Rebuild : DispatchProxy
    {
        protected override object? Invoke(MethodInfo? method, object?[]? args) => method?.Name switch
        {
            nameof(IDockerService.BeginRecreateAsync) => Task.FromResult("after"),
            nameof(IDockerService.CommitRecreateAsync) => Task.CompletedTask,
            _ => throw new NotSupportedException(method?.Name)
        };
    }
}
