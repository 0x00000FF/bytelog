using Microsoft.AspNetCore.Http.HttpResults;

namespace Bytelog.Api.Captcha;

public static class CaptchaEndpoints
{
    public static void MapCaptchaEndpoints(RouteGroupBuilder admin)
    {
        admin.MapGet("/settings/captcha", (CaptchaStore store) => store.GetAsync());
        admin.MapPut("/settings/captcha", Put);
        admin.MapPut("/settings/captcha/{provider}/key", PutKey);
        admin.MapDelete("/settings/captcha/{provider}/key", DeleteKey);
    }

    private static async Task<Results<Ok<CaptchaSettingsDto>, ValidationProblem>> Put(CaptchaSettingsInput input, CaptchaStore store)
    {
        var provider = input.Provider ?? "";
        if (provider != CaptchaProviders.None && !CaptchaProviders.IsKnown(provider))
            return Invalid("provider", "captcha.provider");
        if (provider != CaptchaProviders.None && !await store.IsConfiguredAsync(provider))
            return Invalid("provider", "captcha.not_configured");
        await store.SetChoiceAsync(provider, input.Comments, input.Guestbook);
        return TypedResults.Ok(await store.GetAsync());
    }

    private static async Task<Results<Ok<CaptchaSettingsDto>, NotFound, ValidationProblem>> PutKey(string provider, CaptchaKeyInput input, CaptchaStore store)
    {
        if (!CaptchaProviders.IsKnown(provider)) return TypedResults.NotFound();
        var (errors, siteKey, secret) = Validate(input, await store.IsConfiguredAsync(provider));
        if (errors.Count > 0) return TypedResults.ValidationProblem(errors);
        await store.SetKeyAsync(provider, siteKey, secret);
        return TypedResults.Ok(await store.GetAsync());
    }

    private static async Task<Results<Ok<CaptchaSettingsDto>, NotFound>> DeleteKey(string provider, CaptchaStore store)
    {
        if (!CaptchaProviders.IsKnown(provider)) return TypedResults.NotFound();
        await store.RemoveKeyAsync(provider);
        return TypedResults.Ok(await store.GetAsync());
    }

    /// <summary>A provider's keys as entered: the site key, and the secret (null keeps the stored one).</summary>
    public static (Dictionary<string, string[]> Errors, string SiteKey, string? Secret) Validate(CaptchaKeyInput input, bool configured)
    {
        var errors = new Dictionary<string, string[]>();
        var siteKey = input.SiteKey?.Trim() ?? "";
        var secret = string.IsNullOrWhiteSpace(input.Secret) ? null : input.Secret.Trim();
        if (!CaptchaProviders.IsSiteKey(siteKey)) errors["siteKey"] = ["captcha.site_key"];
        if (secret is not null && !CaptchaProviders.IsSecret(secret)) errors["secret"] = ["captcha.secret"];
        else if (secret is null && !configured) errors["secret"] = ["captcha.secret_required"];
        return (errors, siteKey, secret);
    }

    private static ValidationProblem Invalid(string field, string code) =>
        TypedResults.ValidationProblem(new Dictionary<string, string[]> { [field] = [code] });
}
