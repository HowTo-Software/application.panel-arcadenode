using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using ServerPanel.API.Data;
using ServerPanel.API.DTOs;
using ServerPanel.API.Models;

namespace ServerPanel.API.Services.Assistant;

/// <summary>
/// Builds the data the assistant may see about one server: its game, version and mods, the limits, the
/// non-secret settings, and the panel tabs this particular user can open. Everything is redacted and bounded.
/// </summary>
public sealed class AssistantContextBuilder(PanelDbContext db, UmbrellaIndex umbrella)
{
    private const int MaximumVariables = 30;
    private const int MaximumListedMods = 60;

    private static readonly (string Id, string Label, ServerPermission Permission)[] Tabs =
    [
        ("console", "Console", ServerPermission.ConsoleRead),
        ("stats", "Estatísticas", ServerPermission.View),
        ("files", "Arquivos", ServerPermission.FileList | ServerPermission.FileRead),
        ("backups", "Backups", ServerPermission.BackupRead),
        ("schedules", "Agendamentos", ServerPermission.ScheduleRead),
        ("assistant", "Assistente", ServerPermission.Assistant),
        ("settings", "Configurações", ServerPermission.Rename),
        ("members", "Membros", ServerPermission.MemberRead),
    ];

    public async Task<string> BuildAsync(ServerDto server, ServerPermission? granted, string? section, string? reportedError,
        CancellationToken token, ZomboidLogRead? log = null)
    {
        var row = await db.Servers.AsNoTracking().Where(item => item.Id == server.Id)
            .Select(item => new { item.EnvironmentVariables, EggName = item.Egg != null ? item.Egg.Name : null })
            .SingleOrDefaultAsync(token);
        var environment = ParseEnvironment(row?.EnvironmentVariables);
        var game = AssistantGameDetector.Detect(server.DockerImage, row?.EggName, environment);

        var visible = environment
            .Where(pair => !AssistantRedactor.IsSensitiveName(pair.Key))
            .OrderBy(pair => pair.Key, StringComparer.Ordinal)
            .Take(MaximumVariables)
            .Select(pair => new { name = AssistantRedactor.Sanitize(pair.Key, 80), value = AssistantRedactor.Redact(pair.Value, 240) })
            .ToArray();

        var context = new
        {
            server_name = AssistantRedactor.Sanitize(server.Name, 100),
            game = game.Game,
            edition = game.Edition,
            version = game.Version,
            mod_loader_or_software = game.Loader,
            zomboid_server_name = game.ZomboidServerName,
            panel_status = server.Status.ToString(),
            node = AssistantRedactor.Sanitize(server.NodeName, 100),
            panel_section = AssistantRedactor.Sanitize(section, 80),
            resource_limits = new { memory_mib = server.MemoryLimit, disk_mib = server.DiskLimit, cpu_percent = server.CpuLimit },
            startup_command = server.StartupCommand is null ? null : AssistantRedactor.Redact(server.StartupCommand, 800),
            visible_settings = visible,
            mods = Mods(game, environment),
            reported_error = AssistantRedactor.Redact(reportedError, 2500),
            log_analysis = log?.Report is null ? null : new
            {
                source_file = AssistantRedactor.Sanitize(log.File, 120),
                covers_only_the_end_of_the_file = log.Partial,
                result = AssistantRedactor.Redact(ZomboidLogAnalyzer.ToPrompt(log.Report), 4000),
                umbrella_api_reference = umbrella.IsConfigured
                    ? AssistantRedactor.Redact(umbrella.Describe(ZomboidLogAnalyzer.SymbolsOf(log.Report)), 3000) : null,
            },
        };
        var capabilities = Tabs.Select(tab => new
        {
            id = tab.Id,
            label = tab.Label,
            available = tab.Permission == ServerPermission.View || (granted is { } allowed && (allowed & tab.Permission) != 0),
        });
        return JsonSerializer.Serialize(new { server_context = context, panel_capabilities = capabilities },
            new JsonSerializerOptions { Encoder = System.Text.Encodings.Web.JavaScriptEncoder.UnsafeRelaxedJsonEscaping });
    }

    private static object? Mods(AssistantGame game, IReadOnlyDictionary<string, string> environment)
    {
        if (game.Game != "project_zomboid") return null;
        var mods = Split(environment.GetValueOrDefault("MOD_IDS"));
        var workshop = Split(environment.GetValueOrDefault("WORKSHOP_IDS"));
        return new
        {
            mod_ids_total = mods.Length,
            mod_ids = mods.Take(MaximumListedMods),
            workshop_ids_total = workshop.Length,
            workshop_ids = workshop.Take(MaximumListedMods),
            note = "MOD_IDS are the mod folder names loaded by the game; WORKSHOP_IDS are Steam Workshop item numbers downloaded at startup.",
        };
    }

    private static string[] Split(string? value) =>
        (value ?? "").Split([';', ','], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries)
            .Select(item => AssistantRedactor.Sanitize(item, 80)).Where(item => item.Length > 0).Distinct(StringComparer.Ordinal).ToArray();

    private static Dictionary<string, string> ParseEnvironment(string? json)
    {
        try
        {
            return JsonSerializer.Deserialize<Dictionary<string, string>>(json ?? "{}")?
                .Where(pair => pair.Value is not null).ToDictionary(pair => pair.Key, pair => pair.Value) ?? [];
        }
        catch (JsonException)
        {
            return [];
        }
    }
}
