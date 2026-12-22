using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json.Nodes;
using Bytelog.Api.Docs;
using Bytelog.Api.Extensions;
using Org.BouncyCastle.Bcpg;
using Org.BouncyCastle.Bcpg.OpenPgp;
using Org.BouncyCastle.Crypto.Generators;
using Org.BouncyCastle.Crypto.Parameters;
using Org.BouncyCastle.Math;
using Org.BouncyCastle.Security;

namespace Bytelog.Api.Tests;

/// <summary>Packages built in memory: a manifest (its files listed with their hashes) and the files.</summary>
internal static class Pkg
{
    public static string Sha(byte[] b) => Convert.ToHexStringLower(SHA256.HashData(b));
    public static byte[] Utf8(string s) => Encoding.UTF8.GetBytes(s);

    public static JsonObject Theme(string id = "sunset") => new()
    {
        ["bytelog"] = 1, ["kind"] = "theme", ["id"] = id, ["name"] = "Sunset", ["version"] = "1.2.3",
        ["author"] = new JsonObject { ["name"] = "Kim" },
    };

    public static JsonObject Plugin(string id = "chart") => new()
    {
        ["bytelog"] = 1, ["kind"] = "plugin", ["id"] = id, ["name"] = "Chart", ["version"] = "0.1.0",
        ["author"] = new JsonObject { ["name"] = "Lee" },
        ["main"] = "main.js",
        ["blocks"] = new JsonArray(new JsonObject
        {
            ["name"] = "bar", ["label"] = new JsonObject { ["ko"] = "막대", ["en"] = "Bar" },
            ["view"] = $"{id}-bar-view", ["editor"] = $"{id}-bar-editor", ["schema"] = "schema.json",
            ["initial"] = new JsonObject { ["values"] = new JsonArray() },
        }),
    };

    /// <summary>The block schema of <see cref="Plugin"/>.</summary>
    public static readonly byte[] Schema = Utf8("""{"type":"object","properties":{"values":{"type":"array"}}}""");

    /// <summary>A plugin manifest's file listing without the files: its main module and its block schema.</summary>
    public static JsonObject Listing() => new() { ["main.js"] = new string('b', 64), ["schema.json"] = new string('c', 64) };

    /// <summary>The manifest with every file listed (unless <paramref name="list"/> says otherwise).</summary>
    public static byte[] Manifest(JsonObject manifest, IDictionary<string, byte[]> files, Func<string, bool>? list = null)
    {
        var listed = new JsonObject();
        foreach (var (path, content) in files)
            if (list?.Invoke(path) ?? true) listed[path] = Sha(content);
        if (!manifest.ContainsKey("files")) manifest["files"] = listed;
        return Utf8(manifest.ToJsonString());
    }

    public static byte[] Zip(IEnumerable<(string Path, byte[] Content)> entries, CompressionLevel level = CompressionLevel.Optimal)
    {
        using var ms = new MemoryStream();
        using (var zip = new ZipArchive(ms, ZipArchiveMode.Create, leaveOpen: true))
        {
            foreach (var (path, content) in entries)
            {
                var e = zip.CreateEntry(path, level);
                using var s = e.Open();
                s.Write(content);
            }
        }
        return ms.ToArray();
    }

    /// <summary>A whole package: manifest.json first, then the files, then any extra entries.</summary>
    public static byte[] Build(JsonObject manifest, Dictionary<string, byte[]> files, params (string, byte[])[] extra)
    {
        var m = Manifest(manifest, files);
        return Zip([("manifest.json", m), .. files.Select(kv => (kv.Key, kv.Value)), .. extra]);
    }

    public static ExtensionPackage Ok(byte[] zip)
    {
        Assert.True(ExtensionPackageReader.TryRead(zip, out var p, out var error), error);
        return p;
    }

    public static string Error(byte[] zip)
    {
        Assert.False(ExtensionPackageReader.TryRead(zip, out _, out var error));
        return error;
    }
}

public class ExtensionManifestTests
{
    private static ExtensionManifest Ok(JsonObject m)
    {
        Assert.True(ExtensionManifestReader.TryRead(Pkg.Utf8(m.ToJsonString()), out var manifest, out var error), error);
        return manifest;
    }

    private static string Error(JsonObject m)
    {
        Assert.False(ExtensionManifestReader.TryRead(Pkg.Utf8(m.ToJsonString()), out _, out var error));
        return error;
    }

    private static JsonObject With(JsonObject m, string key, JsonNode? value)
    {
        m[key] = value;
        return m;
    }

    [Fact]
    public void A_theme_manifest_is_read_and_normalized()
    {
        var m = Pkg.Theme();
        m["name"] = "  Sun\u0000set  ";
        m["description"] = "Warm\r\ncolors";
        m["author"] = new JsonObject { ["name"] = " Kim ", ["email"] = "kim@example.com", ["url"] = "https://kim.example" };
        m["files"] = new JsonObject { ["theme.css"] = new string('a', 64) };
        m["style"] = "theme.css";
        m["tokens"] = JsonNode.Parse("""{"accent":{"light":"#ABCDEF","dark":"#123"},"radius":"4px"}""");
        m["layout"] = JsonNode.Parse("""{"sidebar":"left"}""");
        m["variables"] = JsonNode.Parse("""
            {"brand":{"type":"color","default":"#8B4A2B","dark":"#d08a5f","label":{"ko":"브랜드 색","en":"Brand","ja":"ブランド"}},
             "gap":{"type":"length","default":"2rem","label":"Gap"},
             "style":{"type":"enum","options":["plain","boxed"],"default":"plain"},
             "rounded":{"type":"boolean","default":true},
             "footer":{"type":"text","default":""}}
            """);
        var r = Ok(m);
        Assert.Equal("Sunset", r.Name);
        Assert.Equal("Warm\ncolors", r.Description);
        Assert.Equal("Kim", r.Author.Name);
        Assert.Equal("#abcdef", r.Tokens["accent"]["light"]!.GetValue<string>());
        Assert.Equal("left", r.Layout["sidebar"]);
        Assert.Equal(5, r.Variables.Count);
        Assert.Equal("#8b4a2b", r.Variables[0].Default["light"]!.GetValue<string>());
        // Stable: the stored form reads back the same.
        var again = Ok(r.ToJson());
        Assert.Equal(r.ToJson().ToJsonString(), again.ToJson().ToJsonString());
        // The variables keep their order even where object keys do not (jsonb sorts them).
        var shuffled = r.ToJson();
        var vars = shuffled["variables"]!.AsObject();
        var sorted = new JsonObject();
        foreach (var (k, v) in vars.OrderBy(kv => kv.Key, StringComparer.Ordinal).ToList()) { vars.Remove(k); sorted[k] = v; }
        shuffled["variables"] = sorted;
        Assert.Equal(["brand", "gap", "style", "rounded", "footer"], Ok(shuffled).Variables.Select(v => v.Name));
    }

    [Fact]
    public void A_plugin_manifest_is_read()
    {
        var m = Pkg.Plugin();
        m["files"] = Pkg.Listing();
        var r = Ok(m);
        Assert.Equal("main.js", r.Main);
        Assert.Equal("chart-bar-view", r.Blocks[0].View);
        Assert.Equal("schema.json", r.Blocks[0].Schema);
        Assert.Equal(r.ToJson().ToJsonString(), Ok(r.ToJson()).ToJson().ToJsonString());
    }

    public static TheoryData<JsonObject, string> FieldErrors() => new()
    {
        { With(Pkg.Theme(), "bytelog", 2), "extension.unsupported" },
        { With(Pkg.Theme(), "bytelog", null), "extension.unsupported" },
        { With(Pkg.Theme(), "kind", "skin"), "extension.manifest_invalid|kind" },
        { With(Pkg.Theme(), "id", "Sunset"), "extension.manifest_invalid|id" },
        { With(Pkg.Theme(), "id", "a"), "extension.manifest_invalid|id" },
        { With(Pkg.Theme(), "name", "   "), "extension.manifest_invalid|name" },
        { With(Pkg.Theme(), "name", new string('x', 61)), "extension.manifest_invalid|name" },
        { With(Pkg.Theme(), "version", "1.2"), "extension.manifest_invalid|version" },
        { With(Pkg.Theme(), "version", "1.2.3-" + new string('a', 21)), "extension.manifest_invalid|version" },
        { With(Pkg.Theme(), "description", new string('x', 301)), "extension.manifest_invalid|description" },
        { With(Pkg.Theme(), "author", new JsonObject()), "extension.manifest_invalid|author.name" },
        { With(Pkg.Theme(), "author", new JsonObject { ["name"] = "a", ["url"] = "javascript:alert(1)" }), "extension.manifest_invalid|author.url" },
        { With(Pkg.Theme(), "homepage", "ftp://example.com"), "extension.manifest_invalid|homepage" },
        { With(Pkg.Theme(), "style", "theme.css"), "extension.manifest_invalid|style" },
        { With(Pkg.Theme(), "files", new JsonObject { ["a.js"] = "XYZ" }), "extension.manifest_invalid|files.a.js" },
        { With(Pkg.Theme(), "files", new JsonObject { ["../a.js"] = new string('a', 64) }), "extension.bad_path|../a.js" },
        { With(Pkg.Theme(), "files", new JsonObject { ["a.exe"] = new string('a', 64) }), "extension.bad_path|a.exe" },
        { With(Pkg.Theme(), "tokens", JsonNode.Parse("""{"accent":"#fff"}""")), "extension.manifest_invalid|tokens.accent" },
        { With(Pkg.Theme(), "tokens", JsonNode.Parse("""{"glow":{"light":"#fff","dark":"#000"}}""")), "extension.manifest_invalid|tokens.glow" },
        { With(Pkg.Theme(), "tokens", JsonNode.Parse("""{"radius":"8px;color:red"}""")), "extension.manifest_invalid|tokens.radius" },
        { With(Pkg.Theme(), "layout", JsonNode.Parse("""{"header":"floating"}""")), "extension.manifest_invalid|layout.header" },
        { With(Pkg.Theme(), "variables", JsonNode.Parse("""{"Brand":{"type":"color","default":"#fff"}}""")), "extension.manifest_invalid|variables.Brand" },
        { With(Pkg.Theme(), "variables", JsonNode.Parse("""{"brand":{"type":"color","default":"red"}}""")), "extension.manifest_invalid|variables.brand.default" },
        { With(Pkg.Theme(), "variables", JsonNode.Parse("""{"x":{"type":"enum","options":["a"],"default":"b"}}""")), "extension.manifest_invalid|variables.x.default" },
        { With(Pkg.Theme(), "variables", JsonNode.Parse("""{"x":{"type":"enum","options":["A"]}}""")), "extension.manifest_invalid|variables.x.options" },
        { With(Pkg.Theme(), "variables", JsonNode.Parse("""{"x":{"type":"text","default":"x","label":{"fr":"x"}}}""")), "extension.manifest_invalid|variables.x.label" },
        { With(Pkg.Theme(), "variables", JsonNode.Parse("""{"x":{"type":"font"}}""")), "extension.manifest_invalid|variables.x.type" },
        { With(Pkg.Plugin(), "main", null), "extension.manifest_invalid|main" },
        { With(Pkg.Plugin(), "blocks", new JsonArray()), "extension.manifest_invalid|blocks" },
    };

    [Theory]
    [MemberData(nameof(FieldErrors))]
    public void Field_errors_name_the_field(JsonObject manifest, string error)
    {
        if (manifest["kind"]?.GetValue<string>() == "plugin" && manifest["main"] is not null)
            manifest["files"] = Pkg.Listing();
        Assert.Equal(error, Error(manifest));
    }

    [Fact]
    public void A_block_names_custom_elements_of_its_own_plugin()
    {
        var m = Pkg.Plugin();
        m["files"] = Pkg.Listing();
        m["blocks"]![0]!["view"] = "other-bar-view";
        Assert.Equal("extension.manifest_invalid|blocks[0].view", Error(m));

        m = Pkg.Plugin();
        m["files"] = Pkg.Listing();
        m["blocks"]!.AsArray().Add(m["blocks"]![0]!.DeepClone());
        Assert.Equal("extension.manifest_invalid|blocks[1].name", Error(m));

        m = Pkg.Plugin();
        m["files"] = Pkg.Listing();
        m["blocks"]![0]!["initial"] = new JsonObject { ["x"] = new string('a', 5000) };
        Assert.Equal("extension.manifest_invalid|blocks[0].initial", Error(m));
    }

    [Theory]
    [InlineData("theme.css", true)]
    [InlineData("assets/fonts/a-b.c.woff2", true)]
    [InlineData("assets/fonts/a_b.woff2", true)]
    [InlineData("assets/a.png", true)]
    [InlineData("../theme.css", false)]
    [InlineData("a/../theme.css", false)]
    [InlineData("a//theme.css", false)]
    [InlineData("/theme.css", false)]
    [InlineData("Theme.css", false)]
    [InlineData("a/./b.css", false)]
    [InlineData("a\\b.css", false)]
    [InlineData("theme", false)]
    [InlineData("manifest.json", false)]
    [InlineData("templates/header.liquid", true)]
    public void File_paths_follow_the_rules(string path, bool ok)
    {
        Assert.Equal(ok, ExtensionManifestReader.IsValidFilePath(path));
    }

    [Fact]
    public void Theme_templates_are_the_liquid_files_under_templates()
    {
        var m = Pkg.Theme();
        m["files"] = new JsonObject
        {
            ["templates/header.liquid"] = new string('a', 64),
            ["templates/partials/meta.liquid"] = new string('b', 64),
            ["widgets.js"] = new string('c', 64),
        };
        m["script"] = "widgets.js";
        var r = Ok(m);
        Assert.Equal(["header", "partials/meta"], r.Templates.Keys);
        Assert.Equal("templates/partials/meta.liquid", r.Templates["partials/meta"]);
        Assert.Equal("widgets.js", r.Script);
        Assert.Equal("widgets.js", Ok(r.ToJson()).Script);
    }

    [Theory]
    [InlineData("templates/sidebar.liquid", "extension.manifest_invalid|templates")]
    [InlineData("templates/partials/1meta.liquid", "extension.manifest_invalid|templates")]
    [InlineData("templates/partials/a.b.liquid", "extension.manifest_invalid|templates")]
    [InlineData("templates/partials/Meta.liquid", "extension.bad_path|templates/partials/Meta.liquid")]
    [InlineData("templates/deep/header.liquid", "extension.manifest_invalid|templates")]
    [InlineData("header.liquid", "extension.bad_path|header.liquid")]
    [InlineData("views/header.liquid", "extension.bad_path|views/header.liquid")]
    public void Template_names_are_checked(string path, string error)
    {
        var m = Pkg.Theme();
        m["files"] = new JsonObject { [path] = new string('a', 64) };
        Assert.Equal(error, Error(m));
    }

    [Fact]
    public void Templates_are_limited_and_only_for_themes()
    {
        var m = Pkg.Theme();
        var files = new JsonObject();
        for (var i = 0; i < 25; i++) files[$"templates/partials/p{i}.liquid"] = new string('a', 64);
        m["files"] = files;
        Assert.Equal("extension.manifest_invalid|templates", Error(m));

        var p = Pkg.Plugin();
        p["files"] = new JsonObject { ["main.js"] = new string('b', 64), ["templates/header.liquid"] = new string('a', 64) };
        Assert.Equal("extension.bad_path|templates/header.liquid", Error(p));

        var t = Pkg.Theme();
        t["files"] = new JsonObject { ["w.css"] = new string('a', 64) };
        t["script"] = "w.css";
        Assert.Equal("extension.manifest_invalid|script", Error(t));
    }
}

public class ExtensionPackageTests
{
    private static Dictionary<string, byte[]> PluginFiles() => new()
    {
        ["main.js"] = Pkg.Utf8("export default {};"),
        ["style.css"] = Pkg.Utf8(".x{color:red}"),
        ["schema.json"] = Pkg.Schema,
    };

    [Fact]
    public void A_good_package_is_read_with_hashes_and_integrity()
    {
        var m = Pkg.Plugin();
        m["style"] = "style.css";
        var p = Pkg.Ok(Pkg.Build(m, PluginFiles()));
        Assert.Equal("chart", p.Manifest.Id);
        Assert.Equal(3, p.Files.Count);
        var main = p.Files.Single(f => f.Path == "main.js");
        Assert.Equal("text/javascript; charset=utf-8", main.ContentType);
        Assert.StartsWith("sha384-", main.Integrity);
        Assert.Equal(Pkg.Sha(main.Content), main.Sha256);
        Assert.Null(p.Signature);
    }

    [Fact]
    public void Directory_entries_are_skipped()
    {
        var files = PluginFiles();
        var zip = Pkg.Zip([("assets/", []), ("manifest.json", Pkg.Manifest(Pkg.Plugin(), files)), .. files.Select(kv => (kv.Key, kv.Value))]);
        Pkg.Ok(zip);
    }

    [Fact]
    public void Files_must_be_listed_present_and_match()
    {
        var files = PluginFiles();
        // Not listed.
        var unlisted = Pkg.Zip([("manifest.json", Pkg.Manifest(Pkg.Plugin(), files, p => p != "style.css")), .. files.Select(kv => (kv.Key, kv.Value))]);
        Assert.Equal("extension.unlisted_file|style.css", Pkg.Error(unlisted));
        // Listed, not there.
        var missing = Pkg.Zip([("manifest.json", Pkg.Manifest(Pkg.Plugin(), files)), ("main.js", files["main.js"])]);
        Assert.Equal("extension.missing_file|style.css", Pkg.Error(missing));
        // Other bytes.
        var changed = Pkg.Zip([("manifest.json", Pkg.Manifest(Pkg.Plugin(), files)), ("main.js", Pkg.Utf8("alert(1)")), ("style.css", files["style.css"])]);
        Assert.Equal("extension.hash_mismatch|main.js", Pkg.Error(changed));
    }

    [Theory]
    [InlineData("../evil.js")]
    [InlineData("/etc/passwd.txt")]
    [InlineData("a//b.js")]
    [InlineData("Main.js")]
    [InlineData("run.sh")]
    public void Entries_with_bad_paths_are_refused(string path)
    {
        var files = PluginFiles();
        var zip = Pkg.Build(Pkg.Plugin(), files, (path, Pkg.Utf8("x")));
        Assert.Equal($"extension.bad_path|{path}", Pkg.Error(zip));
    }

    [Fact]
    public void Duplicate_entries_are_refused()
    {
        var files = PluginFiles();
        var zip = Pkg.Build(Pkg.Plugin(), files, ("main.js", files["main.js"]));
        Assert.Equal("extension.bad_path|main.js", Pkg.Error(zip));
    }

    [Fact]
    public void Zip_level_problems()
    {
        Assert.Equal("extension.not_zip", Pkg.Error(Pkg.Utf8("hello, not a zip")));
        Assert.Equal("extension.manifest_missing", Pkg.Error(Pkg.Zip([("main.js", Pkg.Utf8("x"))])));
        Assert.Equal("extension.manifest_invalid", Pkg.Error(Pkg.Zip([("manifest.json", Pkg.Utf8("{oops"))])));
        Assert.Equal("extension.too_many_files",
            Pkg.Error(Pkg.Zip(Enumerable.Range(0, 33).Select(i => ($"f{i}.txt", Pkg.Utf8("x"))))));
        Assert.Equal("extension.too_large", Pkg.Error(new byte[ExtensionPackageReader.MaxPackageBytes + 1]));
    }

    [Fact]
    public void Size_limits_count_what_decompresses()
    {
        // One file over 1 MiB (zeros: the zip itself is tiny).
        var big = new byte[ExtensionPackageReader.MaxFileBytes + 1];
        var files = PluginFiles();
        files["big.txt"] = big;
        Assert.Equal("extension.file_too_large|big.txt", Pkg.Error(Pkg.Build(Pkg.Plugin(), files)));

        // Five files just under the limit: more than 4 MiB in all.
        files = PluginFiles();
        for (var i = 0; i < 5; i++) files[$"part{i}.txt"] = new byte[ExtensionPackageReader.MaxFileBytes - 10];
        Assert.Equal("extension.too_large", Pkg.Error(Pkg.Build(Pkg.Plugin(), files)));

        // The manifest has its own limit.
        var m = Pkg.Plugin();
        m["description"] = "x";
        m["padding"] = new string(' ', ExtensionPackageReader.MaxManifestBytes);
        var bytes = Pkg.Manifest(m, PluginFiles());
        Assert.Equal("extension.file_too_large|manifest.json",
            Pkg.Error(Pkg.Zip([("manifest.json", bytes), .. PluginFiles().Select(kv => (kv.Key, kv.Value))])));
    }

    /// <summary>
    /// A zip bomb that lies about its size: the declared sizes are made tiny, the data is not. However
    /// the zip reader treats the lie (stops at the declared size, or fails), the package is refused and
    /// never more than the limit is read.
    /// </summary>
    [Theory]
    [InlineData(10u)]
    [InlineData(0u)]
    [InlineData(uint.MaxValue)]
    public void Declared_sizes_are_not_believed(uint declared)
    {
        var files = PluginFiles();
        files["bomb.txt"] = new byte[3 * 1024 * 1024];
        var zip = Pkg.Build(Pkg.Plugin(), files);
        PatchUncompressedSize(zip, "bomb.txt", declared);
        var error = Pkg.Error(zip);
        Assert.True(error is "extension.file_too_large|bomb.txt" or "extension.not_zip" or "extension.hash_mismatch|bomb.txt", error);
    }

    /// <summary>Sets an entry's uncompressed size in its local header and the central directory.</summary>
    private static void PatchUncompressedSize(byte[] zip, string name, uint size)
    {
        var nameBytes = Encoding.ASCII.GetBytes(name);
        for (var i = 0; i + 46 < zip.Length; i++)
        {
            var sig = BitConverter.ToUInt32(zip, i);
            if (sig == 0x04034b50 && Matches(zip, i + 30, nameBytes, BitConverter.ToUInt16(zip, i + 26)))
                BitConverter.GetBytes(size).CopyTo(zip, i + 22);
            else if (sig == 0x02014b50 && Matches(zip, i + 46, nameBytes, BitConverter.ToUInt16(zip, i + 28)))
                BitConverter.GetBytes(size).CopyTo(zip, i + 24);
        }

        static bool Matches(byte[] zip, int at, byte[] name, int length) =>
            length == name.Length && at + length <= zip.Length && zip.AsSpan(at, length).SequenceEqual(name);
    }

    [Fact]
    public void Block_schemas_must_be_json_schemas()
    {
        var m = Pkg.Plugin();
        m["blocks"]![0]!["schema"] = "schema.json";
        var files = PluginFiles();
        files["schema.json"] = Pkg.Utf8("""{"type":"object","properties":{"values":{"type":"array"}}}""");
        Pkg.Ok(Pkg.Build((JsonObject)m.DeepClone(), files));

        files["schema.json"] = Pkg.Utf8("""{"type":"objekt"}""");
        Assert.Equal("extension.schema_invalid|schema.json", Pkg.Error(Pkg.Build((JsonObject)m.DeepClone(), files)));
        files["schema.json"] = Pkg.Utf8("not json");
        Assert.Equal("extension.schema_invalid|schema.json", Pkg.Error(Pkg.Build((JsonObject)m.DeepClone(), files)));
    }

    [Fact]
    public void Templates_are_utf8_text_of_limited_size()
    {
        var files = new Dictionary<string, byte[]>
        {
            ["templates/header.liquid"] = Pkg.Utf8("<header>{{ site.name }}</header>"),
            ["widgets.js"] = Pkg.Utf8("customElements.define('x-y', class extends HTMLElement {});"),
        };
        var m = Pkg.Theme();
        m["script"] = "widgets.js";
        var p = Pkg.Ok(Pkg.Build((JsonObject)m.DeepClone(), files));
        Assert.Equal("text/plain; charset=utf-8", p.Files.Single(f => f.Path == "templates/header.liquid").ContentType);

        files["templates/header.liquid"] = new byte[ExtensionPackageReader.MaxTemplateBytes + 1];
        Assert.Equal("extension.file_too_large|templates/header.liquid", Pkg.Error(Pkg.Build((JsonObject)m.DeepClone(), files)));

        files["templates/header.liquid"] = [0x3c, 0xff, 0xfe, 0x3e];
        Assert.Equal("extension.manifest_invalid|files.templates/header.liquid", Pkg.Error(Pkg.Build((JsonObject)m.DeepClone(), files)));
    }
}

public class ExtensionSignatureTests
{
    private static readonly DateTimeOffset Now = new(2026, 12, 22, 12, 0, 0, TimeSpan.Zero);
    private static readonly byte[] Manifest = Pkg.Utf8("""{"bytelog":1,"kind":"theme","id":"sunset"}""");

    private sealed record Key(PgpPublicKeyRing Public, PgpPrivateKey Signer, long SignerId, string Armored);

    /// <param name="backSign">The signing subkey signs its binding back (a primary key binding signature).</param>
    /// <param name="subkeyFlags">The key flags the subkey is bound with.</param>
    private static Key MakeKey(DateTime created, long? validSeconds = null, bool signWithSubkey = false, bool backSign = true,
        int subkeyFlags = PgpKeyFlags.CanSign, string userId = "Theme Author <author@example.com>")
    {
        var random = new SecureRandom();
        PgpKeyPair Pair(DateTime at)
        {
            var gen = new RsaKeyPairGenerator();
            gen.Init(new RsaKeyGenerationParameters(BigInteger.ValueOf(0x10001), random, 1024, 12));
            return new PgpKeyPair(PublicKeyAlgorithmTag.RsaGeneral, gen.GenerateKeyPair(), at);
        }
        var master = Pair(created);
        var hashed = new PgpSignatureSubpacketGenerator();
        hashed.SetKeyFlags(false, PgpKeyFlags.CanSign | PgpKeyFlags.CanCertify);
        if (validSeconds is { } v) hashed.SetKeyExpirationTime(false, v);
        var rings = new PgpKeyRingGenerator(PgpSignature.PositiveCertification, master, userId,
            SymmetricKeyAlgorithmTag.Aes256, "pw".ToCharArray(), true, hashed.Generate(), null, random);
        PgpKeyPair? sub = null;
        if (signWithSubkey)
        {
            sub = Pair(created);
            var subHashed = new PgpSignatureSubpacketGenerator();
            subHashed.SetKeyFlags(false, subkeyFlags);
            if (backSign) rings.AddSubKey(sub, subHashed.Generate(), null, HashAlgorithmTag.Sha256, HashAlgorithmTag.Sha256);
            else rings.AddSubKey(sub, subHashed.Generate(), null);
        }
        var pub = rings.GeneratePublicKeyRing();
        var signer = sub ?? master;
        return new Key(pub, signer.PrivateKey, signer.KeyId, Armor(pub.Encode));
    }

    private static string Armor(Action<Stream> encode)
    {
        using var ms = new MemoryStream();
        using (var a = new ArmoredOutputStream(ms)) encode(a);
        return Encoding.ASCII.GetString(ms.ToArray());
    }

    private static byte[] Sign(Key key, byte[] data, DateTime? at = null, HashAlgorithmTag hash = HashAlgorithmTag.Sha256)
    {
        var gen = new PgpSignatureGenerator(PublicKeyAlgorithmTag.RsaGeneral, hash);
        gen.InitSign(PgpSignature.BinaryDocument, key.Signer);
        var sub = new PgpSignatureSubpacketGenerator();
        sub.SetSignatureCreationTime(false, at ?? Now.UtcDateTime.AddMinutes(-5));
        sub.SetIssuerKeyID(false, key.SignerId);
        gen.SetHashedSubpackets(sub.Generate());
        gen.Update(data);
        var sig = gen.Generate();
        return Pkg.Utf8(Armor(sig.Encode));
    }

    private static readonly DateTime Created = Now.UtcDateTime.AddDays(-30);

    [Fact]
    public void Unsigned_packages_say_so()
    {
        var r = ExtensionSignature.Verify(Manifest, null, null, [], Now);
        Assert.Null(r.Error);
        Assert.Equal(SignatureStatus.Unsigned, r.Result.Status);
    }

    [Fact]
    public void A_signature_by_a_trusted_key_is_valid_and_trusted()
    {
        var key = MakeKey(Created);
        var r = ExtensionSignature.Verify(Manifest, Sign(key, Manifest), null, [key.Armored], Now);
        Assert.Null(r.Error);
        Assert.Equal(SignatureStatus.Valid, r.Result.Status);
        Assert.True(r.Result.Trusted);
        Assert.Equal(((ulong)key.SignerId).ToString("X16"), r.Result.KeyId);
        Assert.Equal(Convert.ToHexString(key.Public.GetPublicKey().GetFingerprint()), r.Result.Fingerprint);
        Assert.Equal(["Theme Author <author@example.com>"], r.Result.UserIds);
        Assert.NotNull(r.Result.SignedAt);
        Assert.Null(r.SignerRing);
    }

    [Fact]
    public void A_signature_by_the_packages_own_key_is_valid_but_not_trusted()
    {
        var key = MakeKey(Created);
        var r = ExtensionSignature.Verify(Manifest, Sign(key, Manifest), Pkg.Utf8(key.Armored), [], Now);
        Assert.Null(r.Error);
        Assert.Equal(SignatureStatus.Valid, r.Result.Status);
        Assert.False(r.Result.Trusted);
        Assert.NotNull(r.SignerRing);
        Assert.Equal(r.Result.Fingerprint, r.SignerRing!.Fingerprint);
        // What the admin may add to the trusted keys reads back as the same key.
        Assert.Equal(r.Result.Fingerprint, ExtensionSignature.ParseKey(r.SignerRing.Armored)!.Fingerprint);
    }

    [Fact]
    public void A_subkey_signature_is_verified_through_its_primary_key()
    {
        var key = MakeKey(Created, signWithSubkey: true);
        var r = ExtensionSignature.Verify(Manifest, Sign(key, Manifest), null, [key.Armored], Now);
        Assert.Null(r.Error);
        Assert.Equal(SignatureStatus.Valid, r.Result.Status);
        Assert.Equal(((ulong)key.SignerId).ToString("X16"), r.Result.KeyId);
        Assert.Equal(Convert.ToHexString(key.Public.GetPublicKey().GetFingerprint()), r.Result.Fingerprint);
    }

    [Fact]
    public void A_key_found_nowhere_is_unknown()
    {
        var key = MakeKey(Created);
        var other = MakeKey(Created);
        var r = ExtensionSignature.Verify(Manifest, Sign(key, Manifest), Pkg.Utf8(other.Armored), [other.Armored], Now);
        Assert.Null(r.Error);
        Assert.Equal(SignatureStatus.UnknownKey, r.Result.Status);
        Assert.Equal(((ulong)key.SignerId).ToString("X16"), r.Result.KeyId);
        Assert.Null(r.Result.Fingerprint);
    }

    [Fact]
    public void Changed_bytes_make_it_invalid()
    {
        var key = MakeKey(Created);
        var signature = Sign(key, Manifest);
        var changed = Pkg.Utf8("""{"bytelog":1,"kind":"theme","id":"sunsex"}""");
        var r = ExtensionSignature.Verify(changed, signature, Pkg.Utf8(key.Armored), [], Now);
        Assert.Equal("extension.signature_invalid", r.Error);
        Assert.Equal(SignatureStatus.Invalid, r.Result.Status);
    }

    [Fact]
    public void A_broken_signature_is_invalid()
    {
        var key = MakeKey(Created);
        var r = ExtensionSignature.Verify(Manifest, Pkg.Utf8("-----BEGIN PGP SIGNATURE-----\n\nnope\n-----END PGP SIGNATURE-----\n"),
            Pkg.Utf8(key.Armored), [], Now);
        Assert.Equal("extension.signature_invalid", r.Error);
    }

    [Fact]
    public void An_expired_key_is_invalid()
    {
        // Made two years ago, good for a day; the signature was made while it was good.
        var created = Now.UtcDateTime.AddYears(-2);
        var key = MakeKey(created, validSeconds: 24 * 3600);
        var r = ExtensionSignature.Verify(Manifest, Sign(key, Manifest, created.AddHours(1)), null, [key.Armored], Now);
        Assert.Equal("extension.signature_invalid", r.Error);
        Assert.Equal(SignatureStatus.Invalid, r.Result.Status);

        // Still good: fine.
        var fresh = MakeKey(Created, validSeconds: 365L * 24 * 3600);
        Assert.Null(ExtensionSignature.Verify(Manifest, Sign(fresh, Manifest), null, [fresh.Armored], Now).Error);
    }

    [Fact]
    public void A_broken_public_key_is_refused()
    {
        var r = ExtensionSignature.Verify(Manifest, null, Pkg.Utf8("-----BEGIN PGP PUBLIC KEY BLOCK-----\n\nAAAA\n-----END PGP PUBLIC KEY BLOCK-----\n"), [], Now);
        Assert.Equal("extension.key_invalid", r.Error);
        Assert.Equal("extension.key_invalid", ExtensionSignature.Verify(Manifest, null, Pkg.Utf8("hello"), [], Now).Error);
        Assert.Null(ExtensionSignature.ParseKey("not a key"));
    }

    [Theory]
    [InlineData(HashAlgorithmTag.Sha1)]
    [InlineData(HashAlgorithmTag.MD5)]
    [InlineData(HashAlgorithmTag.RipeMD160)]
    [InlineData(HashAlgorithmTag.Sha224)]
    public void A_signature_with_a_weak_hash_is_invalid(HashAlgorithmTag hash)
    {
        var key = MakeKey(Created);
        var r = ExtensionSignature.Verify(Manifest, Sign(key, Manifest, hash: hash), null, [key.Armored], Now);
        Assert.Equal("extension.signature_invalid", r.Error);
        Assert.Equal(SignatureStatus.Invalid, r.Result.Status);
    }

    [Theory]
    [InlineData(HashAlgorithmTag.Sha384)]
    [InlineData(HashAlgorithmTag.Sha512)]
    public void A_signature_with_a_strong_hash_is_valid(HashAlgorithmTag hash)
    {
        var key = MakeKey(Created);
        Assert.Equal(SignatureStatus.Valid,
            ExtensionSignature.Verify(Manifest, Sign(key, Manifest, hash: hash), null, [key.Armored], Now).Result.Status);
    }

    [Fact]
    public void A_signature_dated_more_than_a_day_ahead_is_invalid()
    {
        var key = MakeKey(Created);
        var ahead = ExtensionSignature.Verify(Manifest, Sign(key, Manifest, Now.UtcDateTime.AddDays(1).AddMinutes(5)), null, [key.Armored], Now);
        Assert.Equal("extension.signature_invalid", ahead.Error);
        Assert.Equal(SignatureStatus.Invalid, ahead.Result.Status);
        // A clock a little ahead is fine.
        var near = ExtensionSignature.Verify(Manifest, Sign(key, Manifest, Now.UtcDateTime.AddHours(3)), null, [key.Armored], Now);
        Assert.Null(near.Error);
    }

    [Fact]
    public void A_subkey_that_never_signed_its_binding_back_is_invalid()
    {
        var key = MakeKey(Created, signWithSubkey: true, backSign: false);
        var r = ExtensionSignature.Verify(Manifest, Sign(key, Manifest), null, [key.Armored], Now);
        Assert.Equal("extension.signature_invalid", r.Error);
        Assert.Equal(SignatureStatus.Invalid, r.Result.Status);
    }

    [Fact]
    public void A_subkey_not_flagged_for_signing_is_invalid()
    {
        var key = MakeKey(Created, signWithSubkey: true, subkeyFlags: PgpKeyFlags.CanEncryptCommunications | PgpKeyFlags.CanEncryptStorage);
        var r = ExtensionSignature.Verify(Manifest, Sign(key, Manifest), null, [key.Armored], Now);
        Assert.Equal("extension.signature_invalid", r.Error);
    }

    /// <summary>The key's ring with one more user id on its primary key, certified by <paramref name="certifier"/>.</summary>
    private static string WithUserId(Key key, string userId, PgpPrivateKey certifier, PgpPublicKey certifierPublic)
    {
        var master = key.Public.GetPublicKey();
        var gen = new PgpSignatureGenerator(certifierPublic.Algorithm, HashAlgorithmTag.Sha256);
        gen.InitSign(PgpSignature.PositiveCertification, certifier);
        var sub = new PgpSignatureSubpacketGenerator();
        sub.SetSignatureCreationTime(false, Created.AddMinutes(1));
        sub.SetIssuerKeyID(false, certifierPublic.KeyId);
        gen.SetHashedSubpackets(sub.Generate());
        var cert = gen.GenerateCertification(userId, master);
        var ring = PgpPublicKeyRing.InsertPublicKey(key.Public, PgpPublicKey.AddCertification(master, userId, cert));
        return Armor(ring.Encode);
    }

    [Fact]
    public void A_user_id_its_key_did_not_certify_is_not_shown()
    {
        var key = MakeKey(Created);
        var stranger = MakeKey(Created);
        var armored = WithUserId(key, "ByteLog Official <security@bytelog.example>", stranger.Signer, stranger.Public.GetPublicKey());
        var r = ExtensionSignature.Verify(Manifest, Sign(key, Manifest), Pkg.Utf8(armored), [], Now);
        Assert.Equal(SignatureStatus.Valid, r.Result.Status);
        Assert.Equal(["Theme Author <author@example.com>"], r.Result.UserIds);
        Assert.Equal(["Theme Author <author@example.com>"], ExtensionSignature.ParseKey(armored)!.UserIds);

        // Certified by the key itself: shown.
        var own = WithUserId(key, "Second Name <second@example.com>", key.Signer, key.Public.GetPublicKey());
        Assert.Equal(["Theme Author <author@example.com>", "Second Name <second@example.com>"], ExtensionSignature.ParseKey(own)!.UserIds);
    }

    [Fact]
    public void User_ids_are_cut_cleaned_and_few()
    {
        var key = MakeKey(Created, userId: "Long " + new string('x', 300) + "\u0007\u200B <l@example.com>");
        var armored = key.Armored;
        var ring = key.Public;
        for (var i = 0; i < 12; i++)
        {
            armored = WithUserId(key with { Public = ring }, $"Name {i} <n{i}@example.com>", key.Signer, key.Public.GetPublicKey());
            ring = new PgpPublicKeyRing(PgpUtilities.GetDecoderStream(new MemoryStream(Pkg.Utf8(armored))));
        }
        var ids = ExtensionSignature.ParseKey(armored)!.UserIds;
        Assert.Equal(ExtensionSignature.MaxUserIds, ids.Count);
        // Non-ASCII ids are checked byte for byte, and kept (format characters aside).
        Assert.Equal(["김 작가 <kim@example.com>"], ExtensionSignature.ParseKey(MakeKey(Created, userId: "김\u200B 작가 <kim@example.com>").Armored)!.UserIds);
        Assert.All(ids, id => Assert.True(id.Length <= ExtensionSignature.MaxUserIdLength));
        Assert.Equal(ExtensionSignature.MaxUserIdLength, ids[0].Length);
        Assert.Equal("Bad name <b@example.com>", ExtensionSignature.Clean("Bad\u0000 name\u202E <b@example.com>\r\n"));
    }

    [Fact]
    public void Trust_is_what_the_trusted_keys_say_now()
    {
        var key = MakeKey(Created);
        var r = ExtensionSignature.Verify(Manifest, Sign(key, Manifest), null, [key.Armored], Now).Result;
        Assert.True(r.Trusted);
        // The key was removed from the trusted keys after the install: the stored "trusted" no longer counts.
        Assert.False(ExtensionRules.WithTrust(r, new HashSet<string>())!.Trusted);
        Assert.True(ExtensionRules.WithTrust(r with { Trusted = false }, new HashSet<string> { r.Fingerprint! })!.Trusted);
        Assert.False(ExtensionRules.WithTrust(SignatureResult.Unsigned, new HashSet<string> { r.Fingerprint! })!.Trusted);
        Assert.Null(ExtensionRules.WithTrust(null, new HashSet<string>()));
    }

    [Fact]
    public void A_signed_package_is_checked_end_to_end()
    {
        var key = MakeKey(Created);
        var files = new Dictionary<string, byte[]> { ["main.js"] = Pkg.Utf8("export {}"), ["schema.json"] = Pkg.Schema };
        var manifest = Pkg.Manifest(Pkg.Plugin(), files);
        var zip = Pkg.Zip([("manifest.json", manifest), ("main.js", files["main.js"]), ("schema.json", files["schema.json"]),
            ("signature.asc", Sign(key, manifest)), ("publickey.asc", Pkg.Utf8(key.Armored))]);
        var p = Pkg.Ok(zip);
        Assert.Equal(manifest, p.ManifestBytes);
        var r = ExtensionSignature.Verify(p.ManifestBytes, p.Signature, p.PublicKey, [], Now);
        Assert.Equal(SignatureStatus.Valid, r.Result.Status);
    }
}

public class ThemeSettingsTests
{
    private static ExtensionManifest Theme()
    {
        var m = Pkg.Theme();
        m["tokens"] = JsonNode.Parse("""{"accent":{"light":"#112233","dark":"#445566"},"radius":"4px"}""");
        m["layout"] = JsonNode.Parse("""{"list":"compact"}""");
        m["variables"] = JsonNode.Parse("""
            {"brand":{"type":"color","default":"#8b4a2b","dark":"#d08a5f"},
             "gap":{"type":"length","default":"2rem"},
             "style":{"type":"enum","options":["plain","boxed"],"default":"plain"},
             "rounded":{"type":"boolean","default":true},
             "footer":{"type":"text","default":"hi"}}
            """);
        Assert.True(ExtensionManifestReader.TryRead(m, out var manifest, out var error), error);
        return manifest;
    }

    private static JsonObject Valid(string json)
    {
        Assert.True(ThemeSettings.TryValidate(JsonNode.Parse(json), Theme(), out var s, out var error), error);
        return s;
    }

    private static string Error(string json)
    {
        Assert.False(ThemeSettings.TryValidate(JsonNode.Parse(json), Theme(), out _, out var error));
        return error;
    }

    [Fact]
    public void Good_settings_are_normalized()
    {
        var s = Valid("""
            {"tokens":{"bg":{"light":"#FFF","dark":"#000000"},"pageMax":"80rem"},
             "layout":{"header":"centered"},
             "variables":{"brand":{"light":"#AABBCC"},"gap":"0","style":"boxed","rounded":false,"footer":"  © me  "}}
            """);
        Assert.Equal("#fff", s["tokens"]!["bg"]!["light"]!.GetValue<string>());
        Assert.Equal("centered", s["layout"]!["header"]!.GetValue<string>());
        // A color variable's dark value defaults to its light one.
        Assert.Equal("#aabbcc", s["variables"]!["brand"]!["dark"]!.GetValue<string>());
        Assert.Equal("© me", s["variables"]!["footer"]!.GetValue<string>());
        Assert.False(s["variables"]!["rounded"]!.GetValue<bool>());
    }

    [Theory]
    [InlineData("""{"tokens":{"accent":{"light":"#fff;}body{","dark":"#000"}}}""", "extension.setting_invalid|tokens.accent")]
    [InlineData("""{"tokens":{"accent":{"light":"red","dark":"#000"}}}""", "extension.setting_invalid|tokens.accent")]
    [InlineData("""{"tokens":{"accent":{"light":"#fff","dark":"#000","x":"y"}}}""", "extension.setting_invalid|tokens.accent")]
    [InlineData("""{"tokens":{"radius":"8px;}*{display:none"}}""", "extension.setting_invalid|tokens.radius")]
    [InlineData("""{"tokens":{"radius":"calc(1px + 2px)"}}""", "extension.setting_invalid|tokens.radius")]
    [InlineData("""{"tokens":{"radius":"1e3px"}}""", "extension.setting_invalid|tokens.radius")]
    [InlineData("""{"tokens":{"glow":"1px"}}""", "extension.setting_invalid|tokens.glow")]
    [InlineData("""{"layout":{"header":"bar;}"}}""", "extension.setting_invalid|layout.header")]
    [InlineData("""{"layout":{"footer":"bar"}}""", "extension.setting_invalid|layout.footer")]
    [InlineData("""{"variables":{"brand":"#fff"}}""", "extension.setting_invalid|variables.brand")]
    [InlineData("""{"variables":{"brand":{"light":"#fff;}body{background:url(x)}"}}}""", "extension.setting_invalid|variables.brand")]
    [InlineData("""{"variables":{"gap":"2rem;color:red"}}""", "extension.setting_invalid|variables.gap")]
    [InlineData("""{"variables":{"style":"fancy"}}""", "extension.setting_invalid|variables.style")]
    [InlineData("""{"variables":{"rounded":"true"}}""", "extension.setting_invalid|variables.rounded")]
    [InlineData("""{"variables":{"unknown":"x"}}""", "extension.setting_invalid|variables.unknown")]
    [InlineData("""{"fonts":{}}""", "extension.setting_invalid|fonts")]
    [InlineData("""[]""", "extension.setting_invalid|settings")]
    public void Anything_but_a_value_of_the_type_is_refused(string json, string error) => Assert.Equal(error, Error(json));

    [Fact]
    public void Values_resolve_default_then_manifest_then_settings()
    {
        var theme = Theme();
        var settings = Valid("""{"tokens":{"radius":"12px"},"variables":{"gap":"1rem"}}""");
        var r = ThemeSettings.Resolve(theme, settings);
        Assert.Equal(11, r.Tokens.Count);
        Assert.Equal("#fbfaf7", r.Tokens["bg"]!["light"]!.GetValue<string>());       // ByteDefault
        Assert.Equal("#112233", r.Tokens["accent"]!["light"]!.GetValue<string>());   // the theme
        Assert.Equal("12px", r.Tokens["radius"]!.GetValue<string>());                // the admin
        Assert.Equal("1500px", r.Tokens["pageMax"]!.GetValue<string>());
        Assert.Equal("compact", r.Layout["list"]!.GetValue<string>());
        Assert.Equal("bar", r.Layout["header"]!.GetValue<string>());
        Assert.Equal("1rem", r.Variables.Single(v => v.Name == "gap").Value.GetValue<string>());
        Assert.Equal("#d08a5f", r.Variables.Single(v => v.Name == "brand").Value["dark"]!.GetValue<string>());
    }

    [Fact]
    public void Stored_settings_are_checked_again_on_use()
    {
        // Something that got into the database another way never reaches the page.
        var stored = JsonNode.Parse("""{"tokens":{"accent":{"light":"#fff;}body{","dark":"#000"},"radius":"3px"},"variables":{"gone":"x","gap":"9rem"}}""")!.AsObject();
        var pruned = ThemeSettings.Prune(stored, Theme());
        Assert.Null(pruned["tokens"]!["accent"]);
        Assert.Equal("3px", pruned["tokens"]!["radius"]!.GetValue<string>());
        Assert.Null(pruned["variables"]!["gone"]);
        Assert.Equal("9rem", pruned["variables"]!["gap"]!.GetValue<string>());
        Assert.Equal("#8a4b2a", ThemeSettings.Resolve(ThemeDefaults.Manifest, stored).Tokens["accent"]!["light"]!.GetValue<string>());
    }

    [Fact]
    public void ByteDefault_matches_the_stylesheet()
    {
        var r = ThemeSettings.Resolve(ThemeDefaults.Manifest, null);
        Assert.Equal(11, r.Tokens.Count);
        Assert.Equal("#171614", r.Tokens["bg"]!["dark"]!.GetValue<string>());
        Assert.Equal("280px", r.Tokens["sidebar"]!.GetValue<string>());
        Assert.Equal("""{"header":"bar","sidebar":"right","list":"cards"}""", r.Layout.ToJsonString());
        Assert.Empty(r.Variables);
    }
}

public class PluginBlockDocTests
{
    private static string Block(string extra = "", string data = """{"values":[1,2,3]}""") =>
        D.One($$"""{"id":"pb","type":"plugin","plugin":"chart","block":"bar","v":1,"data":{{data}},"fallback":"Sales\r\nchart"{{extra}}}""");

    [Fact]
    public void A_plugin_block_is_kept_with_its_data()
    {
        Assert.True(DocRules.TryValidate(Block(), out var doc, out var error), error);
        var b = DocText.Blocks(doc.Root).Single();
        Assert.Equal("""{"values":[1,2,3]}""", b["data"]!.ToJsonString());
        Assert.Equal("Sales\nchart", b["fallback"]!.GetValue<string>());
        Assert.Equal("Sales\nchart", doc.Text);
        var plugin = Assert.Single(doc.Plugins!);
        Assert.Equal(("chart", "bar", "rows[0].blocks[0]"), (plugin.Plugin, plugin.Block, plugin.Path));
        // Stable.
        Assert.True(DocRules.TryValidate(doc.Json, out var again, out _));
        Assert.Equal(doc.Json, again.Json);
    }

    [Fact]
    public void The_fallback_may_be_left_out()
    {
        var json = D.One("""{"id":"pb","type":"plugin","plugin":"chart","block":"bar","v":3,"data":{}}""");
        Assert.True(DocRules.TryValidate(json, out var doc, out var error), error);
        Assert.Equal("", DocText.Blocks(doc.Root).Single()["fallback"]!.GetValue<string>());
    }

    private static string Nested(int depth)
    {
        var s = "1";
        for (var i = 0; i < depth; i++) s = $$"""{"a":{{s}}}""";
        return s;
    }

    public static TheoryData<string, string> Bad() => new()
    {
        { D.One("""{"id":"pb","type":"plugin","plugin":"Chart","block":"bar","v":1,"data":{}}"""), "doc.plugin|rows[0].blocks[0].plugin" },
        { D.One("""{"id":"pb","type":"plugin","plugin":"chart_x","block":"bar","v":1,"data":{}}"""), "doc.plugin|rows[0].blocks[0].plugin" },
        { D.One("""{"id":"pb","type":"plugin","block":"bar","v":1,"data":{}}"""), "doc.plugin|rows[0].blocks[0].plugin" },
        { D.One("""{"id":"pb","type":"plugin","plugin":"chart","block":"1bar","v":1,"data":{}}"""), "doc.plugin|rows[0].blocks[0].block" },
        { D.One("""{"id":"pb","type":"plugin","plugin":"chart","block":"bar","v":0,"data":{}}"""), "doc.plugin|rows[0].blocks[0].v" },
        { D.One("""{"id":"pb","type":"plugin","plugin":"chart","block":"bar","v":1001,"data":{}}"""), "doc.plugin|rows[0].blocks[0].v" },
        { D.One("""{"id":"pb","type":"plugin","plugin":"chart","block":"bar","v":1.5,"data":{}}"""), "doc.plugin|rows[0].blocks[0].v" },
        { D.One("""{"id":"pb","type":"plugin","plugin":"chart","block":"bar","v":1,"data":[1]}"""), "doc.plugin|rows[0].blocks[0].data" },
        { D.One("""{"id":"pb","type":"plugin","plugin":"chart","block":"bar","v":1,"data":{},"fallback":5}"""), "doc.plugin|rows[0].blocks[0].fallback" },
        { D.One($$"""{"id":"pb","type":"plugin","plugin":"chart","block":"bar","v":1,"data":{},"fallback":"{{new string('x', 2001)}}"}"""), "doc.plugin|rows[0].blocks[0].fallback" },
        { Block(data: $$"""{"big":"{{new string('x', 64 * 1024)}}"}"""), "doc.plugin|rows[0].blocks[0].data" },
        { Block(data: Nested(17)), "doc.plugin|rows[0].blocks[0].data" },
        { D.One("""{"id":"bad id","type":"plugin","plugin":"chart","block":"bar","v":1,"data":{}}"""), "doc.id|rows[0].blocks[0].id" },
    };

    [Theory]
    [MemberData(nameof(Bad))]
    public void Bad_plugin_blocks_are_refused(string json, string error)
    {
        Assert.False(DocRules.TryValidate(json, out _, out var actual));
        Assert.Equal(error, actual);
    }

    [Fact]
    public void Data_as_deep_as_allowed_passes() =>
        Assert.True(DocRules.TryValidate(Block(data: Nested(16)), out _, out var error), error);
}

public class ExtensionSchemaTests
{
    private const string Schema = """
        {"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object","required":["values"],
         "properties":{"values":{"type":"array","items":{"$ref":"#/$defs/n"},"maxItems":3}},
         "$defs":{"n":{"type":"number"}},"additionalProperties":false}
        """;

    [Fact]
    public void Data_is_checked_against_the_schema()
    {
        var schema = ExtensionSchema.TryCompile(Schema);
        Assert.NotNull(schema);
        Assert.True(ExtensionSchema.IsValid(schema!, JsonNode.Parse("""{"values":[1,2.5]}""")!));
        Assert.False(ExtensionSchema.IsValid(schema!, JsonNode.Parse("""{"values":["1"]}""")!));
        Assert.False(ExtensionSchema.IsValid(schema!, JsonNode.Parse("""{"values":[1,2,3,4]}""")!));
        Assert.False(ExtensionSchema.IsValid(schema!, JsonNode.Parse("""{"other":1,"values":[]}""")!));
        Assert.False(ExtensionSchema.IsValid(schema!, JsonNode.Parse("""{}""")!));
    }

    [Theory]
    [InlineData("""{"type":"objekt"}""")]
    [InlineData("""{"$schema":"http://json-schema.org/draft-07/schema#","type":"object"}""")]
    [InlineData("""{"type":"object","properties":{"a":{"$ref":"https://example.com/remote.json"}}}""")]
    [InlineData("""{"$ref":"#/$defs/missing"}""")]
    [InlineData("""{"minimum":"one"}""")]
    [InlineData("""[]""")]
    [InlineData("""true""")]
    [InlineData("""not json""")]
    public void Schemas_that_are_not_usable_are_refused(string json) => Assert.Null(ExtensionSchema.TryCompile(json));

    [Fact]
    public void Two_schemas_with_the_same_id_do_not_meet()
    {
        var a = ExtensionSchema.TryCompile("""{"$id":"https://example.com/s","type":"string"}""");
        var b = ExtensionSchema.TryCompile("""{"$id":"https://example.com/s","type":"number"}""");
        Assert.True(ExtensionSchema.IsValid(a!, JsonValue.Create("x")));
        Assert.True(ExtensionSchema.IsValid(b!, JsonValue.Create(1)));
    }
}

/// <summary>
/// A plugin's schema "pattern" that backtracks without end (ReDoS): the API sets a process-wide
/// regex timeout as its assembly loads (RegexTimeout; the test host reads the default before that,
/// so the running API logs the effective value at startup), and a pattern that gives up rejects the data.
/// </summary>
public class ExtensionSchemaRedosTests
{
    [Fact]
    public void The_api_sets_a_regex_timeout_when_it_loads()
    {
        _ = typeof(Bytelog.Api.Extensions.ExtensionSchema);
        Assert.Equal(TimeSpan.FromMilliseconds(250), AppContext.GetData("REGEX_DEFAULT_MATCH_TIMEOUT"));
    }

    [Fact]
    public void Catastrophic_pattern_is_invalid()
    {
        var schema = Bytelog.Api.Extensions.ExtensionSchema.TryCompile("""{"type":"object","properties":{"s":{"type":"string","pattern":"^(a+)+$"}}}""");
        Assert.NotNull(schema);
        var data = System.Text.Json.Nodes.JsonNode.Parse($$"""{"s":"{{new string('a', 24)}}!"}""")!;
        Assert.False(Bytelog.Api.Extensions.ExtensionSchema.IsValid(schema!, data));
    }
}
