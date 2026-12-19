namespace Bytelog.Api.Translation;

/// <summary>
/// Makes pending translations, one post and one language at a time. Rows wait while translation is
/// switched off or has no key; saving the LLM settings wakes the worker again. A rate-limited call
/// leaves its row pending and the post is tried again after a growing pause.
/// </summary>
public sealed class TranslationWorker(
    TranslationQueue queue, TranslationRepository repo, LlmSettingsStore settings, LlmTranslator translator,
    TimeProvider clock, ILogger<TranslationWorker> log, Microsoft.Extensions.Options.IOptions<TranslationOptions> options) : BackgroundService
{
    private readonly TranslationBudget _budget = new(options.Value.MemberDailyLimit, clock);
    private static readonly TimeSpan MinBackoff = TimeSpan.FromSeconds(30);
    private static readonly TimeSpan MaxBackoff = TimeSpan.FromMinutes(15);
    private TimeSpan _backoff = MinBackoff;

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        try
        {
            foreach (var id in await repo.PendingEntryIdsAsync()) queue.Enqueue(id);
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            log.LogWarning(e, "Could not load pending translations");
        }

        await foreach (var entryId in queue.Reader.ReadAllAsync(stoppingToken))
        {
            try
            {
                await ProcessAsync(entryId, stoppingToken);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                return;
            }
            catch (Exception e)
            {
                log.LogError(e, "Translating entry {EntryId} failed", entryId);
            }
        }
    }

    private async Task ProcessAsync(long entryId, CancellationToken ct)
    {
        var s = await settings.GetAsync();
        // Stays pending until translation is switched on with a provider it can call.
        if (!s.Configured || settings.Target(s) is not { } target) return;

        foreach (var lang in await repo.PendingLangsAsync(entryId))
        {
            var source = await repo.GetSourceAsync(entryId);
            if (source is null) return;   // deleted: its rows went with it
            if (!source.Translatable || source.Lang is null)
            {
                await repo.FailAllPendingAsync(entryId, source.Translatable ? "translate.lang_required" : "translate.protected");
                return;
            }
            if (source.Lang == lang) continue;
            if (!TranslationRules.MayTranslateWith(target.Provider, source.AuthorIsAdmin))
            {
                // A post is untrusted text; a server agent only ever sees what an admin wrote.
                await repo.StoreAsync(entryId, lang, source.Revision, source.Lang, target.Label, TranslationOutcome.Fail("translate.untrusted"));
                continue;
            }

            if (!source.AuthorIsAdmin && !_budget.TrySpend(source.AuthorId))
            {
                await repo.StoreAsync(entryId, lang, source.Revision, source.Lang, target.Label, TranslationOutcome.Fail("translate.quota"));
                continue;
            }

            // A document goes out as segments and comes back into a copy of itself (see DocTranslation).
            Docs.DocTranslation.Prepared? doc = null;
            if (source.Format == Docs.BodyFormats.Doc)
            {
                if (!Docs.DocRules.TryValidate(source.Body, out var valid, out _))
                {
                    await repo.StoreAsync(entryId, lang, source.Revision, source.Lang, target.Label, TranslationOutcome.Fail("translate.invalid"));
                    continue;
                }
                doc = Docs.DocTranslation.Prepare(valid.Root);
            }

            var outcome = await translator.TranslateAsync(target, source.Lang, lang, source.Title, doc?.Body ?? source.Body, ct);
            if (outcome.RetryLater)
            {
                var wait = _backoff;
                _backoff = TimeSpan.FromTicks(Math.Min(_backoff.Ticks * 2, MaxBackoff.Ticks));
                log.LogInformation("Translation rate limited; trying entry {EntryId} again in {Wait}", entryId, wait);
                _ = RequeueLaterAsync(entryId, wait, ct);
                return;
            }
            _backoff = MinBackoff;
            var format = Docs.BodyFormats.Text;
            string? bodyText = null;
            if (doc is not null && outcome.Ok)
            {
                (outcome, bodyText) = Docs.DocTranslation.Finish(doc, outcome);
                format = Docs.BodyFormats.Doc;
            }
            var stored = await repo.StoreAsync(entryId, lang, source.Revision, source.Lang, target.Label, outcome,
                format, outcome.Ok ? bodyText : null);
            log.LogInformation("Translation of entry {EntryId} into {Lang}: {Result}", entryId, lang,
                !stored ? "superseded" : outcome.Ok ? "done" : outcome.Error);
        }
    }

    private async Task RequeueLaterAsync(long entryId, TimeSpan wait, CancellationToken ct)
    {
        try
        {
            await Task.Delay(wait, clock, ct);
            queue.Enqueue(entryId);
        }
        catch (OperationCanceledException) { }
    }
}
