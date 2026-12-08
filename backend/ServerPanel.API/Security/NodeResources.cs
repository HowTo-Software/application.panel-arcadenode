using Microsoft.EntityFrameworkCore;
using ServerPanel.API.Models;

namespace ServerPanel.API.Security;

internal readonly record struct NodeResources(long Memory, long Cpu, long Disk)
{
    public static long Capacity(int total, int overallocate, int reserved = 0) =>
        Math.Max(0, (long)total * (100 + overallocate) / 100 - reserved);

    public static Task<NodeResources> ReservedAsync(IQueryable<GameServer> servers, CancellationToken token = default) =>
        servers.GroupBy(_ => 1)
            .Select(group => new NodeResources(group.Sum(server => (long)server.MemoryLimit),
                group.Sum(server => (long)server.CpuLimit), group.Sum(server => (long)server.DiskLimit)))
            .SingleOrDefaultAsync(token);

    public NodeResources Reserve(int memory, int cpu, int disk) => new(Memory + memory, Cpu + cpu, Disk + disk);

    public bool Fits(Node node, EnrolledDockerNode enrollment) =>
        Memory <= Capacity(node.TotalMemory, node.MemoryOverallocate, node.ReservedMemory) &&
        Disk <= Capacity(node.TotalDisk, node.DiskOverallocate, node.ReservedDisk) &&
        (enrollment.CpuCapacityPercent is not { } capacity || Cpu <= capacity);
}
