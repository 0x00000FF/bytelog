using System.Security.Claims;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using Bytelog.Api.Auth;
using Microsoft.AspNetCore.Http.HttpResults;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Net.Http.Headers;

namespace Bytelog.Api.Extensions;

public sealed record ExtensionAuthorDto(string Name, string? Email, string? Url);
public sealed record ExtensionBlockInfoDto(string Name, JsonNode Label);
/// <param name="Script">Runs code on the site's pages: a plugin always, a theme with widgets.</param>
public sealed record ExtensionFeaturesDto(bool Style, bool Script, IReadOnlyList<string> Templates);
public sealed record ExtensionInfoDto(string Kind, string Id, string Name, string Version, string? Description, ExtensionAuthorDto Author,
    string? Homepage, string? License, bool Builtin, bool Enabled, SignatureResult? Signature, DateTimeOffset? InstalledAt,
    DateTimeOffset? UpdatedAt, IReadOnlyList<ExtensionBlockInfoDto> Blocks, ExtensionFeaturesDto Features);
public sealed record TrustedKeyDto(string Fingerprint, IReadOnlyList<string> UserIds, DateTimeOffset AddedAt);
public sealed record ExtensionListDto(bool SafeMode, bool SafeModeForced, IReadOnlyList<ExtensionInfoDto> Themes,
    IReadOnlyList<ExtensionInfoDto> Plugins, IReadOnlyList<TrustedKeyDto> TrustedKeys);
public sealed record PackageFileDto(string Path, long Size);
/// <param name="Signature">The installed package's signature, its trust as it is now.</param>
/// <param name="Downgrade">The package's version is lower than the installed one.</param>
/// <param name="Disables">Installing it switches the installed one off (<see cref="ExtensionRules.Disables"/>).</param>
public sealed record ExistingExtensionDto(string Version, bool Enabled, SignatureResult? Signature, ExtensionFeaturesDto Features,
    bool Downgrade, bool Disables);
/// <param name="Generation">Changes whenever what shapes the site's pages does (installs, settings, safe mode, trusted keys).</param>
public sealed record ExtensionStateDto(bool SafeMode, string Generation);
public sealed record ExtensionInspectDto(ExtensionInfoDto Info, IReadOnlyList<PackageFileDto> Files, SignatureResult Signature,
    ExistingExtensionDto? Existing);
/// <param name="Settings">A theme's settings (<see cref="ThemeSettings"/>); null keeps them.</param>
public sealed record ExtensionUpdateInput(bool? Enabled, JsonElement? Settings);
public sealed record SafeModeInput(bool? Enabled);
public sealed record SafeModeDto(bool SafeMode, bool SafeModeForced);
public sealed record TrustedKeyInput(string? Armored);

public sealed record ThemeTokenDto(string Name, string Type, JsonNode Default);
public sealed record ThemeSlotDto(string Slot, IReadOnlyList<string> Options, string Default);
public sealed record ThemeVariableDto(string Name, string Type, JsonNode Default,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] IReadOnlyList<string>? Options, JsonNode? Label);
public sealed record ThemeEditDto(ExtensionInfoDto Info, IReadOnlyList<ThemeTokenDto> Tokens, IReadOnlyList<ThemeSlotDto> Layout,
    IReadOnlyList<ThemeVariableDto> Variables, JsonObject Settings);

public sealed record ThemeVariableValueDto(string Name, string Type, JsonNode Value);
/// <param name="Templates">Template name → URL of its file.</param>
public sealed record PublicThemeDto(string Id, string Name, string Version, bool SafeMode, JsonObject Tokens, JsonObject Layout,
    IReadOnlyList<ThemeVariableValueDto> Variables, string? Style, IReadOnlyDictionary<string, string> Templates, string? Script,
    string? ScriptIntegrity);
public sealed record PublicPluginBlockDto(string Name, JsonNode Label, string View, string Editor, JsonObject Initial);
public sealed record PublicPluginDto(string Id, string Name, string Version, string Main, string Integrity, string? Style,
    string? StyleIntegrity, IReadOnlyList<PublicPluginBlockDto> Blocks);
public sealed record PublicPluginsDto(bool SafeMode, IReadOnlyList<PublicPluginDto> Plugins);

/// <summary>
/// Themes and editor plugins (see extensions-contract): the theme in use and the plugins switched on
/// for every page, their files, and the admin's packages, settings, safe mode and trusted keys. The
/// server keeps and serves the packages' files; it never runs them.
/// </summary>
public static class ExtensionEndpoints
{
    public static void AddExtensions(IServiceCollection services) => services.AddSingleton<ExtensionStore>();

    public static void MapExtensionEndpoints(IEndpointRouteBuilder app, RouteGroupBuilder admin)
    {
        app.MapGet("/api/theme", PublicTheme).WithTags("Extensions");
        app.MapGet("/api/plugins", PublicPlugins).WithTags("Extensions");
        app.MapGet("/api/extensions/state", State).WithTags("Extensions");
        app.MapGet("/api/extensions/{kind}/{id}/{version}/{**path}", GetFile).WithTags("Extensions");

        // Multipart without the built-in antiforgery token: CSRF is handled for all of /api (see RequestGuards).
        var limit = new RequestSizeLimitAttribute(ExtensionPackageReader.MaxPackageBytes + 64 * 1024);
        admin.MapGet("/extensions", List);
        admin.MapPost("/extensions/inspect", Inspect).DisableAntiforgery().RequireRateLimiting("upload").WithMetadata(limit);
        admin.MapPost("/extensions", Install).DisableAntiforgery().RequireRateLimiting("upload").WithMetadata(limit);
        admin.MapPut("/extensions/safe-mode", PutSafeMode);
        admin.MapPost("/extensions/keys", AddKey);
        admin.MapDelete("/extensions/keys/{fingerprint}", DeleteKey);
        admin.MapGet("/extensions/theme/{id}", GetTheme);
        admin.MapPut("/extensions/{kind}/{id}", Update);
        admin.MapDelete("/extensions/{kind}/{id}", Delete);
    }

    private static ValidationProblem Refuse(string field, string code) =>
        TypedResults.ValidationProblem(new Dictionary<string, string[]> { [field] = [code] });

    private static string FileUrl(string kind, string id, string version, string path) => $"/api/extensions/{kind}/{id}/{version}/{path}";

    // ---- public ---------------------------------------------------------------------------------

    /// <summary>Safe mode and the generation, from memory: every page asks.</summary>
    private static async Task<Ok<ExtensionStateDto>> State(ExtensionStore store, HttpContext ctx)
    {
        ctx.Response.Headers.CacheControl = "no-store";
        var state = await store.StateAsync();
        return TypedResults.Ok(new ExtensionStateDto(state.SafeMode, state.Generation));
    }

    private static async Task<Ok<PublicThemeDto>> PublicTheme(ExtensionStore store, HttpContext ctx)
    {
        ctx.Response.Headers.CacheControl = "no-cache";
        var safe = await store.SafeModeAsync();
        var all = await store.ListAsync();
        var theme = safe ? null : all.FirstOrDefault(e => e.Kind == ExtensionKinds.Theme && e.Enabled);
        if (theme is null)
        {
            // Safe mode (or, oddly, no theme in use): ByteDefault as it ships.
            var builtin = safe ? null : all.FirstOrDefault(e => e.Kind == ExtensionKinds.Theme && e.Id == ThemeDefaults.Id);
            var plain = ThemeSettings.Resolve(ThemeDefaults.Manifest, builtin?.Settings);
            return TypedResults.Ok(new PublicThemeDto(ThemeDefaults.Id, ThemeDefaults.Name, ThemeDefaults.Version, safe, plain.Tokens,
                plain.Layout, [], null, new Dictionary<string, string>(), null, null));
        }
        var m = theme.Manifest;
        var resolved = ThemeSettings.Resolve(m, theme.Settings);
        string Url(string path) => FileUrl(theme.Kind, theme.Id, theme.Version, path);
        return TypedResults.Ok(new PublicThemeDto(theme.Id, theme.Name, theme.Version, false, resolved.Tokens, resolved.Layout,
            resolved.Variables.Select(v => new ThemeVariableValueDto(v.Name, v.Type, v.Value)).ToList(),
            m.Style is null ? null : Url(m.Style),
            m.Templates.ToDictionary(t => t.Key, t => Url(t.Value), StringComparer.Ordinal),
            m.Script is null ? null : Url(m.Script),
            m.Script is null ? null : theme.Files.GetValueOrDefault(m.Script)?.Integrity));
    }

    private static async Task<Ok<PublicPluginsDto>> PublicPlugins(ExtensionStore store, HttpContext ctx)
    {
        ctx.Response.Headers.CacheControl = "no-cache";
        if (await store.SafeModeAsync()) return TypedResults.Ok(new PublicPluginsDto(true, []));
        var plugins = (await store.ListAsync())
            .Where(e => e.Kind == ExtensionKinds.Plugin && e.Enabled && e.Manifest.Main is not null)
            .Select(e =>
            {
                var m = e.Manifest;
                string Url(string path) => FileUrl(e.Kind, e.Id, e.Version, path);
                return new PublicPluginDto(e.Id, e.Name, e.Version, Url(m.Main!), e.Files.GetValueOrDefault(m.Main!)?.Integrity ?? "",
                    m.Style is null ? null : Url(m.Style), m.Style is null ? null : e.Files.GetValueOrDefault(m.Style)?.Integrity,
                    m.Blocks.Select(b => new PublicPluginBlockDto(b.Name, b.Label.DeepClone(), b.View, b.Editor,
                        (JsonObject?)b.Initial?.DeepClone() ?? new JsonObject())).ToList());
            })
            .ToList();
        return TypedResults.Ok(new PublicPluginsDto(false, plugins));
    }

    /// <summary>
    /// A file of an installed version. Anyone has the files of the theme in use and of the plugins
    /// switched on, outside safe mode: addressed by version, they never change, so they are cached for
    /// good. An admin has any installed version's files (previews, review), uncached when they are not public.
    /// </summary>
    private static async Task<IResult> GetFile(string kind, string id, string version, string path, HttpContext ctx, ExtensionStore store,
        ClaimsPrincipal user)
    {
        if (!ExtensionKinds.IsKind(kind) || !ExtensionManifestReader.IsId(id) || version.Length > 40
            || !ExtensionManifestReader.IsValidFilePath(path))
            return TypedResults.NotFound();
        var state = await store.StateAsync();
        var isPublic = ExtensionRules.IsPublic(await store.GetAsync(kind, id), version, state.SafeMode);
        if (!isPublic && !user.IsAdmin()) return TypedResults.NotFound();
        var file = await store.GetFileAsync(kind, id, version, path);
        if (file is null) return TypedResults.NotFound();

        var headers = ctx.Response.Headers;
        var etag = $"\"{file.Sha256}\"";
        headers[HeaderNames.CacheControl] = isPublic ? "public, max-age=31536000, immutable" : "private, no-store";
        headers[HeaderNames.XContentTypeOptions] = "nosniff";
        headers[HeaderNames.ETag] = etag;
        if (file.ContentType == "image/svg+xml")
            headers[HeaderNames.ContentSecurityPolicy] = "default-src 'none'; style-src 'unsafe-inline'; sandbox";
        var match = ctx.Request.Headers.IfNoneMatch;
        if (match.Count > 0 && match.Any(m => m is not null && m.Split(',').Any(t => t.Trim() == etag || t.Trim() == "*")))
            return TypedResults.StatusCode(StatusCodes.Status304NotModified);
        return TypedResults.Bytes(file.Content, file.ContentType);
    }

    // ---- admin: list, inspect, install ----------------------------------------------------------

    private static ExtensionFeaturesDto FeaturesOf(ExtensionManifest m) => m.IsTheme
        ? new ExtensionFeaturesDto(m.Style is not null, m.Script is not null, m.Templates.Keys.ToList())
        : new ExtensionFeaturesDto(m.Style is not null, true, []);

    private static ExtensionInfoDto InfoOf(ExtensionManifest m, bool builtin, bool enabled, SignatureResult? signature,
        DateTimeOffset? installedAt, DateTimeOffset? updatedAt, string? name = null, string? version = null) =>
        new(m.Kind, m.Id, name ?? m.Name, version ?? m.Version, m.Description,
            new ExtensionAuthorDto(m.Author.Name, m.Author.Email, m.Author.Url), m.Homepage, m.License, builtin, enabled, signature,
            installedAt, updatedAt,
            m.IsTheme ? [] : m.Blocks.Select(b => new ExtensionBlockInfoDto(b.Name, b.Label.DeepClone())).ToList(),
            FeaturesOf(m));

    /// <summary>An installed extension; its signature's trust is as the trusted keys are now, not as they were at install.</summary>
    private static ExtensionInfoDto InfoOf(InstalledExtension e, IReadOnlySet<string> trusted) =>
        InfoOf(e.Manifest, e.Builtin, e.Enabled, ExtensionRules.WithTrust(e.Signature, trusted), e.InstalledAt, e.UpdatedAt, e.Name, e.Version);

    private static async Task<Ok<ExtensionListDto>> List(ExtensionStore store)
    {
        store.Invalidate();   // the admin sees what is stored, not what another instance cached
        var all = await store.ListAsync();
        var trusted = await store.TrustedFingerprintsAsync();
        ExtensionInfoDto InfoOf(InstalledExtension e) => ExtensionEndpoints.InfoOf(e, trusted);
        var themes = all.Where(e => e.Kind == ExtensionKinds.Theme)
            .OrderBy(e => e.Builtin && e.Id == ThemeDefaults.Id ? 0 : 1)
            .ThenBy(e => e.Name, StringComparer.CurrentCultureIgnoreCase).ThenBy(e => e.Id, StringComparer.Ordinal)
            .Select(InfoOf).ToList();
        var plugins = all.Where(e => e.Kind == ExtensionKinds.Plugin)
            .OrderBy(e => e.Name, StringComparer.CurrentCultureIgnoreCase).ThenBy(e => e.Id, StringComparer.Ordinal)
            .Select(InfoOf).ToList();
        var keys = (await store.TrustedKeysAsync()).Select(k => new TrustedKeyDto(k.Fingerprint, k.UserIds, k.AddedAt)).ToList();
        return TypedResults.Ok(new ExtensionListDto(await store.SafeModeAsync(), store.SafeModeForced, themes, plugins, keys));
    }

    private sealed record Checked(ExtensionPackage Package, SignatureCheck Signature);

    /// <summary>The uploaded package (multipart field "file"), read and checked; or the reason it is refused.</summary>
    private static async Task<(Checked? Ok, ValidationProblem? Refused)> ReadUploadAsync(HttpRequest request, ExtensionStore store,
        TimeProvider clock, CancellationToken ct)
    {
        if (!request.HasFormContentType) return (null, Refuse("file", "extension.file_missing"));
        IFormCollection form;
        try
        {
            form = await request.ReadFormAsync(ct);
        }
        catch (Exception e) when (e is InvalidDataException or BadHttpRequestException)
        {
            return (null, Refuse("file", "extension.too_large"));
        }
        var file = form.Files.GetFile("file");
        if (file is null || file.Length == 0) return (null, Refuse("file", "extension.file_missing"));
        if (file.Length > ExtensionPackageReader.MaxPackageBytes) return (null, Refuse("file", "extension.too_large"));

        byte[] bytes;
        await using (var stream = file.OpenReadStream())
        using (var ms = new MemoryStream((int)file.Length))
        {
            await stream.CopyToAsync(ms, ct);
            bytes = ms.ToArray();
        }
        if (!ExtensionPackageReader.TryRead(bytes, out var package, out var error)) return (null, Refuse("file", error));
        var m = package.Manifest;
        store.Invalidate();
        var installed = await store.ListAsync();
        if (ExtensionRules.IdError(m, installed) is { } idError) return (null, Refuse("file", idError));
        var existing = installed.FirstOrDefault(e => e.Kind == m.Kind && e.Id == m.Id);
        if (ExtensionRules.CompareVersion(existing?.Version, existing?.ManifestSha256, m.Version, ExtensionStore.ManifestSha256(package))
            == SameVersion.Conflict)
            return (null, Refuse("file", "extension.same_version"));
        var trusted = (await store.TrustedKeysAsync()).Select(k => k.Armored);
        var signature = ExtensionSignature.Verify(package.ManifestBytes, package.Signature, package.PublicKey, trusted, clock.GetUtcNow());
        if (signature.Error is { } signatureError) return (null, Refuse("file", signatureError));
        return (new Checked(package, signature), null);
    }

    /// <summary>Checks a package without installing it: what it is, its files, its signature, what it would replace.</summary>
    private static async Task<Results<Ok<ExtensionInspectDto>, ValidationProblem>> Inspect(HttpRequest request, ExtensionStore store,
        TimeProvider clock, CancellationToken ct)
    {
        var (ok, refused) = await ReadUploadAsync(request, store, clock, ct);
        if (ok is null) return refused!;
        var (package, signature) = (ok.Package, ok.Signature.Result);
        var m = package.Manifest;
        var existing = await store.GetAsync(m.Kind, m.Id);
        var trusted = await store.TrustedFingerprintsAsync();
        signature = ExtensionRules.WithTrust(signature, trusted)!;
        return TypedResults.Ok(new ExtensionInspectDto(
            InfoOf(m, builtin: false, enabled: false, signature, null, null),
            package.Files.Select(f => new PackageFileDto(f.Path, f.Content.LongLength)).ToList(),
            signature,
            existing is null ? null : ExistingOf(existing, package, signature, trusted)));
    }

    /// <summary>The installed extension a package would replace: what it is, and what installing the package does to it.</summary>
    private static ExistingExtensionDto ExistingOf(InstalledExtension existing, ExtensionPackage package, SignatureResult signature,
        IReadOnlySet<string> trusted)
    {
        var m = package.Manifest;
        var disables = ExtensionRules.Disables(existing,
            ExtensionStore.MainSha256(existing.Manifest, p => existing.Files.GetValueOrDefault(p)?.Sha256), m, signature,
            ExtensionStore.MainSha256(m, p => package.Files.FirstOrDefault(f => f.Path == p)?.Sha256));
        return new ExistingExtensionDto(existing.Version, existing.Enabled, ExtensionRules.WithTrust(existing.Signature, trusted),
            FeaturesOf(existing.Manifest), ExtensionRules.IsDowngrade(existing.Version, m.Version), disables);
    }

    /// <summary>
    /// Installs a package (or a new version of an installed one). With trustKey=true, the key in the
    /// package that verified its signature joins the trusted keys.
    /// </summary>
    private static async Task<Results<Ok<ExtensionInfoDto>, ValidationProblem>> Install(HttpRequest request, ExtensionStore store,
        TimeProvider clock, CancellationToken ct)
    {
        var (ok, refused) = await ReadUploadAsync(request, store, clock, ct);
        if (ok is null) return refused!;
        var form = await request.ReadFormAsync(ct);
        var trustKey = string.Equals(form["trustKey"].ToString(), "true", StringComparison.OrdinalIgnoreCase);
        var check = ok.Signature;
        var trust = trustKey && check.Result is { Status: SignatureStatus.Valid, Trusted: false } ? check.SignerRing : null;
        // What the review showed decides what goes off: the trust as it was before this install.
        var trustedBefore = await store.TrustedFingerprintsAsync();
        var outcome = await store.InstallAsync(ok.Package, check.Result, trust, trustedBefore);
        if (outcome.Status == InstallStatus.SameVersion || outcome.Extension is null) return Refuse("file", "extension.same_version");
        return TypedResults.Ok(InfoOf(outcome.Extension, await store.TrustedFingerprintsAsync()));
    }

    // ---- admin: settings, switching on and off, removing ----------------------------------------

    private static async Task<Results<Ok<ThemeEditDto>, NotFound>> GetTheme(string id, ExtensionStore store)
    {
        store.Invalidate();
        if (await store.GetAsync(ExtensionKinds.Theme, id) is not { } theme) return TypedResults.NotFound();
        var model = ThemeSettings.ModelOf(theme.Manifest);
        var tokens = model.Tokens
            .Select(t => new ThemeTokenDto(t.Key, ThemeDefaults.IsColorToken(t.Key) ? "color" : "length", t.Value.DeepClone()))
            .ToList();
        var layout = ThemeDefaults.Slots.Select(s => new ThemeSlotDto(s.Slot, s.Options, model.Layout[s.Slot])).ToList();
        var variables = model.Variables
            .Select(v => new ThemeVariableDto(v.Name, v.Type, v.Default.DeepClone(), v.Options, v.Label?.DeepClone()))
            .ToList();
        return TypedResults.Ok(new ThemeEditDto(InfoOf(theme, await store.TrustedFingerprintsAsync()), tokens, layout, variables, ThemeSettings.Prune(theme.Settings, theme.Manifest)));
    }

    private static async Task<Results<Ok<ExtensionInfoDto>, NotFound, ValidationProblem>> Update(string kind, string id,
        ExtensionUpdateInput input, ExtensionStore store)
    {
        store.Invalidate();
        if (!ExtensionKinds.IsKind(kind) || await store.GetAsync(kind, id) is not { } ext) return TypedResults.NotFound();

        JsonObject? settings = null;
        if (input.Settings is { } raw && raw.ValueKind != JsonValueKind.Null)
        {
            if (kind != ExtensionKinds.Theme) return Refuse("settings", "extension.setting_invalid|settings");
            if (!ThemeSettings.TryValidate(JsonNode.Parse(raw.GetRawText()), ext.Manifest, out var valid, out var error))
                return Refuse("settings", error);
            settings = valid;
        }
        // A theme goes off only when another is put in use.
        if (kind == ExtensionKinds.Theme && input.Enabled == false && ext.Enabled) return Refuse("enabled", "extension.theme_required");

        if (await store.UpdateAsync(kind, id, input.Enabled, settings) == ExtensionUpdate.NotFound) return TypedResults.NotFound();
        return TypedResults.Ok(InfoOf((await store.GetAsync(kind, id))!, await store.TrustedFingerprintsAsync()));
    }

    private static async Task<Results<NoContent, NotFound, ValidationProblem>> Delete(
        string kind, string id, ExtensionStore store, Editor.EditorFeatureStore editor)
    {
        store.Invalidate();
        if (!ExtensionKinds.IsKind(kind) || await store.GetAsync(kind, id) is not { } ext) return TypedResults.NotFound();
        if (ext.Builtin) return Refuse("id", "extension.builtin");
        if (ext.Kind == ExtensionKinds.Theme && ext.Enabled) return Refuse("id", "extension.theme_active");
        if (!await store.DeleteAsync(kind, id)) return TypedResults.NotFound();
        // A plugin's place in the editor goes with it.
        if (ext.Kind == ExtensionKinds.Plugin) await editor.ForgetPluginAsync(id);
        return TypedResults.NoContent();
    }

    private static async Task<Ok<SafeModeDto>> PutSafeMode(SafeModeInput input, ExtensionStore store)
    {
        if (input.Enabled is { } enabled) await store.SetSafeModeAsync(enabled);
        return TypedResults.Ok(new SafeModeDto(await store.SafeModeAsync(), store.SafeModeForced));
    }

    // ---- admin: trusted keys --------------------------------------------------------------------

    private static async Task<Results<Ok<TrustedKeyDto>, ValidationProblem>> AddKey(TrustedKeyInput input, ExtensionStore store)
    {
        if (ExtensionSignature.ParseKey(input.Armored) is not { } key) return Refuse("armored", "extension.key_invalid");
        var saved = await store.AddTrustedKeyAsync(key);
        return TypedResults.Ok(new TrustedKeyDto(saved.Fingerprint, saved.UserIds, saved.AddedAt));
    }

    private static async Task<Results<NoContent, NotFound>> DeleteKey(string fingerprint, ExtensionStore store) =>
        await store.DeleteTrustedKeyAsync(fingerprint.ToUpperInvariant()) ? TypedResults.NoContent() : TypedResults.NotFound();
}
