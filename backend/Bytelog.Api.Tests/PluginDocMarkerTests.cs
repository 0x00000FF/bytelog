using System.Text.Json.Nodes;
using Bytelog.Api.Extensions;

namespace Bytelog.Api.Tests;

// ---- B7: plugin data checked again as it is read ----------------------------------------------------

public class PluginDocMarkerTests
{
    private static string Doc(string data, string plugin = "chart", string block = "bar") => $$"""
        {"v":1,"rows":[
        {"id":"r1","blocks":[{"id":"p1","type":"paragraph","text":[{"t":"hi"}]}]},
        {"id":"r2","blocks":[{"id":"pb","type":"plugin","plugin":"{{plugin}}","block":"{{block}}","v":1,"data":{{data}},"fallback":"Sales"}]}
        ],"refs":[]}
        """;

    private sealed class Fake
    {
        public int ListCalls, FitCalls;
        public IReadOnlyList<InstalledExtension> Plugins = [Installed.Of(Pkg.Plugin("chart"), enabled: true)];
        public Func<string, bool?> Verdict = _ => true;

        public Task<string> Mark(string body) => PluginDocMarker.MarkAsync(body,
            () => { ListCalls++; return Task.FromResult(Plugins); },
            (_, _, data) => { FitCalls++; return Task.FromResult(Verdict(data)); });
    }

    private static JsonObject Block(string body) => JsonNode.Parse(body)!["rows"]![1]!["blocks"]![0]!.AsObject();

    [Fact]
    public async Task A_document_without_plugin_blocks_costs_nothing()
    {
        var fake = new Fake();
        const string body = """{"v":1,"rows":[{"id":"r1","blocks":[{"id":"p1","type":"paragraph","text":[{"t":"hi"}]}]}],"refs":[]}""";
        Assert.Same(body, await fake.Mark(body));
        Assert.Equal(0, fake.ListCalls);
        Assert.Equal(0, fake.FitCalls);
    }

    [Fact]
    public async Task Data_that_fits_goes_out_as_it_is()
    {
        var body = Doc("""{"values":[1,2]}""");
        var fake = new Fake();
        Assert.Same(body, await fake.Mark(body));
        Assert.Equal(1, fake.FitCalls);
    }

    [Fact]
    public async Task Data_that_no_longer_fits_is_marked_stale_and_kept()
    {
        var body = Doc("""{"values":"<img src=x onerror=alert(1)>"}""");
        var fake = new Fake { Verdict = _ => false };
        var marked = Block(await fake.Mark(body));
        Assert.True(marked["stale"]!.GetValue<bool>());
        Assert.True(JsonNode.DeepEquals(JsonNode.Parse("""{"values":"<img src=x onerror=alert(1)>"}"""), marked["data"]));
        Assert.Equal("Sales", marked["fallback"]!.GetValue<string>());
    }

    [Fact]
    public async Task A_check_that_ran_out_of_time_marks_it_stale() =>
        Assert.True(Block(await new Fake { Verdict = _ => null }.Mark(Doc("{}")))["stale"]!.GetValue<bool>());

    [Fact]
    public async Task A_block_the_plugin_no_longer_has_is_stale()
    {
        var fake = new Fake();
        Assert.True(Block(await fake.Mark(Doc("{}", block: "pie")))["stale"]!.GetValue<bool>());
        Assert.Equal(0, fake.FitCalls);
    }

    [Fact]
    public async Task Blocks_of_plugins_not_installed_are_left_alone()
    {
        var body = Doc("""{"anything":true}""", plugin: "gallery");
        var fake = new Fake { Verdict = _ => false };
        Assert.Same(body, await fake.Mark(body));
        Assert.Equal(1, fake.ListCalls);
        Assert.Equal(0, fake.FitCalls);
    }

    [Fact]
    public void Verdicts_are_kept_by_plugin_version_block_and_data()
    {
        var v1 = Installed.Of(Pkg.Plugin("chart"));
        var m = Pkg.Plugin("chart");
        m["version"] = "0.2.0";
        var v2 = Installed.Of(m);
        var a = ExtensionStore.DataVerdictKey(v1, "bar", """{"x":1}""");
        Assert.Equal(a, ExtensionStore.DataVerdictKey(v1, "bar", """{"x":1}"""));
        Assert.NotEqual(a, ExtensionStore.DataVerdictKey(v2, "bar", """{"x":1}"""));
        Assert.NotEqual(a, ExtensionStore.DataVerdictKey(v1, "pie", """{"x":1}"""));
        Assert.NotEqual(a, ExtensionStore.DataVerdictKey(v1, "bar", """{"x":2}"""));
    }

    [Fact]
    public void The_cache_forgets_the_least_recently_used()
    {
        var lru = new Lru<string, bool>(2);
        lru.Set("a", true);
        lru.Set("b", false);
        Assert.True(lru.TryGet("a", out _));   // a is now the most recent
        lru.Set("c", true);
        Assert.False(lru.TryGet("b", out _));
        Assert.True(lru.TryGet("a", out var a) && a);
        Assert.True(lru.TryGet("c", out _));
        Assert.Equal(2, lru.Count);
    }
}
