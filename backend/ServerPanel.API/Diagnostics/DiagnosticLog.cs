using System.Collections.Concurrent;
using System.Runtime.CompilerServices;
using Microsoft.Data.SqlClient;
using Npgsql;

namespace ServerPanel.API.Diagnostics;

public static class DiagnosticLog
{
    public const string ContextKey = "ArcadeNode.DiagnosticCode";

    public static T Mark<T>(T exception, DiagnosticPoint point) where T : Exception
    {
        if (Find(exception) is null) exception.Data[ContextKey] = point.Code;
        return exception;
    }

    public static DiagnosticPoint? Find(Exception exception)
    {
        for (var depth = 0; depth < 8; depth++)
        {
            if (exception.Data[ContextKey] is string code && DiagnosticPoints.All.FirstOrDefault(p => p.Code == code) is { } point) return point;
            if (exception.InnerException is null) break;
            exception = exception.InnerException;
        }
        return null;
    }

    // Never pass the exception object, message, bodies, credentials or arbitrary URLs
    // to ILogger. Providers may serialize them. Only fixed messages and safe metadata.
    // A flood of the same failure (a node that is down, a bad request repeated) must not fill the disk with identical lines.
    // Each place may write this many lines per minute; the first suppressed one says so, the rest are dropped.
    public const int MaximumLinesPerMinute = 30;
    private const int MaximumTrackedPlaces = 2000;
    private static readonly ConcurrentDictionary<string, (long Minute, int Count)> Recent = new(StringComparer.Ordinal);

    public static bool ShouldWrite(string place, long minute, out bool announceSuppression)
    {
        announceSuppression = false;
        if (Recent.Count > MaximumTrackedPlaces) Recent.Clear();
        var state = Recent.AddOrUpdate(place, (minute, 1), (_, current) => current.Minute == minute ? (minute, current.Count + 1) : (minute, 1));
        if (state.Count <= MaximumLinesPerMinute) return true;
        announceSuppression = state.Count == MaximumLinesPerMinute + 1;
        return false;
    }

    public static void Write(ILogger logger, DiagnosticPoint point, Exception? exception = null,
        Guid? serverId = null, Guid? nodeId = null, LogLevel? level = null,
        [CallerMemberName] string member = "", [CallerFilePath] string file = "", [CallerLineNumber] int line = 0)
    {
        if (!ShouldWrite($"{point.Code}:{Path.GetFileName(file)}:{line}", Environment.TickCount64 / 60_000, out var announce))
        {
            if (announce) logger.LogWarning("[{DiagnosticCode}] Mais de {Limit} ocorrências por minuto neste ponto; as seguintes foram omitidas / More than {Limit} occurrences per minute here; the following were omitted.", point.Code, MaximumLinesPerMinute, MaximumLinesPerMinute);
            return;
        }
        var root = exception;
        for (var depth = 0; depth < 7 && root?.InnerException is not null; depth++) root = root.InnerException;
        logger.Log(level ?? point.Level, new EventId(point.Number, point.Code),
            "[{DiagnosticCode}] {Portuguese} / {English}. Source={Source}:{Line} Member={Member} ServerId={ServerId} NodeId={NodeId} ErrorType={ErrorType} RootErrorType={RootErrorType} SqlNumber={SqlNumber} SqlState={SqlState} DockerStatus={DockerStatus} SocketError={SocketError}",
            point.Code, point.Portuguese, point.English, Path.GetFileName(file), line, member,
            serverId, nodeId, exception?.GetType().Name, root?.GetType().Name, (root as SqlException)?.Number, (root as PostgresException)?.SqlState,
            (root as Docker.DotNet.DockerApiException)?.StatusCode, (root as System.Net.Sockets.SocketException)?.SocketErrorCode);
    }

    public static async Task<T> RunAsync<T>(ILogger logger, DiagnosticPoint point, Func<Task<T>> action,
        Guid? serverId = null, Guid? nodeId = null,
        [CallerMemberName] string member = "", [CallerFilePath] string file = "", [CallerLineNumber] int line = 0)
    {
        logger.LogDebug(new EventId(point.Number, point.Code), "[{DiagnosticCode}] Iniciou etapa / Stage started. Source={Source}:{Line} Member={Member} ServerId={ServerId} NodeId={NodeId}",
            point.Code, Path.GetFileName(file), line, member, serverId, nodeId);
        try
        {
            var result = await action();
            if (result is bool success && !success) Write(logger, point, serverId: serverId, nodeId: nodeId, level: LogLevel.Warning, member: member, file: file, line: line);
            logger.LogDebug(new EventId(point.Number, point.Code), "[{DiagnosticCode}] Concluiu etapa / Stage completed. ServerId={ServerId} NodeId={NodeId}", point.Code, serverId, nodeId);
            return result;
        }
        catch (Exception exception)
        {
            Mark(exception, point);
            Write(logger, Find(exception) ?? point, exception, serverId, nodeId, member: member, file: file, line: line);
            throw;
        }
    }

    public static T Run<T>(ILogger logger, DiagnosticPoint point, Func<T> action,
        [CallerMemberName] string member = "", [CallerFilePath] string file = "", [CallerLineNumber] int line = 0)
    {
        try { return action(); }
        catch (Exception exception)
        {
            Mark(exception, point);
            Write(logger, Find(exception) ?? point, exception, member: member, file: file, line: line);
            throw;
        }
    }

    public static Task RunAsync(ILogger logger, DiagnosticPoint point, Func<Task> action,
        Guid? serverId = null, Guid? nodeId = null,
        [CallerMemberName] string member = "", [CallerFilePath] string file = "", [CallerLineNumber] int line = 0) =>
        RunAsync(logger, point, async () => { await action(); return true; }, serverId, nodeId, member, file, line);

    public static DiagnosticPoint ForStatus(int status) => status switch
    {
        401 => DiagnosticPoints.Session, 403 => DiagnosticPoints.AccessDenied, 404 => DiagnosticPoints.NotFound,
        429 => DiagnosticPoints.RateLimited, 502 or 503 or 504 => DiagnosticPoints.Unavailable,
        >= 500 => DiagnosticPoints.Unexpected, _ => DiagnosticPoints.Validation
    };
}
