using System.Net.Sockets;
using System.Text.RegularExpressions;
using Dapper;
using Npgsql;

namespace Bytelog.Api.Setup;

/// <summary>The database the wizard is given.</summary>
/// <param name="SslMode">disable, prefer, require, verify-ca or verify-full.</param>
public sealed record DatabaseInput(string? Host, int? Port, string? Database, string? Username, string? Password, string? SslMode);

/// <summary>A database as the wizard shows it back (never the password).</summary>
public sealed record DatabaseInfo(string Host, int Port, string Database, string Username, string SslMode);

/// <summary>What the connection check found.</summary>
/// <param name="Contents">"empty", or "schemaOnly" for what a stopped install left (reused).</param>
public sealed record DatabaseCheckDto(string ServerVersion, string Contents);

public sealed class SetupProblem(string code, int status = StatusCodes.Status400BadRequest, string? field = null) : Exception(code)
{
    public string Code => Message;
    public int Status { get; } = status;
    public string? Field { get; } = field;
}

public static partial class SetupDatabase
{
    private static readonly Dictionary<string, SslMode> SslModes = new(StringComparer.Ordinal)
    {
        ["disable"] = SslMode.Disable, ["prefer"] = SslMode.Prefer, ["require"] = SslMode.Require,
        ["verify-ca"] = SslMode.VerifyCA, ["verify-full"] = SslMode.VerifyFull,
    };

    /// <summary>Field errors (code per field), or the connection string.</summary>
    public static (Dictionary<string, string[]> Errors, string? ConnectionString) Build(DatabaseInput? input)
    {
        var errors = new Dictionary<string, string[]>();
        var host = input?.Host?.Trim() ?? "";
        var port = input?.Port ?? 5432;
        var db = input?.Database?.Trim() ?? "";
        var user = input?.Username?.Trim() ?? "";
        var password = input?.Password ?? "";
        var ssl = input?.SslMode?.Trim().ToLowerInvariant() ?? "prefer";
        if (host.Length is 0 or > 253 || !HostPattern().IsMatch(host)) errors["host"] = ["setup.db_host"];
        if (port is < 1 or > 65535) errors["port"] = ["setup.db_port"];
        if (db.Length is 0 or > 63 || db.Any(char.IsControl)) errors["database"] = ["setup.db_name"];
        if (user.Length is 0 or > 63 || user.Any(char.IsControl)) errors["username"] = ["setup.db_user"];
        if (password.Length > 1024 || password.Any(c => c == '\0')) errors["password"] = ["setup.db_password"];
        if (!SslModes.TryGetValue(ssl, out var mode)) errors["sslMode"] = ["setup.db_ssl_mode"];
        if (errors.Count > 0) return (errors, null);
        var cs = new NpgsqlConnectionStringBuilder
        {
            Host = host, Port = port, Database = db, Username = user, Password = password, SslMode = mode,
        };
        return (errors, cs.ConnectionString);
    }

    /// <summary>Host, port, database and user of a connection string, for showing.</summary>
    public static DatabaseInfo Describe(string cs)
    {
        var b = new NpgsqlConnectionStringBuilder(cs);
        var ssl = SslModes.FirstOrDefault(kv => kv.Value == b.SslMode).Key ?? b.SslMode.ToString().ToLowerInvariant();
        return new DatabaseInfo(b.Host ?? "", b.Port, b.Database ?? "", b.Username ?? "", ssl);
    }

    /// <summary>
    /// Connects, and checks the database can take bytelog: empty (or what a stopped install left), and the
    /// user may create tables in it. Throws <see cref="SetupProblem"/> with what went wrong.
    /// </summary>
    public static async Task<DatabaseCheckDto> CheckAsync(string cs, CancellationToken ct)
    {
        try
        {
            await using var conn = new NpgsqlConnection(InstallProbe.WithTimeout(cs, 8));
            await conn.OpenAsync(ct);
            var contents = await InstallProbe.InspectAsync(conn, null);
            if (contents is DatabaseContents.NotEmpty or DatabaseContents.Installed) throw new SetupProblem("setup.db_not_empty", StatusCodes.Status409Conflict);
            if (!await conn.ExecuteScalarAsync<bool>("SELECT has_schema_privilege('public', 'CREATE')"))
                throw new SetupProblem("setup.db_no_create", StatusCodes.Status409Conflict);
            var version = await conn.ExecuteScalarAsync<string>("SHOW server_version") ?? "";
            return new DatabaseCheckDto(version.Split(' ')[0], contents == DatabaseContents.Empty ? "empty" : "schemaOnly");
        }
        catch (PostgresException e) when (e.SqlState is PostgresErrorCodes.InvalidPassword or PostgresErrorCodes.InvalidAuthorizationSpecification)
        {
            throw new SetupProblem("setup.db_auth", StatusCodes.Status422UnprocessableEntity);
        }
        catch (PostgresException e) when (e.SqlState == PostgresErrorCodes.InvalidCatalogName)
        {
            throw new SetupProblem("setup.db_missing", StatusCodes.Status422UnprocessableEntity);
        }
        catch (PostgresException e) when (e.SqlState == PostgresErrorCodes.InsufficientPrivilege)
        {
            throw new SetupProblem("setup.db_no_access", StatusCodes.Status422UnprocessableEntity);
        }
        catch (Exception e) when (IsUnreachable(e))
        {
            throw new SetupProblem("setup.db_unreachable", StatusCodes.Status422UnprocessableEntity);
        }
        catch (NpgsqlException e) when (e.InnerException is System.Security.Authentication.AuthenticationException || e.Message.Contains("SSL", StringComparison.OrdinalIgnoreCase))
        {
            throw new SetupProblem("setup.db_ssl", StatusCodes.Status422UnprocessableEntity);
        }
        catch (NpgsqlException e)
        {
            throw new SetupProblem($"setup.db_failed|{e.Message.Replace('|', '/')}", StatusCodes.Status422UnprocessableEntity);
        }
    }

    private static bool IsUnreachable(Exception e) => e switch
    {
        SocketException or TimeoutException => true,
        NpgsqlException { InnerException: { } inner } => IsUnreachable(inner),
        System.IO.IOException { InnerException: { } inner } => IsUnreachable(inner),
        _ => false,
    };

    [GeneratedRegex(@"^[A-Za-z0-9._\-:\[\]/]+$")]
    private static partial Regex HostPattern();
}
