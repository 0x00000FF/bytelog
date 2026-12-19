using System.Threading.RateLimiting;
using Bytelog.Api.Http;
using Bytelog.Api.Security;
using Microsoft.AspNetCore.HttpOverrides;

namespace Bytelog.Api.Setup;

/// <summary>
/// Before the site exists, the process serves the setup wizard's API and nothing else: no database
/// service, no background work, every other address 404. When the wizard installs the site (or the
/// configured database turns out to be installed by another server), this host stops and the process
/// goes on to start the site itself, on the same addresses, without a restart.
/// </summary>
public static class SetupHost
{
    /// <summary>
    /// Returns true when the site is installed (at once when it already was, or when the database cannot
    /// be reached: the site then reports that itself), false when the process was asked to stop first.
    /// </summary>
    public static async Task<bool> RunUntilInstalledAsync(string[] args)
    {
        var builder = WebApplication.CreateBuilder(args);
        builder.WebHost.ConfigureKestrel(k => k.AddServerHeader = false); // no "Server: Kestrel"
        var config = builder.Configuration;
        Maintenance.Uninstaller.Closing = false;
        Maintenance.Uninstaller.BackToSetup = false;
        var probe = new InstallProbe(config, builder.Environment);
        var found = await probe.StateAsync();
        if (found is InstallState.Installed or InstallState.Unreachable) return true;

        // A removal of the install that stopped half way (its database no longer holds the site): finish it first.
        var plan = Maintenance.UninstallPlan.From(config, builder.Environment, probe.ConnectionString() ?? "");
        if (Maintenance.Uninstaller.Interrupted(plan))
        {
            using var loggers = LoggerFactory.Create(l => l.AddConsole());
            await new Maintenance.Uninstaller(loggers.CreateLogger<Maintenance.Uninstaller>())
                .FinishInterruptedAsync(plan, config.GetConnectionString("Redis"), CancellationToken.None);
        }

        var s = builder.Services;
        s.AddSingleton(probe);
        s.AddSingleton<SetupState>();
        s.AddSingleton<Maintenance.BackupRestorer>();
        s.Configure<Argon2idOptions>(config.GetSection(Argon2idOptions.Section));
        s.AddSingleton<IPasswordHasher, Argon2idPasswordHasher>();
        s.Configure<Auth.AuthOptions>(config.GetSection(Auth.AuthOptions.Section));
        s.Configure<Entries.BlogOptions>(config.GetSection(Entries.BlogOptions.Section));
        s.Configure<Admin.VisitOptions>(config.GetSection(Admin.VisitOptions.Section));
        s.AddProblemDetails();
        s.AddHostedService<HandOverWatcher>();
        s.AddRateLimiter(o =>
        {
            o.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
            o.AddPolicy("setup", ctx => RateLimitPartition.GetFixedWindowLimiter(
                ClientAddress.Key(ctx), _ => new FixedWindowRateLimiterOptions { PermitLimit = 60, Window = TimeSpan.FromMinutes(10) }));
        });
        s.Configure<ForwardedHeadersOptions>(o =>
        {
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

        var app = builder.Build();
        app.UseForwardedHeaders();
        app.UseExceptionHandler();
        app.UseStatusCodePages();
        app.UseSecurityHeaders();
        app.UseCsrfHeaderGuard();
        app.UseRateLimiter();
        app.MapGet("/healthz", () => Results.Ok(new { status = "ok" }));
        SetupEndpoints.Map(app);

        var token = SetupToken.Process.Current(config["Setup:Token"]);
        app.Lifetime.ApplicationStarted.Register(() => app.Logger.LogWarning(
            "bytelog is not installed. Open /setup in a browser and enter this setup token:{NewLine}{NewLine}    {Token}{NewLine}",
            Environment.NewLine, Environment.NewLine, token, Environment.NewLine));
        var state = app.Services.GetRequiredService<SetupState>();
        await app.RunAsync();
        await app.DisposeAsync();
        return state.Installed;
    }

    /// <summary>Another server sharing the database may install the site: this one then steps aside too.</summary>
    private sealed class HandOverWatcher(InstallProbe probe, SetupState state, IHostApplicationLifetime life) : BackgroundService
    {
        protected override async Task ExecuteAsync(CancellationToken stoppingToken)
        {
            try
            {
                while (!stoppingToken.IsCancellationRequested)
                {
                    await Task.Delay(TimeSpan.FromSeconds(3), stoppingToken);
                    if (!state.Installed && await probe.StateAsync(stoppingToken) == InstallState.Installed)
                    {
                        state.MarkInstalled();
                        life.StopApplication();
                        return;
                    }
                }
            }
            catch (OperationCanceledException) { }
        }
    }
}
