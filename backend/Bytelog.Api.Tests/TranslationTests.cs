using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Text.Json;
using Bytelog.Api.Entries;
using Bytelog.Api.Translation;
using Microsoft.Extensions.Logging.Abstractions;

namespace Bytelog.Api.Tests;

public class TranslationRulesTests
{
    private static readonly ProtectionInput ValidProtection = new(
        600_000, Convert.ToBase64String(new byte[16]), Convert.ToBase64String(new byte[12]), Convert.ToBase64String(new byte[48]));

    private static (bool Ok, EntryDraft Draft, Dictionary<string, string[]> Errors) Validate(
        string? lang, string[]? translateTo, bool isRoot = true, string? visibility = null, ProtectionInput? protection = null)
    {
        var ok = EntryRules.TryValidate(isRoot, visibility, null, isRoot ? "제목" : null, protection is null ? "본문" : null,
            null, null, null, protection, out var d, out var e, lang, translateTo);
        return (ok, d, e);
    }

    [Fact]
    public void A_post_keeps_its_language_and_the_other_languages_as_targets()
    {
        var r = Validate("KO", ["ja", "en", "ko", "en"]);
        Assert.True(r.Ok, string.Join(",", r.Errors.Keys));
        Assert.Equal("ko", r.Draft.Lang);
        Assert.Equal(["en", "ja"], r.Draft.Targets);
    }

    [Fact]
    public void Language_settings_are_optional()
    {
        var r = Validate(null, null);
        Assert.True(r.Ok);
        Assert.Null(r.Draft.Lang);
        Assert.Empty(r.Draft.Targets);
        Assert.True(Validate("en", []).Ok);
    }

    [Theory]
    [InlineData("zh", null, "lang")]
    [InlineData("ko", "fr", "translateTo")]
    [InlineData("ko", "", "translateTo")]
    public void Unknown_languages_are_rejected(string lang, string? target, string field)
    {
        var r = Validate(lang, target is null ? null : [target]);
        Assert.False(r.Ok);
        Assert.Equal(["translate.lang"], r.Errors[field]);
    }

    [Fact]
    public void Targets_need_the_post_language()
        => Assert.Equal(["translate.lang_required"], Validate(null, ["en"]).Errors["lang"]);

    [Fact]
    public void Protected_posts_cannot_be_translated()
    {
        var r = Validate("ko", ["en"], visibility: "protected", protection: ValidProtection);
        Assert.False(r.Ok);
        Assert.Equal(["translate.protected"], r.Errors["translateTo"]);
        Assert.True(Validate("ko", null, visibility: "protected", protection: ValidProtection).Ok);
    }

    [Theory]
    [InlineData("ko", null)]
    [InlineData(null, "en")]
    public void Replies_take_no_language_settings(string? lang, string? target)
    {
        var r = Validate(lang, target is null ? null : [target], isRoot: false);
        Assert.Equal(["translate.reply"], r.Errors["translateTo"]);
        Assert.Null(Validate(null, null, isRoot: false).Draft.Lang);
    }

    [Fact]
    public void The_schema_asks_for_title_and_body_only()
    {
        var schema = JsonSerializer.Serialize(TranslationRules.Schema());
        using var doc = JsonDocument.Parse(schema);
        var root = doc.RootElement;
        Assert.Equal("object", root.GetProperty("type").GetString());
        Assert.False(root.GetProperty("additionalProperties").GetBoolean());
        Assert.Equal(["title", "body"], root.GetProperty("required").EnumerateArray().Select(e => e.GetString()));
        Assert.Equal("string", root.GetProperty("properties").GetProperty("body").GetProperty("type").GetString());
        Assert.Equal(["string", "null"], root.GetProperty("properties").GetProperty("title").GetProperty("anyOf")
            .EnumerateArray().Select(e => e.GetProperty("type").GetString()));
    }

    [Fact]
    public void The_user_message_carries_the_post_as_json()
    {
        var m = TranslationRules.UserMessage("ko", "ja", "제목", "첫 줄\n\n둘째 \"문단\"");
        Assert.Contains("from Korean (ko) into Japanese (ja)", m);
        var json = m[m.IndexOf('{')..];
        using var doc = JsonDocument.Parse(json);
        Assert.Equal("제목", doc.RootElement.GetProperty("title").GetString());
        Assert.Equal("첫 줄\n\n둘째 \"문단\"", doc.RootElement.GetProperty("body").GetString());
    }

    [Fact]
    public void A_reply_parses_and_keeps_its_line_breaks()
    {
        Assert.True(TranslationRules.TryParse("""{"title":" Title ","body":"Line one\r\n\r\n- item"}""", true, true, out var t, out var b));
        Assert.Equal("Title", t);
        Assert.Equal("Line one\n\n- item", b);
    }

    [Theory]
    [InlineData("""{"title":null,"body":"x"}""")]
    [InlineData("""{"title":"","body":"x"}""")]
    [InlineData("""{"title":"t"}""")]
    [InlineData("""{"title":"t","body":""}""")]
    [InlineData("""{"title":"t","body":1}""")]
    [InlineData("""["t","x"]""")]
    [InlineData("""{"title":"t","body":"x""")]
    [InlineData("Here is the translation:")]
    public void A_malformed_reply_is_rejected(string json)
        => Assert.False(TranslationRules.TryParse(json, sourceHasTitle: true, sourceHasBody: true, out _, out _));

    [Fact]
    public void A_null_title_stays_null()
    {
        Assert.True(TranslationRules.TryParse("""{"title":null,"body":"x"}""", sourceHasTitle: false, sourceHasBody: true, out var t, out _));
        Assert.Null(t);
    }

    [Theory]
    [InlineData(3, "ko", 3, "pending", "ko", true)]
    [InlineData(3, "ko", 4, "pending", "ko", false)]   // edited meanwhile: the newer run stores
    [InlineData(3, "ko", 3, "done", "ko", false)]
    [InlineData(3, "ko", 3, "failed", "ko", false)]
    [InlineData(3, "ko", 3, "pending", "en", false)]   // the post's language changed
    [InlineData(3, "ko", 3, "pending", null, false)]
    public void Only_a_current_translation_is_stored(int translated, string from, int rowRevision, string status, string? lang, bool store)
        => Assert.Equal(store, TranslationRules.ShouldStore(translated, from, rowRevision, status, lang));
}

/// <summary>Runs the translator against a local stand-in for the Messages API that answers with a canned stream.</summary>
[Collection(StandIn.Collection)]
public class ClaudeTranslatorTests
{
    private sealed record Seen(string Body, string? Beta, string? Auth);

    private static async Task<(TranslationOutcome Outcome, Seen Request)> RunAsync(
        Func<StandIn.Response, Task> answer, string model = "claude-opus-5-5", string? title = "제목", string body = "본문")
    {
        // Every request gets the same answer (the SDK retries some errors itself).
        var server = new StandIn((_, res) => answer(res));
        TranslationOutcome outcome;
        await using (server)
        {
            var translator = new ClaudeTranslator(NullLogger<ClaudeTranslator>.Instance) { BaseUrl = server.Url };
            outcome = await translator.TranslateAsync("sk-ant-api03-test", model, "ko", "en", title, body, CancellationToken.None);
        }
        var last = server.Last;
        return (outcome, new Seen(last.Body, last.Headers.GetValueOrDefault("anthropic-beta"), last.Headers.GetValueOrDefault("authorization")));
    }

    private static Func<StandIn.Response, Task> Stream(string stopReason, params string[] blocks) => async res =>
    {
        res.ContentType = "text/event-stream";
        var sse = new StringBuilder();
        void Event(string type, object data) =>
            sse.Append($"event: {type}\ndata: {JsonSerializer.Serialize(data)}\n\n");
        Event("message_start", new
        {
            type = "message_start",
            message = new
            {
                id = "msg_1", type = "message", role = "assistant", model = "claude-opus-5-5", content = Array.Empty<object>(),
                stop_reason = (string?)null, stop_sequence = (string?)null, usage = new { input_tokens = 10, output_tokens = 1 },
            },
        });
        for (var i = 0; i < blocks.Length; i++)
        {
            if (blocks[i] == "<fallback>")
            {
                Event("content_block_start", new
                {
                    type = "content_block_start", index = i,
                    content_block = new { type = "fallback", from = new { model = "claude-opus-5-5" }, to = new { model = "claude-opus-4-8" } },
                });
                Event("content_block_stop", new { type = "content_block_stop", index = i });
                continue;
            }
            Event("content_block_start", new { type = "content_block_start", index = i, content_block = new { type = "text", text = "" } });
            foreach (var chunk in blocks[i].Chunk(7))
                Event("content_block_delta", new { type = "content_block_delta", index = i, delta = new { type = "text_delta", text = new string(chunk) } });
            Event("content_block_stop", new { type = "content_block_stop", index = i });
        }
        Event("message_delta", new { type = "message_delta", delta = new { stop_reason = stopReason, stop_sequence = (string?)null }, usage = new { output_tokens = 20 } });
        Event("message_stop", new { type = "message_stop" });
        var bytes = Encoding.UTF8.GetBytes(sse.ToString());
        await res.OutputStream.WriteAsync(bytes);
    };

    private static Func<StandIn.Response, Task> Error(int status, string type) => async res =>
    {
        res.StatusCode = status;
        res.ContentType = "application/json";
        res.Headers["retry-after-ms"] = "1";
        var bytes = Encoding.UTF8.GetBytes(JsonSerializer.Serialize(new { type = "error", error = new { type, message = "no" } }));
        await res.OutputStream.WriteAsync(bytes);
    };

    [Fact]
    public async Task A_streamed_reply_is_read_and_the_request_is_shaped_as_documented()
    {
        var (outcome, seen) = await RunAsync(Stream("end_turn", """{"title":"Title","body":"Line one\n\nLine two"}"""));
        Assert.True(outcome.Ok, outcome.Error);
        Assert.Equal("Title", outcome.Title);
        Assert.Equal("Line one\n\nLine two", outcome.Body);

        Assert.Equal("Bearer sk-ant-api03-test", seen.Auth);   // this SDK sends the key as a bearer token
        Assert.Contains("server-side-fallback-2026-07-01", seen.Beta);
        using var doc = JsonDocument.Parse(seen.Body);
        var r = doc.RootElement;
        Assert.Equal("claude-opus-5-5", r.GetProperty("model").GetString());
        Assert.Equal(64000, r.GetProperty("max_tokens").GetInt32());
        Assert.True(r.GetProperty("stream").GetBoolean());
        Assert.Equal("default", r.GetProperty("fallbacks").GetString());
        Assert.Equal("medium", r.GetProperty("output_config").GetProperty("effort").GetString());
        Assert.Equal("json_schema", r.GetProperty("output_config").GetProperty("format").GetProperty("type").GetString());
        Assert.False(r.TryGetProperty("thinking", out _));
        var messages = r.GetProperty("messages");
        Assert.Equal(1, messages.GetArrayLength());
        Assert.Equal("user", messages[0].GetProperty("role").GetString());
    }

    [Fact]
    public async Task Models_without_server_side_fallbacks_send_neither_the_beta_nor_the_field()
    {
        var (outcome, seen) = await RunAsync(Stream("end_turn", """{"title":"T","body":"B"}"""), model: "claude-haiku-5-5");
        Assert.True(outcome.Ok, outcome.Error);
        Assert.True(seen.Beta is null || !seen.Beta.Contains("server-side-fallback"));
        using var doc = JsonDocument.Parse(seen.Body);
        Assert.False(doc.RootElement.TryGetProperty("fallbacks", out _));
    }

    [Fact]
    public async Task After_a_mid_stream_fallback_the_reply_is_what_follows_the_boundary()
    {
        var (outcome, _) = await RunAsync(Stream("end_turn", """{"title":"Par""", "<fallback>", """{"title":"Fallback","body":"Done"}"""));
        Assert.True(outcome.Ok, outcome.Error);
        Assert.Equal("Fallback", outcome.Title);
    }

    [Theory]
    [InlineData("refusal", "translate.refused")]
    [InlineData("max_tokens", "translate.too_long")]
    public async Task The_stop_reason_is_checked_before_parsing(string stop, string code)
    {
        var (outcome, _) = await RunAsync(Stream(stop, """{"title":"T","body":"B"}"""));
        Assert.False(outcome.Ok);
        Assert.Equal(code, outcome.Error);
    }

    [Fact]
    public async Task A_reply_that_is_not_the_schema_fails()
        => Assert.Equal("translate.invalid", (await RunAsync(Stream("end_turn", "Sure! Here it is."))).Outcome.Error);

    [Fact]
    public async Task A_rejected_key_is_an_auth_error()
    {
        var (outcome, _) = await RunAsync(Error(401, "authentication_error"));
        Assert.Equal("llm.auth", outcome.Error);
        Assert.False(outcome.RetryLater);
    }

    [Theory]
    [InlineData(429, "rate_limit_error")]
    [InlineData(529, "overloaded_error")]
    public async Task Rate_limits_and_overload_are_tried_again_later(int status, string type)
    {
        var (outcome, _) = await RunAsync(Error(status, type));
        Assert.True(outcome.RetryLater);
        Assert.Null(outcome.Error);
    }

    [Fact]
    public async Task A_bad_request_is_a_generic_error()
        => Assert.Equal("llm.error", (await RunAsync(Error(400, "invalid_request_error"))).Outcome.Error);
}

public class TranslationBudgetTests
{
    private sealed class Clock : TimeProvider
    {
        public DateTimeOffset Now = new(2026, 12, 19, 0, 0, 0, TimeSpan.Zero);
        public override DateTimeOffset GetUtcNow() => Now;
    }

    [Fact]
    public void AMemberGetsSoManyADayAndTheDayMovesOn()
    {
        var clock = new Clock();
        var budget = new Bytelog.Api.Translation.TranslationBudget(3, clock);
        Assert.True(budget.TrySpend(7) && budget.TrySpend(7) && budget.TrySpend(7));
        Assert.False(budget.TrySpend(7));
        Assert.True(budget.TrySpend(8));           // another author has their own
        clock.Now += TimeSpan.FromHours(23);
        Assert.False(budget.TrySpend(7));
        clock.Now += TimeSpan.FromHours(1);
        Assert.True(budget.TrySpend(7));
    }
}
