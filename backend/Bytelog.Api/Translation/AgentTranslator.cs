using System.Diagnostics;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Extensions.Options;

namespace Bytelog.Api.Translation;

/// <summary>
/// A coding-agent CLI on the server that may translate, from server configuration only
/// (<c>Translation:Agents</c>): the admin picks one of these ids and never types a command or path.
/// </summary>
public sealed class AgentConfig
{
    public string Id { get; set; } = "";
    /// <summary>"claude" (Claude Code) or "codex" (Codex CLI): decides the command line.</summary>
    public string Kind { get; set; } = "";
    /// <summary>A bare executable name looked up on PATH, or an absolute path.</summary>
    public string Path { get; set; } = "";
    public int TimeoutSeconds { get; set; } = 600;
}

public sealed class TranslationOptions
{
    public const string Section = "Translation";
    public List<AgentConfig> Agents { get; set; } = [];
    /// <summary>
    /// Translations made in a day for one author who is not an admin. Each is a call paid for with
    /// the site's key, and every saved edit asks for new ones.
    /// </summary>
    public int MemberDailyLimit { get; set; } = 30;
}

/// <summary>An agent as the admin page sees it.</summary>
public sealed record AgentDto(string Id, string Kind, bool Available);

public sealed partial class AgentCatalog(IOptions<TranslationOptions> options, ILogger<AgentCatalog> log)
{
    public const string Claude = "claude";
    public const string Codex = "codex";

    [GeneratedRegex("^[a-z0-9][a-z0-9_-]{0,39}$")]
    private static partial Regex IdPattern();

    private IReadOnlyList<AgentConfig>? _agents;

    /// <summary>The well-formed entries; others are skipped once with a warning.</summary>
    public IReadOnlyList<AgentConfig> All => _agents ??= Load();

    private List<AgentConfig> Load()
    {
        var list = new List<AgentConfig>();
        foreach (var a in options.Value.Agents)
        {
            var ok = IdPattern().IsMatch(a.Id) && a.Kind is Claude or Codex && a.Path.Length > 0
                && (System.IO.Path.IsPathRooted(a.Path) || !a.Path.Contains('/') && !a.Path.Contains('\\'))
                && a.TimeoutSeconds is > 0 and <= 3600 && list.All(x => x.Id != a.Id);
            if (ok) list.Add(a);
            else log.LogWarning("Translation:Agents entry {Id} is not valid and is ignored", a.Id);
        }
        return list;
    }

    public AgentConfig? Find(string? id) => id is null ? null : All.FirstOrDefault(a => a.Id == id);

    public IReadOnlyList<AgentDto> Describe() => All.Select(a => new AgentDto(a.Id, a.Kind, Resolve(a) is not null)).ToList();

    /// <summary>The executable's full path, or null when it isn't there.</summary>
    public static string? Resolve(AgentConfig a)
    {
        if (System.IO.Path.IsPathRooted(a.Path)) return IsExecutable(a.Path) ? a.Path : null;
        foreach (var dir in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(System.IO.Path.PathSeparator, StringSplitOptions.RemoveEmptyEntries))
        {
            if (!System.IO.Path.IsPathRooted(dir)) continue;   // never a relative PATH entry
            foreach (var name in OperatingSystem.IsWindows() ? [a.Path + ".exe", a.Path + ".cmd", a.Path] : new[] { a.Path })
            {
                var p = System.IO.Path.Combine(dir, name);
                if (IsExecutable(p)) return p;
            }
        }
        return null;
    }

    private static bool IsExecutable(string p)
    {
        if (!File.Exists(p)) return false;
        if (OperatingSystem.IsWindows()) return true;
        return (File.GetUnixFileMode(p) & (UnixFileMode.UserExecute | UnixFileMode.GroupExecute | UnixFileMode.OtherExecute)) != 0;
    }
}

/// <summary>
/// Translates by running a configured coding-agent CLI headless, with its tools off: the post on
/// stdin, a fresh empty working directory, a minimal environment, capped output and a timeout that
/// kills the whole process tree. No shell is involved. Nothing it reads or writes is logged.
/// </summary>
public sealed partial class AgentTranslator(AgentCatalog catalog, ILogger<AgentTranslator> log)
{
    /// <summary>The most stdout (and stderr) kept from a run.</summary>
    internal int MaxOutputBytes { get; init; } = 2 * 1024 * 1024;

    public const string ClaudePrompt = "Translate the post given on stdin as the system prompt instructs. Output only the JSON object.";

    internal static string SchemaJson() => JsonSerializer.Serialize(TranslationRules.Schema());

    /// <summary>Claude Code: print mode, no tools, no MCP, no hooks, no slash commands, no session saved, a JSON schema for the answer.</summary>
    internal static List<string> ClaudeArgs(string root, string? model, bool bare)
    {
        var args = new List<string>
        {
            "-p", ClaudePrompt,
            "--system-prompt-file", System.IO.Path.Combine(root, "system.txt"),
            // No built-in tools at all. Not "--disallowedTools *": that also takes away the tool
            // --json-schema answers through, and every run then ends at --max-turns, unanswered.
            "--tools", "",
            "--disallowedTools", "mcp__*",
            "--permission-mode", "dontAsk",
            "--strict-mcp-config",
            "--disable-slash-commands",
            "--no-session-persistence",
            "--settings", """{"disableAllHooks":true}""",
            "--output-format", "json",
            "--json-schema", SchemaJson(),
            "--max-turns", "3",
        };
        if (!string.IsNullOrEmpty(model)) args.AddRange(["--model", model]);
        // With an API key, bare mode: the key, not the server user's subscription login.
        if (bare) args.Add("--bare");
        return args;
    }

    /// <summary>
    /// Codex: exec with the prompt on stdin, nothing of the user's config or rules, a read-only
    /// sandbox, a schema for the answer. Unlike Claude Code, its tools cannot all be switched off (as
    /// of 0.177 it keeps command and agent tools whatever is disabled): what it is given can still
    /// read the server user's files and reach the network. So no Codex agent is registered by default;
    /// an operator who adds one under Translation:Agents should run the API where that is acceptable.
    /// </summary>
    internal static List<string> CodexArgs(string root, string work, string? model)
    {
        var args = new List<string>
        {
            "exec", "-",
            "--ephemeral",
            "--ignore-user-config",
            "--ignore-rules",
            "--skip-git-repo-check",
            "-s", "read-only",
            "-C", work,
            "--output-schema", System.IO.Path.Combine(root, "schema.json"),
            "-o", System.IO.Path.Combine(root, "out.json"),
            "--color", "never",
        };
        if (!string.IsNullOrEmpty(model)) args.AddRange(["-m", model]);
        return args;
    }

    /// <summary>
    /// PATH, HOME (the CLIs keep their login under HOME) and USER/LOGNAME (on macOS Claude Code reads
    /// its subscription login from the user's keychain, which it can't find without them), plus what
    /// turns off updates and telemetry. Nothing else of the server's environment is passed on.
    /// </summary>
    internal static Dictionary<string, string> EnvironmentFor(string kind, string? anthropicKey)
    {
        var env = new Dictionary<string, string>();
        foreach (var name in new[] { "PATH", "HOME", "USER", "LOGNAME" })
            if (Environment.GetEnvironmentVariable(name) is { Length: > 0 } v) env[name] = v;
        if (kind == AgentCatalog.Claude)
        {
            env["DISABLE_UPDATES"] = "1";
            env["DISABLE_TELEMETRY"] = "1";
            env["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"] = "1";
            env["CLAUDE_CODE_SKIP_PROMPT_HISTORY"] = "1";
            if (!string.IsNullOrEmpty(anthropicKey)) env["ANTHROPIC_API_KEY"] = anthropicKey;
        }
        return env;
    }

    internal static string Stdin(string kind, string from, string to, string? title, string body) =>
        kind == AgentCatalog.Claude
            ? TranslationRules.UserMessage(from, to, title, body)
            : TranslationRules.SystemPrompt + "\n" + TranslationRules.UserMessage(from, to, title, body);

    public async Task<TranslationOutcome> TranslateAsync(LlmTarget t, string from, string to, string? title, string body, CancellationToken ct)
    {
        var agent = catalog.Find(t.Agent);
        var exe = agent is null ? null : AgentCatalog.Resolve(agent);
        if (agent is null || exe is null) return TranslationOutcome.Fail("llm.agent_unavailable");

        var root = Directory.CreateTempSubdirectory("bytelog-agent-").FullName;   // owner-only on Unix
        try
        {
            var work = Directory.CreateDirectory(System.IO.Path.Combine(root, "work")).FullName;
            var model = string.IsNullOrEmpty(t.Model) ? null : t.Model;
            List<string> args;
            if (agent.Kind == AgentCatalog.Claude)
            {
                await File.WriteAllTextAsync(System.IO.Path.Combine(root, "system.txt"), TranslationRules.SystemPrompt, ct);
                args = ClaudeArgs(root, model, bare: !string.IsNullOrEmpty(t.ApiKey));
            }
            else
            {
                await File.WriteAllTextAsync(System.IO.Path.Combine(root, "schema.json"), SchemaJson(), ct);
                args = CodexArgs(root, work, model);
            }
            var env = EnvironmentFor(agent.Kind, agent.Kind == AgentCatalog.Claude ? t.ApiKey : null);
            var run = await RunAsync(exe, args, env, work, Stdin(agent.Kind, from, to, title, body),
                TimeSpan.FromSeconds(agent.TimeoutSeconds), ct);

            if (run.TimedOut)
            {
                log.LogWarning("Translation agent {Agent} timed out", agent.Id);
                return TranslationOutcome.Fail("translate.timeout");
            }
            if (run.Overflow)
            {
                log.LogWarning("Translation agent {Agent} wrote more than {Max} bytes", agent.Id, MaxOutputBytes);
                return TranslationOutcome.Fail("llm.error");
            }
            var outcome = agent.Kind == AgentCatalog.Claude
                ? FromClaude(run.ExitCode, run.Stdout, title, body)
                : await FromCodexAsync(run.ExitCode, System.IO.Path.Combine(root, "out.json"), title, body);
            if (!outcome.Ok) log.LogWarning("Translation agent {Agent} exited {ExitCode}: {Error}", agent.Id, run.ExitCode, outcome.Error);
            return outcome;
        }
        catch (Exception e) when (e is System.ComponentModel.Win32Exception or IOException or UnauthorizedAccessException)
        {
            log.LogWarning("Translation agent {Agent} could not run: {Type}", agent.Id, e.GetType().Name);
            return TranslationOutcome.Fail("llm.error");
        }
        finally
        {
            try { Directory.Delete(root, recursive: true); }
            catch (Exception e) when (e is IOException or UnauthorizedAccessException) { log.LogWarning("Could not remove {Dir}", root); }
        }
    }

    internal sealed record RunResult(int ExitCode, string Stdout, bool TimedOut, bool Overflow);

    internal async Task<RunResult> RunAsync(string exe, IReadOnlyList<string> args, IReadOnlyDictionary<string, string> env,
        string workDir, string stdin, TimeSpan timeout, CancellationToken ct)
    {
        var psi = new ProcessStartInfo(exe)
        {
            UseShellExecute = false,
            RedirectStandardInput = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
            WorkingDirectory = workDir,
            CreateNoWindow = true,
        };
        foreach (var a in args) psi.ArgumentList.Add(a);
        psi.Environment.Clear();
        foreach (var (k, v) in env) psi.Environment[k] = v;

        using var p = new Process { StartInfo = psi };
        p.Start();
        var overflow = false;
        void Kill() { try { p.Kill(entireProcessTree: true); } catch (InvalidOperationException) { } }

        async Task<string> ReadAsync(Stream s, bool killOnOverflow)
        {
            var kept = new MemoryStream();
            var buf = new byte[81920];
            int n;
            while ((n = await s.ReadAsync(buf)) > 0)
            {
                var room = MaxOutputBytes - (int)kept.Length;
                if (n > room)
                {
                    kept.Write(buf, 0, Math.Max(0, room));
                    if (killOnOverflow) { overflow = true; Kill(); }
                    // Keep draining (and dropping) so the process never blocks on a full pipe.
                    continue;
                }
                kept.Write(buf, 0, n);
            }
            return Encoding.UTF8.GetString(kept.GetBuffer(), 0, (int)kept.Length);
        }

        var stdout = ReadAsync(p.StandardOutput.BaseStream, killOnOverflow: true);
        var stderr = ReadAsync(p.StandardError.BaseStream, killOnOverflow: false);   // read only to keep the pipe moving; never used

        using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct);
        limit.CancelAfter(timeout);
        var timedOut = false;
        try
        {
            try
            {
                await p.StandardInput.BaseStream.WriteAsync(Encoding.UTF8.GetBytes(stdin), limit.Token);
                p.StandardInput.Close();
            }
            catch (IOException) { }   // it exited (or closed stdin) early; its exit code says the rest
            await p.WaitForExitAsync(limit.Token);
        }
        catch (OperationCanceledException)
        {
            Kill();
            if (ct.IsCancellationRequested) throw;
            timedOut = true;
        }
        // After the exit (or the kill) the pipes close; don't wait on a stray grandchild holding them.
        await Task.WhenAny(Task.WhenAll(stdout, stderr), Task.Delay(TimeSpan.FromSeconds(5), CancellationToken.None));
        if (!p.HasExited) { Kill(); await p.WaitForExitAsync(CancellationToken.None); }
        var output = stdout.IsCompletedSuccessfully ? stdout.Result : "";
        return new RunResult(timedOut ? -1 : p.ExitCode, output, timedOut, overflow);
    }

    [GeneratedRegex(@"api key|x-api-key|log ?in|authenticat|unauthori[sz]ed|oauth", RegexOptions.IgnoreCase)]
    private static partial Regex AuthText();

    /// <summary>Claude Code's <c>--output-format json</c> result.</summary>
    internal static TranslationOutcome FromClaude(int exitCode, string stdout, string? title, string body)
    {
        JsonDocument doc;
        try { doc = JsonDocument.Parse(stdout); }
        catch (JsonException) { return TranslationOutcome.Fail(exitCode == 0 ? "translate.invalid" : "llm.error"); }
        using (doc)
        {
            var r = doc.RootElement;
            if (r.ValueKind != JsonValueKind.Object) return TranslationOutcome.Fail("llm.error");
            string? Str(string name) => r.TryGetProperty(name, out var v) && v.ValueKind == JsonValueKind.String ? v.GetString() : null;
            switch (Str("stop_reason"))
            {
                case "refusal": return TranslationOutcome.Fail("translate.refused");
                case "max_tokens": return TranslationOutcome.Fail("translate.too_long");
            }
            var subtype = Str("subtype");
            if (subtype == "error_max_turns") return TranslationOutcome.Fail("translate.invalid");
            var isError = !r.TryGetProperty("is_error", out var ie) || ie.ValueKind != JsonValueKind.False;
            if (isError || subtype != "success")
                return TranslationOutcome.Fail(Str("result") is { } text && AuthText().IsMatch(text) ? "llm.auth" : "llm.error");
            if (r.TryGetProperty("structured_output", out var so) && so.ValueKind == JsonValueKind.Object)
                return LlmHttp.Parse(so.GetRawText(), title, body);
            return Str("result") is { } result ? LlmHttp.Parse(result, title, body) : TranslationOutcome.Fail("translate.invalid");
        }
    }

    /// <summary>Codex writes its last message (the JSON answer) to the -o file.</summary>
    internal async Task<TranslationOutcome> FromCodexAsync(int exitCode, string outFile, string? title, string body)
    {
        if (exitCode != 0) return TranslationOutcome.Fail("llm.error");
        var info = new FileInfo(outFile);
        if (!info.Exists) return TranslationOutcome.Fail("llm.error");
        if (info.Length > MaxOutputBytes) return TranslationOutcome.Fail("llm.error");
        return LlmHttp.Parse(await File.ReadAllTextAsync(outFile), title, body);
    }
}
