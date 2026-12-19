namespace Bytelog.Api.Http;

public static class RequestGuards
{
    public const string RequestHeader = "X-Bytelog-Request";

    /// <summary>
    /// CSRF defence in depth on top of SameSite=Strict cookies: every state-changing /api request
    /// must carry a custom header. Plain HTML forms cannot set one, and a cross-origin fetch that
    /// sets it needs a CORS preflight, which this API never approves.
    /// </summary>
    public static IApplicationBuilder UseCsrfHeaderGuard(this IApplicationBuilder app) => app.Use(async (ctx, next) =>
    {
        var m = ctx.Request.Method;
        var unsafeMethod = !(HttpMethods.IsGet(m) || HttpMethods.IsHead(m) || HttpMethods.IsOptions(m));
        // Browsers send CSP violation reports on their own, without the header; that endpoint changes nothing for anyone.
        if (unsafeMethod && ctx.Request.Path.StartsWithSegments("/api") && !ctx.Request.Headers.ContainsKey(RequestHeader)
            && !ctx.Request.Path.Equals(Csp.CspPolicy.ReportPath, StringComparison.OrdinalIgnoreCase))
        {
            await Results.Problem("request.header_missing", statusCode: StatusCodes.Status403Forbidden)
                .ExecuteAsync(ctx);
            return;
        }
        await next();
    });

    /// <summary>Baseline headers for every API response.</summary>
    public static IApplicationBuilder UseSecurityHeaders(this IApplicationBuilder app) => app.Use(async (ctx, next) =>
    {
        var h = ctx.Response.Headers;
        h.XContentTypeOptions = "nosniff";
        h["Referrer-Policy"] = "same-origin";
        h.XFrameOptions = "DENY";
        // JSON never needs to run or load anything; responses that set their own policy (files) keep it.
        ctx.Response.OnStarting(() =>
        {
            if (!ctx.Response.Headers.ContainsKey(Microsoft.Net.Http.Headers.HeaderNames.ContentSecurityPolicy))
                ctx.Response.Headers.ContentSecurityPolicy = Csp.CspPolicy.Strict;
            return Task.CompletedTask;
        });
        await next();
    });
}
