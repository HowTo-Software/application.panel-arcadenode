using Microsoft.EntityFrameworkCore;
using ServerPanel.API.Data;
using ServerPanel.API.Models;
using ServerPanel.API.Security;

namespace ServerPanel.API.Services;

/// <summary>
/// The main port of a server is an allocation like its extra ports, so it can carry its own public address and
/// never shows as free. Servers created before that have no row for it; this adds them. Safe to run again.
/// </summary>
public static class AllocationBackfill
{
    public static async Task<int> RunAsync(PanelDbContext db, DockerEnrollment enrollment)
    {
        var created = 0;
        foreach (var node in await db.Nodes.AsNoTracking().ToListAsync())
        {
            string bind;
            try { bind = enrollment.RequireNode(node.DockerEndpoint).GameBindAddress; }
            catch (System.ComponentModel.DataAnnotations.ValidationException) { continue; }

            var servers = await db.Servers.Where(s => s.NodeId == node.Id).Select(s => new { s.Id, s.Port }).ToListAsync();
            var ports = servers.Select(s => s.Port).ToHashSet();
            var rows = await db.Allocations.Where(a => a.NodeId == node.Id && a.IpAddress == bind && ports.Contains(a.Port)).ToListAsync();
            foreach (var server in servers)
            {
                var row = rows.FirstOrDefault(a => a.Port == server.Port);
                if (row is null)
                {
                    db.Allocations.Add(new Allocation { NodeId = node.Id, IpAddress = bind, Port = server.Port, ServerId = server.Id, IsAssigned = true });
                    created++;
                }
                else if (row.ServerId is null)
                {
                    row.ServerId = server.Id;
                    row.IsAssigned = true;
                    created++;
                }
            }
        }
        if (created > 0) await db.SaveChangesAsync();
        return created;
    }
}
