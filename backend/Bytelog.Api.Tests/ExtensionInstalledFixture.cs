using System.Text.Json.Nodes;
using Bytelog.Api.Extensions;

namespace Bytelog.Api.Tests;

/// <summary>Installed extensions built in memory, for the rules that look at what is installed.</summary>
internal static class Installed
{
    public static ExtensionManifest Manifest(JsonObject m)
    {
        if (m["kind"]!.GetValue<string>() == "plugin" && m["files"] is null) m["files"] = Pkg.Listing();
        Assert.True(ExtensionManifestReader.TryRead(m, out var manifest, out var error), error);
        return manifest;
    }

    public static InstalledExtension Of(JsonObject m, bool enabled = false, SignatureResult? signature = null,
        IReadOnlyDictionary<string, string>? fileShas = null)
    {
        var manifest = Manifest(m);
        var files = (fileShas ?? manifest.Files).ToDictionary(kv => kv.Key,
            kv => new ExtensionFileInfo(kv.Key, 1, kv.Value, "sha384-x", "text/plain"), StringComparer.Ordinal);
        return new InstalledExtension(manifest.Kind, manifest.Id, manifest.Version, manifest.Name, manifest, false, enabled, [],
            signature, DateTimeOffset.UnixEpoch, DateTimeOffset.UnixEpoch, files);
    }

    public static SignatureResult Signed(string fingerprint, bool trusted = false) =>
        new(SignatureStatus.Valid, fingerprint[^16..], fingerprint, [], trusted, DateTimeOffset.UnixEpoch);
}
