using System.Text.Json.Nodes;
using Bytelog.Api.Extensions;

namespace Bytelog.Api.Tests;

// ---- B6: ids and element names --------------------------------------------------------------------

public class ExtensionIdTests
{
    [Theory]
    [InlineData("bytelog")]
    [InlineData("bytedefault")]
    [InlineData("external")]
    [InlineData("ref")]
    [InlineData("site")]
    [InlineData("theme")]
    [InlineData("layout")]
    [InlineData("plugin")]
    [InlineData("install")]
    [InlineData("admin")]
    [InlineData("api")]
    [InlineData("bytelog-extra")]
    public void Reserved_ids_are_refused(string id)
    {
        Assert.Equal("extension.reserved_id", ExtensionRules.IdError(Installed.Manifest(Pkg.Theme(id)), []));
        Assert.Equal("extension.reserved_id", ExtensionRules.IdError(Installed.Manifest(Pkg.Plugin(id)), []));
    }

    [Theory]
    [InlineData("t")]
    [InlineData("h")]
    [InlineData("b")]
    public void One_letter_names_are_reserved(string id)
    {
        // Ids are two characters at least; the list holds them all the same.
        Assert.True(ExtensionRules.IsReservedId(id));
        Assert.False(ExtensionRules.IsReservedId("bytelogx"));
        Assert.False(ExtensionRules.IsReservedId("sites"));
    }

    [Fact]
    public void A_theme_and_a_plugin_may_not_share_an_id()
    {
        var plugin = Installed.Of(Pkg.Plugin("chart"));
        Assert.Equal("extension.id_conflict", ExtensionRules.IdError(Installed.Manifest(Pkg.Theme("chart")), [plugin]));
        var theme = Installed.Of(Pkg.Theme("sunset"));
        Assert.Equal("extension.id_conflict", ExtensionRules.IdError(Installed.Manifest(Pkg.Plugin("sunset")), [theme]));
        // A new version of the same one is not a conflict.
        Assert.Null(ExtensionRules.IdError(Installed.Manifest(Pkg.Plugin("chart")), [plugin, theme]));
    }

    [Fact]
    public void Element_names_may_not_fall_in_another_plugins_names()
    {
        // "chart-bar-view" (of chart) would be one of chart-bar's names, and the other way round.
        var chart = Installed.Of(Pkg.Plugin("chart"));
        Assert.Equal("extension.tag_conflict", ExtensionRules.IdError(Installed.Manifest(Pkg.Plugin("chart-bar")), [chart]));
        var chartBar = Installed.Of(Pkg.Plugin("chart-bar"));
        Assert.Equal("extension.tag_conflict", ExtensionRules.IdError(Installed.Manifest(Pkg.Plugin("chart")), [chartBar]));
        Assert.Null(ExtensionRules.IdError(Installed.Manifest(Pkg.Plugin("graph")), [chart]));
        // A theme's widgets are named after the theme too.
        Assert.Equal("extension.tag_conflict", ExtensionRules.IdError(Installed.Manifest(Pkg.Plugin("chart")), [Installed.Of(Pkg.Theme("chart-bar"))]));
    }

    [Fact]
    public void A_plugin_block_must_have_a_schema()
    {
        var m = Pkg.Plugin();
        m["files"] = new JsonObject { ["main.js"] = new string('b', 64) };
        m["blocks"]![0]!.AsObject().Remove("schema");
        Assert.False(ExtensionManifestReader.TryRead(m, out _, out var error));
        Assert.Equal("extension.manifest_invalid|blocks[0].schema", error);
        // A manifest stored before schemas were required still reads.
        Assert.True(ExtensionManifestReader.TryRead(m, out var stored, out error, stored: true), error);
        Assert.Null(stored.Blocks[0].Schema);
    }
}
