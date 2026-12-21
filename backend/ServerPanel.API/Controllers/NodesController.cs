using Microsoft.EntityFrameworkCore;
using System.ComponentModel.DataAnnotations;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using ServerPanel.API.Common;
using ServerPanel.API.DTOs;
using ServerPanel.API.Services;
using ServerPanel.API.Security.ApiKeys;

namespace ServerPanel.API.Controllers;

[ApiKeyAccess(ApiResources.Nodes, personal: false)]
[ApiController]
[Route("api/[controller]")]
[Authorize(Roles = "Admin,SuperAdmin")]
public class NodesController : ControllerBase
{
    private readonly INodeService _nodeService;

    public NodesController(INodeService nodeService)
    {
        _nodeService = nodeService;
    }

    /// <summary>
    /// Get all nodes
    /// </summary>
    [HttpGet]
    [ProducesResponseType(typeof(IEnumerable<NodeDto>), 200)]
    public async Task<IActionResult> GetNodes([FromQuery] int? page = null, [FromQuery] int? pageSize = null)
    {
        var (p, ps) = Pagination.Resolve(page, pageSize);
        var result = await _nodeService.GetAllNodesAsync(p, ps);

        Response.ApplyPaginationHeaders(result);
        return Ok(result.Items);
    }

    /// <summary>
    /// Get node by ID
    /// </summary>
    [HttpGet("{id:guid}")]
    [ProducesResponseType(typeof(NodeDto), 200)]
    [ProducesResponseType(404)]
    public async Task<IActionResult> GetNode(Guid id)
    {
        var node = await _nodeService.GetNodeByIdAsync(id);
        if (node == null) return NotFound();

        return Ok(node);
    }

    [HttpGet("{id:guid}/cpu-cores")]
    public async Task<IActionResult> GetCpuCores(Guid id, [FromServices] ServerPanel.API.Data.PanelDbContext db,
        [FromServices] ServerPanel.API.Security.DockerEnrollment enrollment, CancellationToken token)
    {
        var node = await db.Nodes.FindAsync(new object[] { id }, token);
        if (node is null) return NotFound();
        return Ok(enrollment.RequireNode(node.DockerEndpoint).AllowedCpuCores.Where(core => core is >= 0 and <= 4095).Distinct().Order());
    }

    /// <summary>
    /// The node's real hardware (CPU model, cores, memory, load, free disk) next to what is reserved on it.
    /// </summary>
    [HttpGet("{id:guid}/hardware")]
    public async Task<IActionResult> GetHardware(Guid id, [FromServices] ServerPanel.API.Data.PanelDbContext db,
        [FromServices] ServerPanel.API.Services.NodeFileClient files, [FromServices] ServerPanel.API.Security.DockerEnrollment enrollment,
        CancellationToken token)
    {
        Response.Headers.CacheControl = "no-store";
        var node = await db.Nodes.AsNoTracking().SingleOrDefaultAsync(item => item.Id == id, token);
        if (node is null) return NotFound();
        var reserved = await db.Servers.AsNoTracking().Where(server => server.NodeId == id)
            .GroupBy(server => 1)
            .Select(group => new { Memory = group.Sum(server => (long)server.MemoryLimit), Disk = group.Sum(server => (long)server.DiskLimit),
                Cpu = group.Sum(server => (long)server.CpuLimit), Count = group.Count() })
            .SingleOrDefaultAsync(token);

        var agent = await files.GetHardwareAsync(id, token);
        ServerPanel.API.DTOs.NodeConnectionTestResult? docker = null;
        try { docker = await _nodeService.TestNodeConnectionAsync(node.DockerEndpoint); }
        catch (Exception error) when (error is InvalidOperationException or ValidationException) { }
        if (docker is { Success: false }) docker = null;

        var disk = agent?.Disks.Count > 0 ? agent.Disks.OrderBy(item => item.TotalBytes).First() : null;
        return Ok(new NodeHardwareDto(id, agent is not null, agent?.SampledAt ?? DateTime.UtcNow, agent?.CpuModel,
            agent?.LogicalCores ?? docker?.LogicalCpuCount, agent?.PhysicalCores, agent?.Sockets, agent?.CpuMhz,
            agent?.MemoryTotalBytes ?? docker?.MemoryTotal, agent?.MemoryAvailableBytes,
            agent is null ? null : agent.Disks.Sum(item => item.TotalBytes), agent is null ? null : agent.Disks.Sum(item => item.FreeBytes),
            agent?.Load?[0], agent?.Load?[1], agent?.Load?[2], agent?.OperatingSystem ?? docker?.OperatingSystem, agent?.Kernel,
            docker?.DockerVersion, docker?.ContainerCount, reserved?.Memory ?? 0, reserved?.Disk ?? 0, reserved?.Cpu ?? 0, reserved?.Count ?? 0));
    }

    /// <summary>
    /// Get the daemon token for a node (SuperAdmin only).
    /// </summary>
    [HttpGet("{id:guid}/token")]
    [Authorize(Roles = "SuperAdmin")]
    [ProducesResponseType(200)]
    [ProducesResponseType(404)]
    public IActionResult GetNodeToken(Guid id) => StatusCode(410,
        new { message = "Legacy daemon tokens are retired. Node trust is managed with operator-enrolled mTLS certificates." });

    /// <summary>
    /// Create a new node
    /// </summary>
    [HttpPost]
    [ProducesResponseType(typeof(NodeDto), 201)]
    [ProducesResponseType(400)]
    public async Task<IActionResult> CreateNode([FromBody] CreateNodeRequest request)
    {
        var node = await _nodeService.CreateNodeAsync(request);
        if (node is null) return BadRequest(new { message = "Node already exists." });
        return CreatedAtAction(nameof(GetNode), new { id = node.Id }, node);
    }

    /// <summary>
    /// Update node settings
    /// </summary>
    [HttpPut("{id:guid}")]
    [ProducesResponseType(typeof(NodeDto), 200)]
    [ProducesResponseType(404)]
    public async Task<IActionResult> UpdateNode(Guid id, [FromBody] UpdateNodeRequest request)
    {
        var node = await _nodeService.UpdateNodeAsync(id, request);
        if (node == null) return NotFound();

        return Ok(node);
    }

    /// <summary>
    /// Delete a node
    /// </summary>
    [HttpDelete("{id:guid}")]
    [ProducesResponseType(204)]
    [ProducesResponseType(400)]
    public async Task<IActionResult> DeleteNode(Guid id)
    {
        var success = await _nodeService.DeleteNodeAsync(id);
        if (!success)
        {
            return BadRequest(new { message = "Cannot delete node with existing servers" });
        }

        return NoContent();
    }

    /// <summary>
    /// Get node allocations
    /// </summary>
    [HttpGet("{id:guid}/allocations")]
    [ProducesResponseType(typeof(IEnumerable<AllocationDto>), 200)]
    public async Task<IActionResult> GetAllocations(Guid id, int? page = null, int? pageSize = null, [FromQuery] string? status = null)
    {
        var paging = ServerPanel.API.Common.Pagination.Resolve(page, pageSize);
        var allocations = await _nodeService.GetNodeAllocationsAsync(id, paging.Page, paging.PageSize, status);
        Response.ApplyPaginationHeaders(allocations);
        return Ok(allocations.Items);
    }

    /// <summary>
    /// Create allocations for a node
    /// </summary>
    [HttpPost("{id:guid}/allocations")]
    [ProducesResponseType(201)]
    [ProducesResponseType(400)]
    public async Task<IActionResult> CreateAllocations(Guid id, [FromBody] CreateAllocationBulkRequest request)
    {
        var createRequest = new CreateAllocationRequest(id, request.IpAddress, request.StartPort, request.EndPort, request.Alias);
        var success = await _nodeService.CreateAllocationsAsync(createRequest);

        if (!success)
        {
            return BadRequest(new { message = "Failed to create allocations" });
        }

        return Created("", new { message = "Allocations created successfully" });
    }

    /// <summary>
    /// Change the public address (IP or domain) players see for one port
    /// </summary>
    [HttpPut("allocations/{allocationId:guid}")]
    [ProducesResponseType(204)]
    [ProducesResponseType(404)]
    public async Task<IActionResult> UpdateAllocation(Guid allocationId, [FromBody] UpdateAllocationRequest request) =>
        await _nodeService.UpdateAllocationAliasAsync(allocationId, request.Alias) ? NoContent() : NotFound();

    /// <summary>
    /// Remove the free ports of a range (ports in use are kept)
    /// </summary>
    [HttpDelete("{id:guid}/allocations")]
    [ProducesResponseType(200)]
    public async Task<IActionResult> DeleteFreeAllocations(Guid id, [FromQuery] int start, [FromQuery] int end) =>
        Ok(new { removed = await _nodeService.DeleteFreeAllocationsAsync(id, start, end) });

    /// <summary>
    /// Delete an allocation
    /// </summary>
    [HttpDelete("allocations/{allocationId:guid}")]
    [ProducesResponseType(204)]
    [ProducesResponseType(400)]
    public async Task<IActionResult> DeleteAllocation(Guid allocationId)
    {
        var success = await _nodeService.DeleteAllocationAsync(allocationId);
        if (!success)
        {
            return BadRequest(new { message = "Cannot delete assigned allocation" });
        }

        return NoContent();
    }

    /// <summary>
    /// Test connection to a Docker endpoint
    /// </summary>
    [HttpPost("test-connection")]
    [ProducesResponseType(typeof(NodeConnectionTestResult), 200)]
    public async Task<IActionResult> TestConnection([FromBody] TestNodeConnectionRequest request)
    {
        var result = await _nodeService.TestNodeConnectionAsync(request.DockerEndpoint);
        return Ok(result);
    }

    /// <summary>
    /// Test connection to an existing node
    /// </summary>
    [HttpPost("{id:guid}/test-connection")]
    [ProducesResponseType(typeof(NodeConnectionTestResult), 200)]
    [ProducesResponseType(404)]
    public async Task<IActionResult> TestNodeConnection(Guid id)
    {
        var result = await _nodeService.TestNodeConnectionByIdAsync(id);
        if (result.Message == "Node not found")
        {
            return NotFound(new { message = "Node not found" });
        }
        return Ok(result);
    }

    /// <summary>
    /// Regenerate daemon token for a node
    /// </summary>
    [HttpPost("{id:guid}/regenerate-token")]
    [ProducesResponseType(200)]
    [ProducesResponseType(404)]
    public IActionResult RegenerateToken(Guid id) => StatusCode(410,
        new { message = "Rotate node certificates through operator enrollment." });
}
