using System.Text.Json.Nodes;
using Bytelog.Api.Extensions;

namespace Bytelog.Api.Tests;

// ---- B1: the same version again ------------------------------------------------------------------

public class ExtensionSameVersionTests
{
    private static readonly string A = new('a', 64), B = new('b', 64);

    [Fact]
    public void A_new_version_installs()
    {
        Assert.Equal(SameVersion.New, ExtensionRules.CompareVersion(null, null, "1.0.0", A));
        Assert.Equal(SameVersion.New, ExtensionRules.CompareVersion("1.0.0", A, "1.0.1", B));
    }

    [Fact]
    public void The_same_package_again_changes_nothing() =>
        Assert.Equal(SameVersion.Unchanged, ExtensionRules.CompareVersion("1.0.0", A, "1.0.0", A));

    [Fact]
    public void Another_package_with_the_installed_version_is_refused()
    {
        Assert.Equal(SameVersion.Conflict, ExtensionRules.CompareVersion("1.0.0", A, "1.0.0", B));
        // Installed before the manifest's hash was kept: never taken for the same package.
        Assert.Equal(SameVersion.Conflict, ExtensionRules.CompareVersion("1.0.0", null, "1.0.0", A));
    }

    [Fact]
    public void The_manifest_hash_is_of_its_bytes()
    {
        var files = new Dictionary<string, byte[]> { ["main.js"] = Pkg.Utf8("export {}"), ["schema.json"] = Pkg.Schema };
        var one = Pkg.Ok(Pkg.Build(Pkg.Plugin(), files));
        var same = Pkg.Ok(Pkg.Build(Pkg.Plugin(), files));
        files["main.js"] = Pkg.Utf8("export const x = 1;");
        var other = Pkg.Ok(Pkg.Build(Pkg.Plugin(), files));
        Assert.Equal(ExtensionStore.ManifestSha256(one), ExtensionStore.ManifestSha256(same));
        Assert.NotEqual(ExtensionStore.ManifestSha256(one), ExtensionStore.ManifestSha256(other));
        Assert.Equal(Pkg.Sha(one.ManifestBytes), ExtensionStore.ManifestSha256(one));
    }
}

// ---- B2: who has a package's files ---------------------------------------------------------------

public class ExtensionFileAccessTests
{
    [Fact]
    public void The_files_of_what_is_on_are_public()
    {
        var theme = Installed.Of(Pkg.Theme(), enabled: true);
        Assert.True(ExtensionRules.IsPublic(theme, theme.Version, safeMode: false));
        var plugin = Installed.Of(Pkg.Plugin(), enabled: true);
        Assert.True(ExtensionRules.IsPublic(plugin, plugin.Version, safeMode: false));
    }

    [Fact]
    public void Anything_else_is_for_admins_only()
    {
        var on = Installed.Of(Pkg.Plugin(), enabled: true);
        Assert.False(ExtensionRules.IsPublic(on, on.Version, safeMode: true));        // safe mode
        Assert.False(ExtensionRules.IsPublic(on, "9.9.9", safeMode: false));            // not the installed version
        var off = Installed.Of(Pkg.Plugin(), enabled: false);
        Assert.False(ExtensionRules.IsPublic(off, off.Version, safeMode: false));      // switched off
        var theme = Installed.Of(Pkg.Theme(), enabled: false);
        Assert.False(ExtensionRules.IsPublic(theme, theme.Version, safeMode: false));  // a theme not in use
        Assert.False(ExtensionRules.IsPublic(null, "1.0.0", safeMode: false));         // not installed
    }
}

// ---- B4: reviewing an update, and what it switches off --------------------------------------------

public class ExtensionUpdateReviewTests
{
    private const string Fp1 = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", Fp2 = "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB";
    private static readonly string MainA = new('1', 64), MainB = new('2', 64);

    private static JsonObject ThemeWithScript()
    {
        var m = Pkg.Theme();
        m["files"] = new JsonObject { ["widgets.js"] = new string('c', 64) };
        m["script"] = "widgets.js";
        return m;
    }

    [Fact]
    public void What_is_off_stays_off_and_nothing_else_goes_off()
    {
        var off = Installed.Of(Pkg.Plugin(), enabled: false);
        Assert.False(ExtensionRules.Disables(off, MainA, Installed.Manifest(Pkg.Plugin()), SignatureResult.Unsigned, MainB));
        Assert.False(ExtensionRules.Disables(null, null, Installed.Manifest(Pkg.Plugin()), SignatureResult.Unsigned, MainB));
    }

    [Fact]
    public void A_new_signer_switches_it_off()
    {
        var signed = Installed.Of(Pkg.Theme(), enabled: true, signature: Installed.Signed(Fp1, trusted: true));
        var theme = Installed.Manifest(Pkg.Theme());
        Assert.True(ExtensionRules.Disables(signed, null, theme, SignatureResult.Unsigned, null));            // signed → unsigned
        Assert.True(ExtensionRules.Disables(signed, null, theme, Installed.Signed(Fp2, trusted: true), null)); // another key
        Assert.False(ExtensionRules.Disables(signed, null, theme, Installed.Signed(Fp1, trusted: true), null));
        var unsigned = Installed.Of(Pkg.Theme(), enabled: true);
        Assert.True(ExtensionRules.Disables(unsigned, null, theme, Installed.Signed(Fp1), null));               // unsigned → signed
        Assert.False(ExtensionRules.Disables(unsigned, null, theme, SignatureResult.Unsigned, null));
    }

    [Fact]
    public void A_theme_that_gains_a_script_goes_off()
    {
        var plain = Installed.Of(Pkg.Theme(), enabled: true);
        Assert.True(ExtensionRules.Disables(plain, null, Installed.Manifest(ThemeWithScript()), SignatureResult.Unsigned, null));
        var scripted = Installed.Of(ThemeWithScript(), enabled: true);
        Assert.False(ExtensionRules.Disables(scripted, null, Installed.Manifest(ThemeWithScript()), SignatureResult.Unsigned, null));
    }

    [Fact]
    public void A_plugin_whose_code_changes_stays_on_only_when_a_trusted_key_signed_it()
    {
        var untrusted = Installed.Of(Pkg.Plugin(), enabled: true, signature: Installed.Signed(Fp1));
        var m = Installed.Manifest(Pkg.Plugin());
        Assert.True(ExtensionRules.Disables(untrusted, MainA, m, Installed.Signed(Fp1), MainB));
        Assert.False(ExtensionRules.Disables(untrusted, MainA, m, Installed.Signed(Fp1), MainA));   // the code is the same
        var trusted = Installed.Of(Pkg.Plugin(), enabled: true, signature: Installed.Signed(Fp1, trusted: true));
        Assert.False(ExtensionRules.Disables(trusted, MainA, m, Installed.Signed(Fp1, trusted: true), MainB));
        var unsigned = Installed.Of(Pkg.Plugin(), enabled: true);
        Assert.True(ExtensionRules.Disables(unsigned, MainA, m, SignatureResult.Unsigned, MainB));
    }

    [Theory]
    [InlineData("1.0.0", "0.9.9", true)]
    [InlineData("1.0.0", "1.0.0", false)]
    [InlineData("1.0.0", "1.0.1", false)]
    [InlineData("1.0.0", "1.0.0-beta", true)]
    [InlineData("1.0.0-beta", "1.0.0", false)]
    [InlineData("1.0.0-alpha.10", "1.0.0-alpha.2", true)]
    [InlineData("1.0.0-alpha.2", "1.0.0-alpha.10", false)]
    [InlineData("1.0.0-alpha", "1.0.0-alpha.1", false)]
    [InlineData("1.0.0-beta", "1.0.0-alpha", true)]
    [InlineData("10.0.0", "9.9.9", true)]
    public void Downgrades_are_told_by_semantic_version(string installed, string version, bool downgrade) =>
        Assert.Equal(downgrade, ExtensionRules.IsDowngrade(installed, version));
}

// ---- B8: the generation ---------------------------------------------------------------------------------

public class ExtensionGenerationTests
{
    [Fact]
    public void The_generation_follows_what_is_stored_and_forced_safe_mode()
    {
        var a = ExtensionStore.Generation("2026-12-22 10:00:00+00/3\n/0/\ntrue/2026-12-22", forced: false);
        Assert.Equal(a, ExtensionStore.Generation("2026-12-22 10:00:00+00/3\n/0/\ntrue/2026-12-22", forced: false));
        Assert.NotEqual(a, ExtensionStore.Generation("2026-12-22 10:00:01+00/3\n/0/\ntrue/2026-12-22", forced: false));   // an update
        Assert.NotEqual(a, ExtensionStore.Generation("2026-12-22 10:00:00+00/2\n/0/\ntrue/2026-12-22", forced: false));   // a removal
        Assert.NotEqual(a, ExtensionStore.Generation("2026-12-22 10:00:00+00/3\n/1/AB\ntrue/2026-12-22", forced: false)); // a trusted key
        Assert.NotEqual(a, ExtensionStore.Generation("2026-12-22 10:00:00+00/3\n/0/\ntrue/2026-12-22", forced: true));     // forced safe mode
        Assert.Matches("^[0-9a-f]{20}$", a);
    }
}
