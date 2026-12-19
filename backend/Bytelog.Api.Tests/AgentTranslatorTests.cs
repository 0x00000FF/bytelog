using System.Diagnostics;
using System.Text;
using Bytelog.Api.Translation;
using Microsoft.Extensions.Logging.Abstractions;
using Microsoft.Extensions.Options;

namespace Bytelog.Api.Tests;

/// <summary>
/// Server agents run against fake executables: small sh scripts that record their argv, stdin,
/// environment and working directory, then print (or write) a canned answer. The real CLIs are never run.
/// </summary>
public sealed class AgentTranslatorTests : IDisposable
{
    /// <summary>USER and LOGNAME are passed on when the test's own environment has them (macOS keychain logins).</summary>
    private static IEnumerable<string> AccountNames =>
        new[] { "USER", "LOGNAME" }.Where(n => !string.IsNullOrEmpty(Environment.GetEnvironmentVariable(n)));

    private const string Key = "sk-ant-agent-test-key";
    private readonly string _dir = Directory.CreateTempSubdirectory("bytelog-fake-agent-").FullName;
    private string Fake => Path.Combine(_dir, "fake-agent");

    private static readonly string[] ShellVars = ["PWD", "SHLVL", "_", "OLDPWD"];

    public AgentTranslatorTests()
    {
        File.WriteAllText(Fake, """
            #!/bin/sh
            d="$(dirname "$0")"
            : > "$d/argv"
            prev=""
            out=""
            for a in "$@"; do
              printf '%s\036' "$a" >> "$d/argv"
              [ "$prev" = "-o" ] && out="$a"
              [ "$prev" = "--system-prompt-file" ] && cp "$a" "$d/system.copy"
              [ "$prev" = "--output-schema" ] && cp "$a" "$d/schema.copy"
              prev="$a"
            done
            cat > "$d/stdin"
            env > "$d/env"
            pwd > "$d/cwd"
            ls -A > "$d/cwdlist"
            if [ -f "$d/sleep" ]; then sleep 30 & echo $! > "$d/childpid"; wait; fi
            if [ -f "$d/big" ]; then head -c 3000000 /dev/zero | tr '\0' 'x'; fi
            [ -n "$out" ] && [ -f "$d/outfile" ] && cp "$d/outfile" "$out"
            [ -f "$d/stdout" ] && cat "$d/stdout"
            exit "$(cat "$d/exit" 2>/dev/null || echo 0)"
            """.Replace("\r\n", "\n"));
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(Fake, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
    }

    public void Dispose() => Directory.Delete(_dir, recursive: true);

    private AgentCatalog Catalog(string kind, int timeout = 30, string? path = null) =>
        new(Options.Create(new TranslationOptions { Agents = [new AgentConfig { Id = "fake", Kind = kind, Path = path ?? Fake, TimeoutSeconds = timeout }] }),
            NullLogger<AgentCatalog>.Instance);

    private async Task<(TranslationOutcome Outcome, ListLogger<AgentTranslator> Log)> RunAsync(
        string kind, string? model = null, string? key = null, int timeout = 30, string? title = "제목", string body = "본문")
    {
        var log = new ListLogger<AgentTranslator>();
        var outcome = await new AgentTranslator(Catalog(kind, timeout), log)
            .TranslateAsync(new LlmTarget("agent", model ?? "", key, null, "fake"), "ko", "en", title, body, CancellationToken.None);
        return (outcome, log);
    }

    private string[] Argv => File.ReadAllText(Path.Combine(_dir, "argv")).Split('\x1e')[..^1];
    private string Stdin => File.ReadAllText(Path.Combine(_dir, "stdin"));
    private Dictionary<string, string> Env => File.ReadAllLines(Path.Combine(_dir, "env"))
        .Where(l => l.Contains('=')).Select(l => l.Split('=', 2)).Where(kv => !ShellVars.Contains(kv[0])).ToDictionary(kv => kv[0], kv => kv[1]);
    private string Cwd => File.ReadAllText(Path.Combine(_dir, "cwd")).Trim();
    private void Answer(string stdout, int exit = 0)
    {
        File.WriteAllText(Path.Combine(_dir, "stdout"), stdout);
        File.WriteAllText(Path.Combine(_dir, "exit"), exit.ToString());
    }
    private static string ClaudeResult(string? structured = """{"title":"Title","body":"Body"}""", string subtype = "success",
        bool isError = false, string stop = "end_turn", string result = "") =>
        $$"""{"type":"result","subtype":"{{subtype}}","is_error":{{(isError ? "true" : "false")}},"stop_reason":"{{stop}}","result":{{System.Text.Json.JsonSerializer.Serialize(result)}}{{(structured is null ? "" : $",\"structured_output\":{structured}")}}}""";

    [Fact]
    public async Task Claude_code_gets_exactly_the_documented_command_line_and_no_key_without_one()
    {
        Answer(ClaudeResult());
        var (outcome, _) = await RunAsync("claude");
        Assert.True(outcome.Ok, outcome.Error);
        Assert.Equal(("Title", "Body"), (outcome.Title, outcome.Body));

        var argv = Argv;
        var system = argv[3];
        Assert.EndsWith("/system.txt", system);
        Assert.Equal(
        [
            "-p", "Translate the post given on stdin as the system prompt instructs. Output only the JSON object.",
            "--system-prompt-file", system,
            "--tools", "",
            "--disallowedTools", "mcp__*",
            "--permission-mode", "dontAsk",
            "--strict-mcp-config",
            "--disable-slash-commands",
            "--no-session-persistence",
            "--settings", """{"disableAllHooks":true}""",
            "--output-format", "json",
            "--json-schema", AgentTranslator.SchemaJson(),
            "--max-turns", "3",
        ], argv);
        Assert.Equal(TranslationRules.SystemPrompt, File.ReadAllText(Path.Combine(_dir, "system.copy")));
        Assert.Equal(TranslationRules.UserMessage("ko", "en", "제목", "본문"), Stdin);

        var env = Env;
        Assert.Equal(new[] { "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "CLAUDE_CODE_SKIP_PROMPT_HISTORY", "DISABLE_TELEMETRY", "DISABLE_UPDATES", "HOME", "PATH" }
                .Concat(AccountNames).Order(StringComparer.Ordinal),
            env.Keys.Order(StringComparer.Ordinal));
        Assert.All(new[] { "DISABLE_UPDATES", "DISABLE_TELEMETRY", "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC", "CLAUDE_CODE_SKIP_PROMPT_HISTORY" },
            k => Assert.Equal("1", env[k]));
        Assert.Equal(Environment.GetEnvironmentVariable("PATH"), env["PATH"]);
        Assert.Equal(Environment.GetEnvironmentVariable("HOME"), env["HOME"]);
    }

    [Fact]
    public async Task With_an_anthropic_key_claude_code_runs_bare_with_the_key_in_its_environment()
    {
        Answer(ClaudeResult());
        var (outcome, log) = await RunAsync("claude", model: "claude-sonnet-5-5", key: Key);
        Assert.True(outcome.Ok, outcome.Error);
        var argv = Argv;
        Assert.Equal(["--model", "claude-sonnet-5-5", "--bare"], argv[^3..]);
        Assert.Equal(Key, Env["ANTHROPIC_API_KEY"]);
        Assert.DoesNotContain(argv, a => a.Contains(Key));
        Assert.DoesNotContain(Key, Stdin);
        Assert.All(log.Lines, l => Assert.DoesNotContain(Key, l));
    }

    [Fact]
    public async Task It_runs_in_a_fresh_empty_directory_that_is_removed_afterwards()
    {
        Answer(ClaudeResult());
        await RunAsync("claude");
        var cwd = Cwd;
        Assert.EndsWith("/work", cwd);
        Assert.Equal("", File.ReadAllText(Path.Combine(_dir, "cwdlist")).Trim());
        Assert.False(Directory.Exists(cwd));
        Assert.False(Directory.Exists(Path.GetDirectoryName(cwd)));
    }

    [Fact]
    public async Task No_shell_reads_the_arguments()
    {
        var pwned = Path.Combine(_dir, "pwned");
        var model = $"m;$(touch${{IFS}}{pwned})`touch${{IFS}}{pwned}`";
        Answer(ClaudeResult());
        await RunAsync("claude", model: model);
        Assert.Contains(model, Argv);
        Assert.False(File.Exists(pwned));
    }

    [Theory]
    [InlineData("refusal", "success", false, "translate.refused")]
    [InlineData("max_tokens", "success", false, "translate.too_long")]
    [InlineData("end_turn", "error_max_turns", true, "translate.invalid")]
    [InlineData("end_turn", "error_during_execution", true, "llm.error")]
    [InlineData("end_turn", "success", true, "llm.error")]
    public async Task Claude_code_results_map_to_codes(string stop, string subtype, bool isError, string code)
    {
        Answer(ClaudeResult(stop: stop, subtype: subtype, isError: isError), exit: isError ? 1 : 0);
        Assert.Equal(code, (await RunAsync("claude")).Outcome.Error);
    }

    [Fact]
    public async Task A_login_problem_is_an_auth_error()
    {
        Answer(ClaudeResult(structured: null, isError: true, result: "Invalid API key · Please run /login"), exit: 1);
        Assert.Equal("llm.auth", (await RunAsync("claude")).Outcome.Error);
    }

    [Fact]
    public async Task Without_structured_output_the_result_text_is_parsed()
    {
        Answer(ClaudeResult(structured: null, result: """{"title":"From result","body":"B"}"""));
        Assert.Equal("From result", (await RunAsync("claude")).Outcome.Title);
        Answer(ClaudeResult(structured: null, result: "I translated it for you."));
        Assert.Equal("translate.invalid", (await RunAsync("claude")).Outcome.Error);
        Answer(ClaudeResult(structured: """{"title":"T"}"""));
        Assert.Equal("translate.invalid", (await RunAsync("claude")).Outcome.Error);
        Answer("not json at all");
        Assert.Equal("translate.invalid", (await RunAsync("claude")).Outcome.Error);
    }

    [Fact]
    public async Task Codex_gets_exactly_its_command_line_the_post_on_stdin_and_no_extra_environment()
    {
        File.WriteAllText(Path.Combine(_dir, "outfile"), """{"title":"Codex title","body":"Codex body"}""");
        var (outcome, _) = await RunAsync("codex", model: "gpt-5-codex", key: Key);
        Assert.True(outcome.Ok, outcome.Error);
        Assert.Equal(("Codex title", "Codex body"), (outcome.Title, outcome.Body));

        var argv = Argv;
        var work = argv[Array.IndexOf(argv, "-C") + 1];
        var root = Path.GetDirectoryName(work)!;
        Assert.Equal(
        [
            "exec", "-", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check",
            "-s", "read-only", "-C", work, "--output-schema", Path.Combine(root, "schema.json"), "-o", Path.Combine(root, "out.json"),
            "--color", "never", "-m", "gpt-5-codex",
        ], argv);
        Assert.EndsWith(work, Cwd);   // pwd resolves macOS's /var -> /private/var
        Assert.Equal(AgentTranslator.SchemaJson(), File.ReadAllText(Path.Combine(_dir, "schema.copy")));
        Assert.StartsWith(TranslationRules.SystemPrompt, Stdin);
        Assert.EndsWith(TranslationRules.UserMessage("ko", "en", "제목", "본문"), Stdin);
        // Codex never gets the Anthropic key, nor anything but PATH, HOME and the account's name.
        Assert.Equal(new[] { "HOME", "PATH" }.Concat(AccountNames).Order(StringComparer.Ordinal), Env.Keys.Order(StringComparer.Ordinal));
        Assert.False(Directory.Exists(root));
    }

    [Fact]
    public async Task Codex_failures()
    {
        File.WriteAllText(Path.Combine(_dir, "outfile"), """{"title":"T","body":"B"}""");
        Answer("", exit: 2);
        Assert.Equal("llm.error", (await RunAsync("codex")).Outcome.Error);
        File.Delete(Path.Combine(_dir, "outfile"));
        Answer("", exit: 0);
        Assert.Equal("llm.error", (await RunAsync("codex")).Outcome.Error);
        File.WriteAllText(Path.Combine(_dir, "outfile"), "Done! The post is translated.");
        Assert.Equal("translate.invalid", (await RunAsync("codex")).Outcome.Error);
    }

    [Fact]
    public async Task A_timeout_kills_the_whole_process_tree()
    {
        File.WriteAllText(Path.Combine(_dir, "sleep"), "");
        var watch = Stopwatch.StartNew();
        var (outcome, _) = await RunAsync("claude", timeout: 1);
        Assert.Equal("translate.timeout", outcome.Error);
        Assert.True(watch.Elapsed < TimeSpan.FromSeconds(15), watch.Elapsed.ToString());
        var child = int.Parse(File.ReadAllText(Path.Combine(_dir, "childpid")).Trim());
        await Task.Delay(300);
        Assert.False(IsAlive(child), "the agent's child process is still running");
    }

    private static bool IsAlive(int pid)
    {
        try { return !Process.GetProcessById(pid).HasExited; }
        catch (ArgumentException) { return false; }
    }

    [Fact]
    public async Task Output_past_the_cap_is_an_error()
    {
        File.WriteAllText(Path.Combine(_dir, "big"), "");
        Assert.Equal("llm.error", (await RunAsync("claude")).Outcome.Error);
    }

    [Fact]
    public async Task A_missing_executable_is_unavailable()
    {
        var catalog = Catalog("claude", path: Path.Combine(_dir, "not-there"));
        Assert.False(Assert.Single(catalog.Describe()).Available);
        var outcome = await new AgentTranslator(catalog, NullLogger<AgentTranslator>.Instance)
            .TranslateAsync(new LlmTarget("agent", "", null, null, "fake"), "ko", "en", null, "x", CancellationToken.None);
        Assert.Equal("llm.agent_unavailable", outcome.Error);
        Assert.Equal("llm.agent_unavailable", (await new AgentTranslator(catalog, NullLogger<AgentTranslator>.Instance)
            .TranslateAsync(new LlmTarget("agent", "", null, null, "other"), "ko", "en", null, "x", CancellationToken.None)).Error);
    }

    [Fact]
    public void Only_well_formed_agents_are_configured_and_names_are_looked_up_on_path()
    {
        var catalog = new AgentCatalog(Options.Create(new TranslationOptions
        {
            Agents =
            [
                new AgentConfig { Id = "sh", Kind = "codex", Path = "sh" },
                new AgentConfig { Id = "rel", Kind = "claude", Path = "bin/claude" },
                new AgentConfig { Id = "bad-kind", Kind = "bash", Path = "sh" },
                new AgentConfig { Id = "Bad Id", Kind = "claude", Path = "sh" },
                new AgentConfig { Id = "sh", Kind = "claude", Path = "sh" },
                new AgentConfig { Id = "none", Kind = "claude", Path = "definitely-not-installed-xyz" },
            ],
        }), NullLogger<AgentCatalog>.Instance);
        Assert.Equal([new AgentDto("sh", "codex", true), new AgentDto("none", "claude", false)], catalog.Describe());
        Assert.Null(catalog.Find("rel"));
    }

    [Fact]
    public void Server_agents_translate_only_what_admins_wrote()
    {
        Assert.False(TranslationRules.MayTranslateWith("agent", authorIsAdmin: false));
        Assert.True(TranslationRules.MayTranslateWith("agent", authorIsAdmin: true));
        Assert.True(TranslationRules.MayTranslateWith("openai", authorIsAdmin: false));
    }

    [Fact]
    public void An_agent_translation_records_the_agent_and_model()
    {
        Assert.Equal("agent:claude-code", new LlmTarget("agent", "", Key, null, "claude-code").Label);
        Assert.Equal("agent:codex:gpt-5-codex", new LlmTarget("agent", "gpt-5-codex", null, null, "codex").Label);
    }
}
