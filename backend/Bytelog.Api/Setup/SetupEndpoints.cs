using System.Text.Json;
using Bytelog.Api.Security;
using Dapper;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.Extensions.Options;
using Microsoft.Net.Http.Headers;
using Npgsql;

namespace Bytelog.Api.Setup;

/// <param name="DatabaseConfigured">The server's configuration names the database: the wizard shows it instead of asking.</param>
public sealed record SetupStatusDto(bool DatabaseConfigured, DatabaseInfo? Database);

public sealed record AdminInput(string? Username, string? Email, string? Password, string? DisplayName);

/// <param name="Database">Only when the server's configuration names none.</param>
public sealed record InstallInput(bool LicenseAccepted, DatabaseInput? Database, AdminInput? Admin, string? SiteName);

public sealed record InstallResultDto(string Username, string SiteName);

public sealed record RestoreResultDto(string SiteName, IReadOnlyList<string> Admins, DateTimeOffset CreatedAt, int Files);

/// <summary>What one setup request may do.</summary>
public enum SetupGate
{
    Open,
    /// <summary>Installed (here or elsewhere): the wizard does not exist.</summary>
    NotFound,
    /// <summary>No token, or not this server's.</summary>
    Forbidden,
    /// <summary>The configured database cannot be asked right now.</summary>
    Unavailable,
}

/// <summary>The setup host's state: whether it has installed the site, and one install at a time.</summary>
public sealed class SetupState
{
    public bool Installed { get; private set; }
    public SemaphoreSlim Gate { get; } = new(1, 1);

    public void MarkInstalled()
    {
        Installed = true;
        SetupToken.Process.Spend();
    }
}

/// <summary>
/// /api/setup/*: the wizard's API. Served only by the setup host, which runs only while the site is not
/// installed; every request asks again (the database, the settings file) and answers 404 — the same 404
/// as any unknown address — as soon as the site is installed, here or by another server. Every request
/// but the status and the license needs the setup token (header <see cref="TokenHeader"/>).
/// </summary>
public static class SetupEndpoints
{
    public const string TokenHeader = "X-Bytelog-Setup-Token";
    private const int MaxField = 64 * 1024;

    /// <summary>The decision for one request; nothing in it is remembered between requests.</summary>
    public static SetupGate Decide(InstallState state, bool installedHere, bool needsToken, bool tokenOk) =>
        installedHere || state == InstallState.Installed ? SetupGate.NotFound
        : state == InstallState.Unreachable ? SetupGate.Unavailable
        : needsToken && !tokenOk ? SetupGate.Forbidden
        : SetupGate.Open;

    public static void Map(WebApplication app)
    {
        var g = app.MapGroup("/api/setup").RequireRateLimiting("setup");
        g.MapGet("/status", (HttpContext ctx, InstallProbe probe, IConfiguration config) =>
        {
            var cs = InstallProbe.ConfiguredConnectionString(config);
            // Where the database is (host, name, user) is for whoever holds the setup token, not for any visitor.
            var tokenOk = SetupToken.Process.Matches(ctx.Request.Headers[TokenHeader].ToString());
            return Results.Ok(new SetupStatusDto(cs is not null, cs is null || !tokenOk ? null : SetupDatabase.Describe(cs)));
        }).AddEndpointFilter(Guard(needsToken: false))
            // The web server asks this on every page request, all from its own address: counting it would
            // soon turn the wizard (and the site's pages before installation) away. It reads and changes nothing.
            .DisableRateLimiting();
        g.MapGet("/license", () => Results.Text(License.Value, "text/plain; charset=utf-8")).AddEndpointFilter(Guard(needsToken: false));
        g.MapPost("/check", () => Results.NoContent()).AddEndpointFilter(Guard(needsToken: true));
        g.MapPost("/database", CheckDatabase).AddEndpointFilter(Guard(needsToken: true));
        g.MapPost("/install", Install).AddEndpointFilter(Guard(needsToken: true));
        g.MapPost("/restore", Restore).AddEndpointFilter(Guard(needsToken: true)).DisableAntiforgery();
    }

    private static readonly Lazy<string> License = new(() =>
    {
        using var s = typeof(SetupEndpoints).Assembly.GetManifestResourceStream("Bytelog.Api.LICENSE");
        return s is null ? "" : new StreamReader(s).ReadToEnd();
    });

    private static Func<EndpointFilterInvocationContext, EndpointFilterDelegate, ValueTask<object?>> Guard(bool needsToken) => async (fc, next) =>
    {
        var ctx = fc.HttpContext;
        var sp = ctx.RequestServices;
        var state = sp.GetRequiredService<SetupState>();
        var probe = sp.GetRequiredService<InstallProbe>();
        var installed = await probe.StateAsync(ctx.RequestAborted);
        var tokenOk = SetupToken.Process.Matches(ctx.Request.Headers[TokenHeader].ToString());
        switch (Decide(installed, state.Installed, needsToken, tokenOk))
        {
            case SetupGate.NotFound:
                if (installed == InstallState.Installed && !state.Installed) HandOver(ctx, state);
                return Results.NotFound();
            case SetupGate.Unavailable:
                return Results.Problem("setup.db_unreachable", statusCode: StatusCodes.Status503ServiceUnavailable);
            case SetupGate.Forbidden:
                return Results.Problem("setup.token_invalid", statusCode: StatusCodes.Status403Forbidden);
        }
        try
        {
            return await next(fc);
        }
        catch (SetupProblem p) when (p.Field is { } field)
        {
            return Results.ValidationProblem(new Dictionary<string, string[]> { [field] = [p.Code] });
        }
        catch (SetupProblem p)
        {
            return Results.Problem(p.Code, statusCode: p.Status);
        }
        catch (Maintenance.BackupException b)
        {
            return Results.Problem(b.Code, statusCode: b.Code == "setup.db_not_empty" ? StatusCodes.Status409Conflict : StatusCodes.Status400BadRequest);
        }
    };

    /// <summary>The site was installed by someone else: this host steps aside for the site itself.</summary>
    private static void HandOver(HttpContext ctx, SetupState state)
    {
        state.MarkInstalled();
        var life = ctx.RequestServices.GetRequiredService<IHostApplicationLifetime>();
        ctx.Response.OnCompleted(() => { life.StopApplication(); return Task.CompletedTask; });
    }

    /// <summary>The database to install into: the configured one, or the one the wizard was given.</summary>
    private static string Target(IConfiguration config, DatabaseInput? input)
    {
        if (InstallProbe.ConfiguredConnectionString(config) is { } configured) return configured;
        var (errors, cs) = SetupDatabase.Build(input);
        if (cs is null) throw new SetupProblem(errors.First().Value[0], field: errors.First().Key);
        return cs;
    }

    private static async Task<IResult> CheckDatabase(DatabaseInput? input, IConfiguration config, CancellationToken ct)
    {
        if (InstallProbe.ConfiguredConnectionString(config) is null)
        {
            var (errors, _) = SetupDatabase.Build(input);
            if (errors.Count > 0) return Results.ValidationProblem(errors);
        }
        return Results.Ok(await SetupDatabase.CheckAsync(Target(config, input), ct));
    }

    // ---- new install ----------------------------------------------------------------------------------

    private static async Task<IResult> Install(
        InstallInput input, HttpContext ctx, SetupState state, IConfiguration config, IHostEnvironment env, IPasswordHasher hasher,
        IOptions<Auth.AuthOptions> auth, IOptions<Entries.BlogOptions> blog, IOptions<Admin.VisitOptions> visits, ILoggerFactory loggers)
    {
        var log = loggers.CreateLogger("Bytelog.Setup");
        var errors = new Dictionary<string, string[]>();
        if (!input.LicenseAccepted) errors["license"] = ["setup.license"];
        var a = input.Admin;
        var username = a?.Username?.Trim() ?? "";
        var email = a?.Email?.Trim() ?? "";
        var password = a?.Password ?? "";
        var displayName = Text.PlainText.Normalize(a?.DisplayName, singleLine: true);
        var siteName = Text.PlainText.Normalize(input.SiteName, singleLine: true);
        if (!Auth.AuthEndpoints.IsValidUsername(username)) errors["username"] = ["auth.username_format|3|32"];
        if (!Mail.EmailVerification.IsValidAddress(email)) errors["email"] = [email.Length == 0 ? "email.required" : "email.invalid"];
        if (password.Length is < Auth.AuthEndpoints.MinPasswordLength or > Auth.AuthEndpoints.MaxPasswordLength)
            errors["password"] = [$"auth.password_length|{Auth.AuthEndpoints.MinPasswordLength}|{Auth.AuthEndpoints.MaxPasswordLength}"];
        if (Text.PlainText.Length(displayName) > Users.ProfileEndpoints.MaxDisplayNameLength)
            errors["displayName"] = [$"profile.name_too_long|{Users.ProfileEndpoints.MaxDisplayNameLength}"];
        if (siteName.Length == 0 || Text.PlainText.Length(siteName) > Settings.SiteEndpoints.MaxNameLength)
            errors["siteName"] = [$"site.name|{Settings.SiteEndpoints.MaxNameLength}"];
        var fromConfig = InstallProbe.ConfiguredConnectionString(config) is not null;
        if (!fromConfig)
            foreach (var (k, v) in SetupDatabase.Build(input.Database).Errors) errors[k] = v;
        if (errors.Count > 0) return Results.ValidationProblem(errors);

        await state.Gate.WaitAsync(ctx.RequestAborted);
        try
        {
            // Asked again under the lock: another request may have installed it meanwhile.
            var probe = ctx.RequestServices.GetRequiredService<InstallProbe>();
            if (state.Installed || await probe.StateAsync(ctx.RequestAborted) == InstallState.Installed) return Results.NotFound();
            var cs = Target(config, input.Database);
            await SetupDatabase.CheckAsync(cs, ctx.RequestAborted);

            // A new site gets a new key for its sealed settings.
            if (SecretBox.KeyPathOf(config, env) is { } keyPath)
                SecretBox.WriteKeyFile(keyPath, System.Security.Cryptography.RandomNumberGenerator.GetBytes(32));

            var full = new NpgsqlConnectionStringBuilder(cs) { CommandTimeout = 0 }.ConnectionString;
            await using (var ds = NpgsqlDataSource.Create(full))
                await new Data.DatabaseMigrator(ds, loggers.CreateLogger<Data.DatabaseMigrator>()).MigrateAsync(ctx.RequestAborted);

            var settingsPath = DatabaseConfigFile.PathOf(config, env);
            await using var conn = new NpgsqlConnection(full);
            await conn.OpenAsync(ctx.RequestAborted);
            await using var tx = await conn.BeginTransactionAsync(ctx.RequestAborted);
            await conn.ExecuteAsync("SELECT pg_advisory_xact_lock(hashtext('bytelog:users:create'))", transaction: tx);
            if (await InstallProbe.InspectAsync(conn, tx) != DatabaseContents.SchemaOnly) return Results.NotFound();
            var userId = await conn.ExecuteScalarAsync<long>("""
                INSERT INTO users (username, password_hash, is_admin, email, email_verified_at, display_name)
                VALUES (@username, @hash, true, @email, now(), @displayName)
                RETURNING id
                """, new { username, hash = hasher.Hash(password), email, displayName = displayName.Length == 0 ? null : displayName }, tx);
            var site = new Settings.SiteConfig(siteName, "", null, auth.Value.AllowRegistration,
                blog.Value.OnlyAdminsCanPost ? Settings.SiteConfig.AdminsPost : Settings.SiteConfig.MembersPost, visits.Value.RetentionDays);
            await conn.ExecuteAsync("""
                INSERT INTO site_settings (key, value) VALUES ('site', @json::jsonb)
                ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = now()
                """, new { json = JsonSerializer.Serialize(site, new JsonSerializerOptions(JsonSerializerDefaults.Web)) }, tx);
            await Admin.AdminEvents.AddAsync(conn, tx, Admin.AdminEvents.Install, userId, Http.RequestMeta.From(ctx), new { siteName });
            if (!fromConfig) DatabaseConfigFile.Write(settingsPath, cs);
            try
            {
                await tx.CommitAsync(ctx.RequestAborted);
            }
            catch
            {
                if (!fromConfig) DatabaseConfigFile.Delete(settingsPath);
                throw;
            }
            log.LogWarning("bytelog installed: admin {Username}, site {Site}", username, siteName);
            Finish(ctx, state);
            return Results.Ok(new InstallResultDto(username, siteName));
        }
        finally
        {
            state.Gate.Release();
        }
    }

    // ---- install from a backup ------------------------------------------------------------------------

    /// <summary>
    /// multipart/form-data, fields before the file: licenseAccepted, database (JSON, when not configured),
    /// password, then file. The file is streamed into the restore, never held whole.
    /// </summary>
    private static async Task<IResult> Restore(
        HttpContext ctx, SetupState state, IConfiguration config, IHostEnvironment env, Maintenance.BackupRestorer restorer, ILoggerFactory loggers)
    {
        var log = loggers.CreateLogger("Bytelog.Setup");
        if (ctx.Features.Get<IHttpMaxRequestBodySizeFeature>() is { IsReadOnly: false } limit) limit.MaxRequestBodySize = null;
        if (!MediaTypeHeaderValue.TryParse(ctx.Request.ContentType, out var type) || !type.MediaType.Equals("multipart/form-data", StringComparison.OrdinalIgnoreCase)
            || HeaderUtilities.RemoveQuotes(type.Boundary).Value is not { Length: > 0 } boundary)
            return Results.Problem("setup.restore_form", statusCode: StatusCodes.Status400BadRequest);

        var reader = new MultipartReader(boundary, ctx.Request.Body) { BodyLengthLimit = null };
        var fields = new Dictionary<string, string>(StringComparer.Ordinal);
        MultipartSection? section;
        while ((section = await reader.ReadNextSectionAsync(ctx.RequestAborted)) is not null)
        {
            if (!ContentDispositionHeaderValue.TryParse(section.ContentDisposition, out var cd)) continue;
            var name = HeaderUtilities.RemoveQuotes(cd.Name).Value ?? "";
            if (name == "file") break;
            using var sr = new StreamReader(section.Body);
            var buf = new char[MaxField + 1];
            var n = await sr.ReadBlockAsync(buf, ctx.RequestAborted);
            if (n > MaxField) return Results.Problem("setup.restore_form", statusCode: StatusCodes.Status400BadRequest);
            fields[name] = new string(buf, 0, n);
        }
        if (section is null) return Results.ValidationProblem(new Dictionary<string, string[]> { ["file"] = ["setup.backup_required"] });

        var errors = new Dictionary<string, string[]>();
        if (fields.GetValueOrDefault("licenseAccepted") != "true") errors["license"] = ["setup.license"];
        var password = fields.GetValueOrDefault("password") ?? "";
        if (password.Length is 0 or > Maintenance.BackupFormat.MaxPasswordLength) errors["password"] = ["setup.backup_password"];
        DatabaseInput? db = null;
        var fromConfig = InstallProbe.ConfiguredConnectionString(config) is not null;
        if (!fromConfig)
        {
            try { db = JsonSerializer.Deserialize<DatabaseInput>(fields.GetValueOrDefault("database") ?? "null", new JsonSerializerOptions(JsonSerializerDefaults.Web)); }
            catch (JsonException) { db = null; }
            foreach (var (k, v) in SetupDatabase.Build(db).Errors) errors[k] = v;
        }
        if (errors.Count > 0) return Results.ValidationProblem(errors);

        await state.Gate.WaitAsync(ctx.RequestAborted);
        try
        {
            var probe = ctx.RequestServices.GetRequiredService<InstallProbe>();
            if (state.Installed || await probe.StateAsync(ctx.RequestAborted) == InstallState.Installed) return Results.NotFound();
            var cs = Target(config, db);
            await SetupDatabase.CheckAsync(cs, ctx.RequestAborted);
            var filesOptions = config.GetSection(Files.FileStorageOptions.Section).Get<Files.FileStorageOptions>() ?? new Files.FileStorageOptions();
            var filesRoot = Files.FileStorage.RootOf(filesOptions, env);
            var target = new Maintenance.RestoreTarget(cs, filesRoot, Settings.SiteIconStore.RootOf(config, env), SecretBox.KeyPathOf(config, env),
                Path.GetDirectoryName(filesRoot)!);
            var settingsPath = DatabaseConfigFile.PathOf(config, env);
            Maintenance.RestoreResult result;
            try
            {
                result = await restorer.RestoreAsync(section.Body, password, target, Http.RequestMeta.From(ctx),
                    () => { if (!fromConfig) DatabaseConfigFile.Write(settingsPath, cs); return Task.CompletedTask; }, ctx.RequestAborted);
            }
            catch
            {
                if (!fromConfig && await probe.StateAsync(CancellationToken.None) != InstallState.Installed) DatabaseConfigFile.Delete(settingsPath);
                throw;
            }
            log.LogWarning("bytelog installed from a backup of {Site} ({CreatedAt})", result.SiteName, result.CreatedAt);
            Finish(ctx, state);
            return Results.Ok(new RestoreResultDto(result.SiteName, result.Admins, result.CreatedAt, result.Files));
        }
        finally
        {
            state.Gate.Release();
        }
    }

    /// <summary>Installed: the token is spent, and once this answer is out the site itself takes over.</summary>
    private static void Finish(HttpContext ctx, SetupState state)
    {
        state.MarkInstalled();
        var life = ctx.RequestServices.GetRequiredService<IHostApplicationLifetime>();
        ctx.Response.OnCompleted(() => { life.StopApplication(); return Task.CompletedTask; });
    }
}
