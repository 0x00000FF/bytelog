using System.Diagnostics;
using System.Text.Json.Nodes;
using Bytelog.Api.Docs;
using Bytelog.Api.Extensions;

namespace Bytelog.Api.Tests;

// ---- B5: what a block schema may cost --------------------------------------------------------------

public class ExtensionSchemaShapeTests
{
    [Theory]
    [InlineData("""{"$ref":"#"}""")]
    [InlineData("""{"type":"object","properties":{"a":{"$ref":"#"}}}""")]
    [InlineData("""{"$defs":{"a":{"$ref":"#/$defs/b"},"b":{"$ref":"#/$defs/a"}},"$ref":"#/$defs/a"}""")]
    [InlineData("""{"$defs":{"node":{"type":"object","properties":{"kids":{"type":"array","items":{"$ref":"#/$defs/node"}}}}},"$ref":"#/$defs/node"}""")]
    [InlineData("""{"$defs":{"n":{"$anchor":"n","allOf":[{"$ref":"#n"}]}},"$ref":"#n"}""")]
    [InlineData("""{"$defs":{"a":{"not":{"$ref":"#/$defs/a/not"}}}}""")]
    public void Circular_references_are_refused(string schema)
    {
        Assert.False(SchemaShape.IsAcceptable(System.Text.Json.JsonDocument.Parse(schema).RootElement));
        Assert.Null(ExtensionSchema.TryCompile(schema));
    }

    [Theory]
    [InlineData("""{"$dynamicRef":"#meta"}""")]
    [InlineData("""{"$recursiveRef":"#"}""")]
    [InlineData("""{"$dynamicAnchor":"meta","type":"object"}""")]
    [InlineData("""{"properties":{"a":{"$id":"https://example.com/other","type":"string"}}}""")]
    [InlineData("""{"properties":{"a":{"$ref":"#/properties/a/const"}}}""")]
    [InlineData("""{"const":{"x":1},"properties":{"a":{"$ref":"#/const"}}}""")]
    [InlineData("""{"$ref":"#nowhere"}""")]
    public void References_that_leave_the_schemas_are_refused(string schema) => Assert.Null(ExtensionSchema.TryCompile(schema));

    [Fact]
    public void Shared_references_without_a_cycle_pass()
    {
        const string schema = """
            {"type":"object","$defs":{"n":{"type":"number"},"pair":{"type":"array","prefixItems":[{"$ref":"#/$defs/n"},{"$ref":"#/$defs/n"}]},
             "named":{"$anchor":"named","type":"string"}},
             "properties":{"a":{"$ref":"#/$defs/pair"},"b":{"$ref":"#/$defs/pair"},"c":{"$ref":"#named"},"d~/e":{"type":"null"},
               "f":{"$ref":"#/properties/d~0~1e"}}}
            """;
        var compiled = ExtensionSchema.TryCompile(schema);
        Assert.NotNull(compiled);
        Assert.True(ExtensionSchema.IsValid(compiled!, JsonNode.Parse("""{"a":[1,2],"c":"x","f":null}""")!));
        Assert.False(ExtensionSchema.IsValid(compiled!, JsonNode.Parse("""{"a":["1",2]}""")!));
    }

    [Fact]
    public void Too_many_nodes_are_refused()
    {
        var props = new JsonObject();
        for (var i = 0; i < SchemaShape.MaxNodes - 2; i++) props[$"p{i}"] = new JsonObject { ["type"] = "string" };
        var ok = new JsonObject { ["type"] = "object", ["properties"] = props };
        Assert.NotNull(ExtensionSchema.TryCompile(ok.ToJsonString()));   // 500 objects
        props["one-more"] = new JsonObject { ["type"] = "string" };
        Assert.Null(ExtensionSchema.TryCompile(ok.ToJsonString()));
    }

    [Fact]
    public void Too_deep_is_refused()
    {
        static string Nested(int levels)
        {
            JsonNode s = new JsonObject { ["type"] = "string" };
            for (var i = 0; i < levels; i++) s = new JsonObject { ["not"] = s };
            return s.ToJsonString();
        }
        Assert.NotNull(ExtensionSchema.TryCompile(Nested(SchemaShape.MaxDepth - 1)));   // 32 deep
        Assert.Null(ExtensionSchema.TryCompile(Nested(SchemaShape.MaxDepth)));
    }

    [Fact]
    public void Too_many_references_are_refused()
    {
        static string Refs(int n)
        {
            var props = new JsonObject();
            for (var i = 0; i < n; i++) props[$"p{i}"] = new JsonObject { ["$ref"] = "#/$defs/s" };
            return new JsonObject { ["$defs"] = new JsonObject { ["s"] = new JsonObject { ["type"] = "string" } }, ["properties"] = props }
                .ToJsonString();
        }
        Assert.NotNull(ExtensionSchema.TryCompile(Refs(SchemaShape.MaxRefs)));
        Assert.Null(ExtensionSchema.TryCompile(Refs(SchemaShape.MaxRefs + 1)));
    }

    [Fact]
    public void References_that_unfold_without_end_are_refused()
    {
        // Each level refers to the next twice: 2^20 schemas once unfolded, from 40 references.
        var defs = new JsonObject { ["d0"] = new JsonObject { ["type"] = "number" } };
        for (var i = 1; i <= 20; i++)
            defs[$"d{i}"] = new JsonObject { ["allOf"] = new JsonArray(new JsonObject { ["$ref"] = $"#/$defs/d{i - 1}" }, new JsonObject { ["$ref"] = $"#/$defs/d{i - 1}" }) };
        var schema = new JsonObject { ["$defs"] = defs, ["$ref"] = "#/$defs/d20" }.ToJsonString();
        var sw = Stopwatch.StartNew();
        Assert.Null(ExtensionSchema.TryCompile(schema));
        Assert.True(sw.Elapsed < TimeSpan.FromSeconds(2), sw.Elapsed.ToString());
    }

    [Fact]
    public void A_package_with_a_circular_schema_is_refused()
    {
        var files = new Dictionary<string, byte[]> { ["main.js"] = Pkg.Utf8("export {}"), ["schema.json"] = Pkg.Utf8("""{"$ref":"#"}""") };
        var m = Pkg.Plugin();
        m["blocks"]![0]!["schema"] = "schema.json";
        Assert.Equal("extension.schema_invalid|schema.json", Pkg.Error(Pkg.Build(m, files)));
    }

    [Fact]
    public async Task Evaluation_stops_when_the_documents_time_is_spent()
    {
        var schema = ExtensionSchema.TryCompile("""{"type":"object","properties":{"s":{"type":"array","items":{"type":"string","pattern":"^(a+)+$"}}}}""");
        Assert.NotNull(schema);
        var evil = new JsonArray();
        for (var i = 0; i < 12; i++) evil.Add($"{new string('a', 26)}!");
        var data = new JsonObject { ["s"] = evil }.ToJsonString();

        var budget = SchemaBudget.ForDocument();
        var sw = Stopwatch.StartNew();
        Assert.Null(await ExtensionSchema.IsValidWithinAsync(schema!, data, budget));
        // Not the ~3 s twelve timed-out matches would take: the request goes on at once.
        Assert.True(sw.Elapsed < TimeSpan.FromSeconds(1.5), sw.Elapsed.ToString());
        Assert.True(budget.Exhausted);
        // Nothing is left for the next block.
        Assert.Null(await ExtensionSchema.IsValidWithinAsync(schema!, """{"s":[]}""", budget));
    }

    [Fact]
    public async Task Evaluation_within_the_budget_answers()
    {
        var schema = ExtensionSchema.TryCompile("""{"type":"object","required":["a"]}""")!;
        var budget = SchemaBudget.ForDocument();
        Assert.True(await ExtensionSchema.IsValidWithinAsync(schema, """{"a":1}""", budget));
        Assert.False(await ExtensionSchema.IsValidWithinAsync(schema, """{}""", budget));
        Assert.True(budget.Spent > TimeSpan.Zero);
    }
}

public class PluginDocLimitTests
{
    private static string Doc(int blocks, int dataBytes)
    {
        var rows = new JsonArray();
        for (var i = 0; i < blocks; i++)
        {
            rows.Add(new JsonObject
            {
                ["id"] = $"r{i}",
                ["blocks"] = new JsonArray(new JsonObject
                {
                    ["id"] = $"b{i}", ["type"] = "plugin", ["plugin"] = "chart", ["block"] = "bar", ["v"] = 1,
                    ["data"] = new JsonObject { ["s"] = new string('x', dataBytes) },
                }),
            });
        }
        return new JsonObject { ["v"] = 1, ["rows"] = rows, ["refs"] = new JsonArray() }.ToJsonString();
    }

    [Fact]
    public void At_most_fifty_plugin_blocks()
    {
        Assert.True(DocRules.TryValidate(Doc(DocRules.MaxPluginBlocks, 10), out _, out var error), error);
        Assert.False(DocRules.TryValidate(Doc(DocRules.MaxPluginBlocks + 1, 10), out _, out error));
        Assert.Equal("doc.too_many|plugin", error);
    }

    [Fact]
    public void All_plugin_data_together_is_limited()
    {
        // Five blocks of 60 KiB each pass on their own, not together (256 KiB).
        Assert.True(DocRules.TryValidate(Doc(4, 60 * 1024), out _, out var error), error);
        Assert.False(DocRules.TryValidate(Doc(5, 60 * 1024), out _, out error));
        Assert.Equal("doc.plugin|rows[4].blocks[0].data", error);
    }
}
