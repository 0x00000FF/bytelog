using System.Threading.RateLimiting;
using Bytelog.Api.Http;
using Bytelog.Api.Settings;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.RateLimiting;

namespace Bytelog.Api.Csp;

/// <param name="Sources">The admin's origins per directive.</param>
/// <param name="Policy">The main header's value as the site sends it, <see cref="CspPolicy.NoncePlaceholder"/> for the nonce.</param>
/// <param name="Headers">Every CSP-related response header of a page.</param>
public sealed record CspSettingsDto(
    string Mode, Dictionary<string, string[]> Sources, string Policy, IReadOnlyList<CspHeader> Headers);

public sealed record CspSettingsInput(string? Mode, Dictionary<string, string[]?>? Sources);

/// <summary>What the Next.js proxy needs: the headers to send and the policy whose nonce Next.js picks up.</summary>
public sealed record PublicCspDto(string Mode, string Policy, IReadOnlyList<CspHeader> Headers);

public static class CspEndpoints
{
    public const string RateLimit = "csp-report";

    public static IServiceCollection AddCsp(this IServiceCollection services)
    {
        services.AddSingleton<CspSettingsStore>();
        services.AddSingleton<CspReportRepository>();
        services.Configure<RateLimiterOptions>(o => o.AddPolicy(RateLimit, ctx => RateLimitPartition.GetFixedWindowLimiter(
            ClientAddress.Key(ctx), _ => new FixedWindowRateLimiterOptions { PermitLimit = 60, Window = TimeSpan.FromMinutes(1) })));
        return services;
    }

    public static void MapCspEndpoints(this IEndpointRouteBuilder app, RouteGroupBuilder admin)
    {
        app.MapGet("/api/site/csp", Public).WithTags("Site");
        app.MapPost(CspPolicy.ReportPath, Report).WithTags("Site").RequireRateLimiting(RateLimit);

        admin.MapGet("/settings/csp", Get);
        admin.MapPut("/settings/csp", Put);
        admin.MapGet("/csp/reports", (CspReportRepository reports) => reports.ListAsync());
        admin.MapDelete("/csp/reports", async (CspReportRepository reports) => { await reports.ClearAsync(); return TypedResults.NoContent(); });
        admin.MapDelete("/csp/reports/{id:long}", async Task<Results<NoContent, NotFound>> (long id, CspReportRepository reports) =>
            await reports.DeleteAsync(id) ? TypedResults.NoContent() : TypedResults.NotFound());
        admin.MapPost("/csp/reports/{id:long}/allow", Allow);
    }

    /// <param name="dev">The Next.js development server asks (eval and the hot-reload WebSocket).</param>
    /// <param name="https">The page was requested over https.</param>
    private static async Task<Ok<PublicCspDto>> Public(bool? dev, bool? https, CspSettingsStore store, Captcha.CaptchaStore captcha, HttpContext ctx)
    {
        var s = await store.GetAsync();
        var sources = Captcha.CaptchaProviders.WithCsp(s.Sources, (await captcha.ActiveAsync())?.Provider);
        var headers = CspPolicy.Headers(s.Mode, sources, CspPolicy.NoncePlaceholder, dev == true, https == true);
        ctx.Response.Headers.CacheControl = "public, max-age=10";
        return TypedResults.Ok(new PublicCspDto(s.Mode, CspPolicy.Build(sources, CspPolicy.NoncePlaceholder, dev == true, https == true), headers));
    }

    private static async Task<CspSettingsDto> Dto(CspSettings s, CspSettingsStore store, SiteSettingsService site, HttpContext ctx, IHostEnvironment env)
    {
        // The challenge's origins while one is in use: the admin sees the policy as it is sent.
        var captcha = ctx.RequestServices.GetRequiredService<Captcha.CaptchaStore>();
        var sources = Captcha.CaptchaProviders.WithCsp(s.Sources, (await captcha.ActiveAsync())?.Provider);
        var siteUrl = (await site.GetSiteAsync()).SiteUrl;
        var https = siteUrl is not null ? siteUrl.StartsWith("https://", StringComparison.OrdinalIgnoreCase) : ctx.Request.IsHttps;
        var headers = CspPolicy.Headers(s.Mode, sources, CspPolicy.NoncePlaceholder, env.IsDevelopment(), https);
        return new(s.Mode, s.Sources, headers[0].Value, headers);
    }

    private static async Task<Ok<CspSettingsDto>> Get(
        CspSettingsStore store, SiteSettingsService site, HttpContext ctx, IHostEnvironment env) =>
        TypedResults.Ok(await Dto(await store.GetAsync(), store, site, ctx, env));

    private static async Task<Results<Ok<CspSettingsDto>, ValidationProblem>> Put(
        CspSettingsInput input, CspSettingsStore store, SiteSettingsService site, HttpContext ctx, IHostEnvironment env)
    {
        var (sources, errors) = CspRules.Validate(input.Sources);
        if (!CspRules.Modes.Contains(input.Mode)) errors["mode"] = ["csp.mode"];
        if (errors.Count > 0) return TypedResults.ValidationProblem(errors);
        var value = new CspSettings(input.Mode!, sources);
        await store.SetAsync(value);
        return TypedResults.Ok(await Dto(value, store, site, ctx, env));
    }

    /// <summary>Adds a reported origin to its directive, then drops the report.</summary>
    private static async Task<Results<Ok<CspSettingsDto>, NotFound, ValidationProblem, ProblemHttpResult>> Allow(
        long id, CspReportRepository reports, CspSettingsStore store, SiteSettingsService site, HttpContext ctx, IHostEnvironment env)
    {
        if (await reports.GetAsync(id) is not { } report) return TypedResults.NotFound();
        if (report.Target is not { } directive)
            return TypedResults.Problem("csp.not_addable", statusCode: StatusCodes.Status409Conflict);
        var (value, error) = CspRules.Normalize(report.Blocked);
        if (error is not null) return TypedResults.ValidationProblem(new Dictionary<string, string[]> { [directive] = [error] });

        var current = await store.GetAsync();
        var list = current.Sources.GetValueOrDefault(directive) ?? [];
        if (!list.Contains(value))
        {
            if (list.Length >= CspRules.MaxPerDirective)
                return TypedResults.ValidationProblem(new Dictionary<string, string[]> { [directive] = [$"csp.too_many|{CspRules.MaxPerDirective}"] });
            var sources = new Dictionary<string, string[]>(current.Sources) { [directive] = [.. list, value!] };
            current = current with { Sources = sources };
            await store.SetAsync(current);
        }
        await reports.DeleteAsync(id);
        return TypedResults.Ok(await Dto(current, store, site, ctx, env));
    }

    /// <summary>
    /// Violation reports from browsers (report-uri and the Reporting API). Anonymous, small, and
    /// never an error the browser would retry: what cannot be read is dropped.
    /// </summary>
    private static async Task<IResult> Report(
        HttpContext ctx, CspReportRepository reports, SiteSettingsService site, IConfiguration config, ILoggerFactory logs)
    {
        if (!CspReportParser.IsReportContentType(ctx.Request.ContentType)) return Results.StatusCode(StatusCodes.Status415UnsupportedMediaType);
        if (ctx.Request.ContentLength > CspReportParser.MaxBytes) return Results.StatusCode(StatusCodes.Status413PayloadTooLarge);
        try
        {
            var buffer = new byte[CspReportParser.MaxBytes + 1];
            var read = 0;
            while (read < buffer.Length)
            {
                var n = await ctx.Request.Body.ReadAsync(buffer.AsMemory(read), ctx.RequestAborted);
                if (n == 0) break;
                read += n;
            }
            if (read > CspReportParser.MaxBytes) return Results.StatusCode(StatusCodes.Status413PayloadTooLarge);
            var known = (await site.GetSiteAsync()).SiteUrl ?? config["Site:Url"];
            var host = Uri.TryCreate(known, UriKind.Absolute, out var u) ? u.IdnHost : null;
            await reports.RecordAsync(CspReportParser.Parse(buffer.AsSpan(0, read), host));
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            logs.CreateLogger(typeof(CspEndpoints)).LogWarning(e, "CSP report not stored");
        }
        catch (OperationCanceledException)
        {
            // the browser went away
        }
        return Results.NoContent();
    }
}
