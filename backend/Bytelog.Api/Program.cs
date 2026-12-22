using System.Threading.RateLimiting;
using Bytelog.Api.Auth;
using Bytelog.Api.Csp;
using Bytelog.Api.Data;
using Bytelog.Api.Entries;
using Bytelog.Api.Files;
using Bytelog.Api.Http;
using Bytelog.Api.Maintenance;
using Bytelog.Api.Revisions;
using Bytelog.Api.Security;
using Dapper;
using Microsoft.AspNetCore.Authentication.Cookies;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.Http.Features;
using Npgsql;
using StackExchange.Redis;


// Not installed yet: only the setup wizard runs, until it has installed the site (Setup/SetupHost.cs).
site:
if (!await Bytelog.Api.Setup.SetupHost.RunUntilInstalledAsync(args)) return;

var builder = WebApplication.CreateBuilder(args);
var config = builder.Configuration;

// ---- options -------------------------------------------------------------------------------
builder.Services.Configure<Argon2idOptions>(config.GetSection(Argon2idOptions.Section));
builder.Services.Configure<LoginThrottleOptions>(config.GetSection(LoginThrottleOptions.Section));
builder.Services.Configure<AuthOptions>(config.GetSection(AuthOptions.Section));
builder.Services.Configure<BlogOptions>(config.GetSection(BlogOptions.Section));
builder.Services.Configure<FileStorageOptions>(config.GetSection(FileStorageOptions.Section));
builder.Services.Configure<ImageOptions>(config.GetSection(ImageOptions.Section));

// ---- data ----------------------------------------------------------------------------------
DefaultTypeMap.MatchNamesWithUnderscores = true;
builder.Services.AddSingleton(_ => NpgsqlDataSource.Create(
    new Bytelog.Api.Setup.InstallProbe(config, builder.Environment).ConnectionString() // configuration, else the wizard's file
        ?? throw new InvalidOperationException("ConnectionStrings:Bytelog is not set.")));
builder.Services.AddSingleton<DatabaseMigrator>();
builder.Services.AddSingleton<UserRepository>();
builder.Services.AddSingleton<EntryRepository>();
builder.Services.AddSingleton<FileRepository>();
builder.Services.AddSingleton<CategoryRepository>();
builder.Services.AddSingleton<Bytelog.Api.Revisions.RevisionRepository>();
builder.Services.AddSingleton<Bytelog.Api.Drafts.DraftRepository>();
builder.Services.AddSingleton<Bytelog.Api.Users.ProfileRepository>();
builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddSingleton<Bytelog.Api.Settings.SiteSettingsService>();
builder.Services.AddSingleton<Bytelog.Api.Settings.SiteIconStore>(); // site icon files (storage/site-icon)
builder.Services.AddSingleton(sp => Bytelog.Api.Security.SecretBox.FromConfiguration(config, builder.Environment));
builder.Services.AddSingleton<OAuthCredentialStore>();
builder.Services.AddSingleton<IdentityRepository>();
builder.Services.AddSingleton<LinkTickets>();
builder.Services.AddMemoryCache();
builder.Services.AddSingleton<SessionStore>();
builder.Services.AddSingleton<LoginEvents>();
builder.Services.AddSingleton<TwoFactorService>();
builder.Services.AddSingleton<TwoFactorTickets>();
builder.Services.AddSingleton<PasskeyService>();
builder.Services.Configure<Bytelog.Api.Http.GeoIpOptions>(config.GetSection(Bytelog.Api.Http.GeoIpOptions.Section));
builder.Services.AddSingleton<Bytelog.Api.Http.GeoIp>();
builder.Services.AddSingleton<Bytelog.Api.Mail.Mailer>();
builder.Services.AddSingleton<Bytelog.Api.Mail.EmailVerification>();
builder.Services.Configure<Bytelog.Api.Admin.VisitOptions>(config.GetSection(Bytelog.Api.Admin.VisitOptions.Section));
builder.Services.Configure<Bytelog.Api.Admin.StatsOptions>(config.GetSection(Bytelog.Api.Admin.StatsOptions.Section));
builder.Services.AddSingleton<Bytelog.Api.Admin.VisitHasher>();
builder.Services.AddHostedService<Bytelog.Api.Admin.VisitRetentionService>();
builder.Services.AddSingleton<EntryService>();
builder.Services.AddSingleton<AccessProofLimiter>(); // wrong access proofs of protected posts, per client
builder.Services.AddSingleton<Bytelog.Api.Translation.TranslationQueue>();
builder.Services.AddSingleton<Bytelog.Api.Translation.TranslationRepository>();
builder.Services.AddSingleton<Bytelog.Api.Translation.LlmSettingsStore>();
builder.Services.AddSingleton<Bytelog.Api.Translation.ClaudeTranslator>();
builder.Services.AddSingleton<Bytelog.Api.Translation.OpenAiChatTranslator>();
builder.Services.AddSingleton<Bytelog.Api.Translation.GeminiTranslator>();
builder.Services.Configure<Bytelog.Api.Translation.TranslationOptions>(config.GetSection(Bytelog.Api.Translation.TranslationOptions.Section));
builder.Services.AddSingleton<Bytelog.Api.Translation.AgentCatalog>();
builder.Services.AddSingleton<Bytelog.Api.Translation.AgentTranslator>();
builder.Services.AddSingleton<Bytelog.Api.Translation.LlmTranslator>();
Bytelog.Api.Translation.LlmHttp.Configure(builder.Services);
builder.Services.AddHostedService<Bytelog.Api.Translation.TranslationWorker>();
builder.Services.AddSingleton<FileStorage>();
builder.Services.AddSingleton<Bytelog.Api.Files.FilePurger>();
builder.Services.AddHostedService<Bytelog.Api.Entries.ScheduledPublishingService>(); // scheduled posts go public
builder.Services.AddHostedService<Bytelog.Api.Files.FilePurgeService>(); // bytes of files a deleted thread took along
Bytelog.Api.Maintenance.BackupEndpoints.AddBackups(builder.Services); // backups: one-time download tickets, the writer, the record
Bytelog.Api.Maintenance.UninstallEndpoints.AddUninstall(builder.Services); // removing the install: one-time tokens, the uninstaller
// Cookie and 2FA-ticket keys live with the site's storage (removing the install removes them too).
builder.Services.AddDataProtection().SetApplicationName("bytelog").PersistKeysToFileSystem(
    new DirectoryInfo(Bytelog.Api.Maintenance.UninstallPlan.DataProtectionPathOf(config, builder.Environment)));

builder.Services.AddSingleton<IConnectionMultiplexer>(_ =>
{
    var redis = ConfigurationOptions.Parse(
        config.GetConnectionString("Redis") ?? throw new InvalidOperationException("ConnectionStrings:Redis is not set."));
    redis.AbortOnConnectFail = false; // keep retrying in the background; login fails closed meanwhile
    return ConnectionMultiplexer.Connect(redis);
});

// ---- security ------------------------------------------------------------------------------
builder.Services.AddSingleton<IPasswordHasher, Argon2idPasswordHasher>();
builder.Services.AddSingleton<LoginThrottle>();
builder.Services.AddSingleton<Reauth>(); // the current password, asked again and throttled per account

builder.Services
    .AddAuthentication(CookieAuthenticationDefaults.AuthenticationScheme)
    .AddCookie(o =>
    {
        o.Cookie.Name = "bytelog.auth";
        o.Cookie.HttpOnly = true;
        o.Cookie.SameSite = SameSiteMode.Strict;
        o.Cookie.SecurePolicy = builder.Environment.IsDevelopment()
            ? CookieSecurePolicy.SameAsRequest
            : CookieSecurePolicy.Always;
        o.ExpireTimeSpan = TimeSpan.FromDays(14);
        o.SlidingExpiration = true;
        // An API answers with status codes, not redirects to a login page.
        o.Events.OnRedirectToLogin = ctx => { ctx.Response.StatusCode = StatusCodes.Status401Unauthorized; return Task.CompletedTask; };
        o.Events.OnRedirectToAccessDenied = ctx => { ctx.Response.StatusCode = StatusCodes.Status403Forbidden; return Task.CompletedTask; };
        // Every request checks the server-side session the cookie points at (revocation, suspension, role).
        o.Events.OnValidatePrincipal = SessionStore.ValidateAsync;
    })
    // Holds an SNS identity for the few seconds between the provider's callback and our sign-in.
    .AddCookie(ExternalProviders.SignInScheme, o =>
    {
        o.Cookie.Name = "bytelog.external";
        o.Cookie.HttpOnly = true;
        o.Cookie.SameSite = SameSiteMode.Lax;
        o.Cookie.SecurePolicy = CookieSecurePolicy.SameAsRequest;
        o.ExpireTimeSpan = TimeSpan.FromMinutes(10);
    })
    .AddExternalProviders();
builder.Services.AddAuthorization();

builder.Services.AddRateLimiter(o =>
{
    o.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    o.AddPolicy("register", ctx => RateLimitPartition.GetFixedWindowLimiter(
        ClientAddress.Key(ctx), _ => new FixedWindowRateLimiterOptions { PermitLimit = 5, Window = TimeSpan.FromHours(1) }));
    o.AddPolicy("visits", ctx => RateLimitPartition.GetFixedWindowLimiter(
        ClientAddress.Key(ctx), _ => new FixedWindowRateLimiterOptions { PermitLimit = 120, Window = TimeSpan.FromMinutes(1) }));
    o.AddPolicy("mail", ctx => RateLimitPartition.GetFixedWindowLimiter(
        ClientAddress.Key(ctx), _ => new FixedWindowRateLimiterOptions { PermitLimit = 10, Window = TimeSpan.FromMinutes(10) }));
    o.AddPolicy("guest", ctx => RateLimitPartition.GetFixedWindowLimiter(
        ClientAddress.Key(ctx), _ => new FixedWindowRateLimiterOptions { PermitLimit = 5, Window = TimeSpan.FromMinutes(10) }));
    o.AddPolicy("search", ctx => RateLimitPartition.GetFixedWindowLimiter(
        ClientAddress.Key(ctx), _ => new FixedWindowRateLimiterOptions { PermitLimit = 60, Window = TimeSpan.FromMinutes(1) }));
    o.AddPolicy("llm", ctx => RateLimitPartition.GetFixedWindowLimiter(
        ClientAddress.Key(ctx), _ => new FixedWindowRateLimiterOptions { PermitLimit = 10, Window = TimeSpan.FromMinutes(10) }));
    o.AddPolicy("llm-models", ctx => RateLimitPartition.GetFixedWindowLimiter(
        ClientAddress.Key(ctx), _ => new FixedWindowRateLimiterOptions { PermitLimit = 30, Window = TimeSpan.FromMinutes(10) }));
    o.AddPolicy("upload", ctx => RateLimitPartition.GetFixedWindowLimiter(
        ClientAddress.Key(ctx), _ => new FixedWindowRateLimiterOptions { PermitLimit = 60, Window = TimeSpan.FromMinutes(10) }));
    // What a signed-in member may write: posts, comments, edits and restores; drafts (the composer
    // saves as one types); translation retries. Per account, not per address; admins are not held back.
    o.AddPolicy("write", ctx => PerMember(ctx, 120, TimeSpan.FromMinutes(10)));
    o.AddPolicy("draft", ctx => PerMember(ctx, 600, TimeSpan.FromMinutes(10)));
    o.AddPolicy("translate-retry", ctx => PerMember(ctx, 10, TimeSpan.FromMinutes(10)));
    // Admin actions that ask for the password again (backups, removing the install).
    o.AddPolicy("reauth", ctx => RateLimitPartition.GetFixedWindowLimiter(
        ClientAddress.Key(ctx), _ => new FixedWindowRateLimiterOptions { PermitLimit = 20, Window = TimeSpan.FromMinutes(10) }));
    // Language packs: saving, importing, creating and removing; asking the LLM for missing texts.
    o.AddPolicy("langpack", ctx => RateLimitPartition.GetFixedWindowLimiter(
        ClientAddress.Key(ctx), _ => new FixedWindowRateLimiterOptions { PermitLimit = 120, Window = TimeSpan.FromMinutes(10) }));
    o.AddPolicy("langpack-fill", ctx => RateLimitPartition.GetFixedWindowLimiter(
        ClientAddress.Key(ctx), _ => new FixedWindowRateLimiterOptions { PermitLimit = 60, Window = TimeSpan.FromMinutes(10) }));
});

static RateLimitPartition<string> PerMember(HttpContext ctx, int permits, TimeSpan window) =>
    ctx.User.IsAdmin()
        ? RateLimitPartition.GetNoLimiter("admin")
        : RateLimitPartition.GetFixedWindowLimiter(
            ctx.User.Id() is { } id ? $"user:{id}" : ClientAddress.Key(ctx),
            _ => new FixedWindowRateLimiterOptions { PermitLimit = permits, Window = window });

// Client addresses (login throttle, rate limits) come from X-Forwarded-For, but only when the
// connection is from a trusted reverse proxy. Loopback is trusted by default; list the edge
// proxy (e.g. HAProxy, deploy/haproxy) under ReverseProxy:KnownProxies / KnownNetworks. That proxy must replace or
// append to X-Forwarded-For itself, or clients could pick their own address.
builder.Services.Configure<ForwardedHeadersOptions>(o =>
{
    // XForwardedHost keeps OAuth redirect URIs on the public host when the request was proxied.
    o.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto | ForwardedHeaders.XForwardedHost;
    o.ForwardLimit = config.GetValue("ReverseProxy:ForwardLimit", 1);
    foreach (var ip in config.GetSection("ReverseProxy:KnownProxies").Get<string[]>() ?? [])
        o.KnownProxies.Add(System.Net.IPAddress.Parse(ip));
    foreach (var cidr in config.GetSection("ReverseProxy:KnownNetworks").Get<string[]>() ?? [])
    {
        var net = System.Net.IPNetwork.Parse(cidr);
        o.KnownNetworks.Add(new Microsoft.AspNetCore.HttpOverrides.IPNetwork(net.BaseAddress, net.PrefixLength));
    }
});

var maxUpload = config.GetValue<long?>($"{FileStorageOptions.Section}:MaxBytes") ?? new FileStorageOptions().MaxBytes;
builder.Services.Configure<FormOptions>(o => o.MultipartBodyLengthLimit = maxUpload);
builder.WebHost.ConfigureKestrel(k =>
{
    k.Limits.MaxRequestBodySize = maxUpload + 64 * 1024;
    k.AddServerHeader = false; // no "Server: Kestrel"
});

builder.Services.AddProblemDetails();
builder.Services.AddCsp(); // Content-Security-Policy settings and violation reports
Bytelog.Api.LinkPreviews.LinkPreviewEndpoints.AddLinkPreviews(builder.Services, config); // link cards: server-read page previews
Bytelog.Api.Docs.EntryThumbnailEndpoints.AddEntryThumbnails(builder.Services); // document posts' list thumbnails
Bytelog.Api.CodeEmbeds.CodeEmbedEndpoints.AddCodeEmbeds(builder.Services, config); // code embeds: source files from git hosts
Bytelog.Api.YouTube.YouTubeEndpoints.AddYouTube(builder.Services, config); // the editor's YouTube video search
Bytelog.Api.Langpacks.LangpackEndpoints.AddLangpacks(builder.Services); // language packs: the admin's own UI languages
Bytelog.Api.Extensions.ExtensionEndpoints.AddExtensions(builder.Services); // themes and editor plugins: the admin's packages
Bytelog.Api.Editor.EditorFeatureEndpoints.AddEditorFeatures(builder.Services); // the editor's features per post, comment and guestbook
Bytelog.Api.Captcha.CaptchaVerifier.Add(builder.Services, config); // the challenge guests answer before writing

var app = builder.Build();
app.Logger.LogInformation("Regex match timeout: {Timeout}", new System.Text.RegularExpressions.Regex("x").MatchTimeout);

if (config.GetValue("Database:MigrateOnStartup", true))
    await app.Services.GetRequiredService<DatabaseMigrator>().MigrateAsync();
await app.Services.GetRequiredService<OAuthCredentialStore>().LoadAsync();

app.UseForwardedHeaders();
app.UseUninstallGate(); // while the install is being removed, nothing else is served
app.UseExceptionHandler();
app.UseStatusCodePages();
app.UseSecurityHeaders();
app.UseAuthentication();
app.UseCsrfHeaderGuard();
// Authorization first: a request that may not use an endpoint is turned away (401/403) before it
// counts against the endpoint's rate limit, so strangers can't use up a signed-in user's allowance.
app.UseAuthorization();
app.UseRateLimiter();

app.MapGet("/healthz", () => Results.Ok(new { status = "ok" }));
app.MapAuthEndpoints();
app.MapExternalAuthEndpoints();
app.MapAccountEndpoints();
var adminApi = Bytelog.Api.Admin.AdminSettingsEndpoints.MapAdminGroup(app);
Bytelog.Api.Admin.AdminSettingsEndpoints.MapAdminSettingsEndpoints(adminApi);
Bytelog.Api.Captcha.CaptchaEndpoints.MapCaptchaEndpoints(adminApi);
Bytelog.Api.Admin.AdminEndpoints.MapAdminEndpoints(adminApi);
Bytelog.Api.Admin.UserAdminEndpoints.MapUserAdminEndpoints(adminApi);
Bytelog.Api.Maintenance.StorageEndpoints.MapStorageEndpoints(adminApi); // disk and database usage
Bytelog.Api.Maintenance.BackupEndpoints.MapBackupEndpoints(adminApi); // backups to download, and the install/backup/restore record
Bytelog.Api.Maintenance.UninstallEndpoints.MapUninstallEndpoints(adminApi); // removing the install
Bytelog.Api.Settings.SiteEndpoints.MapSiteEndpoints(app, adminApi);
Bytelog.Api.Mail.MailEndpoints.MapMailEndpoints(app, adminApi);
Bytelog.Api.Translation.TranslationEndpoints.MapTranslationEndpoints(app, adminApi);
Bytelog.Api.Admin.VisitEndpoints.MapVisitEndpoints(app);
app.MapEntryEndpoints();
app.MapCategoryEndpoints();
app.MapRevisionEndpoints();
Bytelog.Api.Drafts.DraftEndpoints.MapDraftEndpoints(app);
Bytelog.Api.Users.ProfileEndpoints.MapProfileEndpoints(app);
app.MapFileEndpoints();
Bytelog.Api.Csp.CspEndpoints.MapCspEndpoints(app, adminApi);
Bytelog.Api.LinkPreviews.LinkPreviewEndpoints.MapLinkPreviewEndpoints(app);
Bytelog.Api.Docs.EntryThumbnailEndpoints.MapEntryThumbnails(app);
Bytelog.Api.CodeEmbeds.CodeEmbedEndpoints.MapCodeEmbedEndpoints(app);
Bytelog.Api.YouTube.YouTubeEndpoints.MapYouTubeEndpoints(app, adminApi);
Bytelog.Api.Langpacks.LangpackEndpoints.MapLangpackEndpoints(app, adminApi);
Bytelog.Api.Extensions.ExtensionEndpoints.MapExtensionEndpoints(app, adminApi);
Bytelog.Api.Editor.EditorFeatureEndpoints.MapEditorFeatureEndpoints(app, adminApi);

await app.RunAsync();
// The install was removed: back to the setup wizard, in the same process, with nothing of the old site kept.
if (Bytelog.Api.Maintenance.Uninstaller.BackToSetup) goto site;

public partial class Program;
