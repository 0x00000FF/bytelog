using System.Data;
using System.Threading.Channels;
using Dapper;
using Npgsql;

namespace Bytelog.Api.Translation;

/// <summary>Posts with translation work waiting. The worker takes one at a time.</summary>
public sealed class TranslationQueue
{
    private readonly Channel<long> _channel = Channel.CreateUnbounded<long>(new UnboundedChannelOptions { SingleReader = true });

    public void Enqueue(long entryId) => _channel.Writer.TryWrite(entryId);

    public ChannelReader<long> Reader => _channel.Reader;
}

public sealed class TranslationRow
{
    public long EntryId { get; init; }
    public string Lang { get; init; } = "";
    public string? Title { get; init; }
    public string Body { get; init; } = "";
    public string Status { get; init; } = TranslationStatus.Pending;
    public int SourceRevision { get; init; }
    public string? Error { get; init; }
    public string Format { get; init; } = Docs.BodyFormats.Text;
}

/// <summary>The post as the worker translates it.</summary>
/// <param name="AuthorIsAdmin">The author is an admin now (a server agent translates only theirs).</param>
public sealed record TranslationSource(string? Lang, string? Title, string Body, int Revision, bool Translatable, bool AuthorIsAdmin = false,
    string Format = Docs.BodyFormats.Text, long AuthorId = 0);

public sealed class TranslationRepository(NpgsqlDataSource db)
{
    /// <summary>
    /// Makes a post's translation rows match what it asks for, at its current revision: rows for
    /// languages no longer wanted go; wanted ones are (re)queued when the content or the source
    /// language changed, or when they had failed. Runs in the caller's transaction.
    /// </summary>
    public static async Task SyncAsync(NpgsqlConnection conn, IDbTransaction tx, long entryId, IReadOnlyList<string> targets,
        int revision, bool langChanged)
    {
        var langs = targets.ToArray();
        await conn.ExecuteAsync("""
            DELETE FROM entry_translations WHERE entry_id = @entryId AND NOT (lang = ANY(@langs));
            INSERT INTO entry_translations (entry_id, lang, status, source_revision)
            SELECT @entryId, l, 'pending', @revision FROM unnest(@langs) AS l
            ON CONFLICT (entry_id, lang) DO UPDATE
                SET status = 'pending', source_revision = excluded.source_revision, error = NULL, updated_at = now()
                WHERE entry_translations.source_revision <> excluded.source_revision
                   OR entry_translations.status = 'failed' OR @langChanged;
            """, new { entryId, langs, revision, langChanged }, tx);
    }

    public async Task<IReadOnlyList<long>> PendingEntryIdsAsync()
    {
        await using var conn = await db.OpenConnectionAsync();
        return (await conn.QueryAsync<long>(
            "SELECT DISTINCT entry_id FROM entry_translations WHERE status = 'pending' ORDER BY entry_id")).AsList();
    }

    public async Task<IReadOnlyList<string>> PendingLangsAsync(long entryId)
    {
        await using var conn = await db.OpenConnectionAsync();
        return (await conn.QueryAsync<string>(
            "SELECT lang FROM entry_translations WHERE entry_id = @entryId AND status = 'pending' ORDER BY lang", new { entryId })).AsList();
    }

    /// <summary>The post's current text, or null when it is gone. Protected posts are never translatable.</summary>
    public async Task<TranslationSource?> GetSourceAsync(long entryId)
    {
        await using var conn = await db.OpenConnectionAsync();
        var row = await conn.QuerySingleOrDefaultAsync<(string? Lang, string? Title, string Body, int Revision, bool Translatable, bool AuthorIsAdmin, string Format, long AuthorId)>("""
            SELECT e.lang, e.title, e.body, e.revision, (e.parent_id IS NULL AND e.ciphertext IS NULL AND e.kind = 'post') AS translatable,
                   COALESCE(u.is_admin, false) AS author_is_admin, e.format, e.author_id
            FROM entries e LEFT JOIN users u ON u.id = e.author_id
            WHERE e.id = @entryId AND e.deleted_at IS NULL
            """, new { entryId });
        return row == default ? null : new TranslationSource(row.Lang, row.Title, row.Body, row.Revision, row.Translatable, row.AuthorIsAdmin, row.Format, row.AuthorId);
    }

    /// <summary>Stores a finished translation, unless the row moved on meanwhile (see <see cref="TranslationRules.ShouldStore"/>).</summary>
    /// <param name="format">The translation's format (a document's translation is a document).</param>
    /// <param name="bodyText">A document translation's plain text (excerpts); null for text.</param>
    public async Task<bool> StoreAsync(long entryId, string lang, int revision, string from, string model, TranslationOutcome outcome,
        string format = Docs.BodyFormats.Text, string? bodyText = null)
    {
        await using var conn = await db.OpenConnectionAsync();
        await using var tx = await conn.BeginTransactionAsync();
        var row = await conn.QuerySingleOrDefaultAsync<(int SourceRevision, string Status, string? CurrentLang)>("""
            SELECT t.source_revision, t.status, e.lang
            FROM entry_translations t JOIN entries e ON e.id = t.entry_id
            WHERE t.entry_id = @entryId AND t.lang = @lang
            FOR UPDATE OF t
            """, new { entryId, lang }, tx);
        if (row == default || !TranslationRules.ShouldStore(revision, from, row.SourceRevision, row.Status, row.CurrentLang))
            return false;

        await conn.ExecuteAsync(outcome.Ok
            ? """
              UPDATE entry_translations SET status = 'done', title = @Title, body = @Body, model = @model, error = NULL, updated_at = now(),
                     format = @format, body_text = @bodyText
              WHERE entry_id = @entryId AND lang = @lang
              """
            : """
              UPDATE entry_translations SET status = 'failed', model = @model, error = @Error, updated_at = now()
              WHERE entry_id = @entryId AND lang = @lang
              """, new { entryId, lang, model, outcome.Title, outcome.Body, outcome.Error, format, bodyText }, tx);
        await tx.CommitAsync();
        return true;
    }

    /// <summary>Marks rows that can never be done for this post (gone or protected) as failed.</summary>
    public async Task FailAllPendingAsync(long entryId, string error)
    {
        await using var conn = await db.OpenConnectionAsync();
        await conn.ExecuteAsync("""
            UPDATE entry_translations SET status = 'failed', error = @error, updated_at = now()
            WHERE entry_id = @entryId AND status = 'pending'
            """, new { entryId, error });
    }

    /// <summary>Queues a post's failed (and still pending) translations again at its current revision.</summary>
    public async Task<int> RetryAsync(long entryId)
    {
        await using var conn = await db.OpenConnectionAsync();
        return await conn.ExecuteAsync("""
            UPDATE entry_translations t SET status = 'pending', error = NULL, source_revision = e.revision, updated_at = now()
            FROM entries e
            WHERE e.id = t.entry_id AND t.entry_id = @entryId AND t.status IN ('pending', 'failed')
            """, new { entryId });
    }

    public async Task<ILookup<long, TranslationRow>> ForEntriesAsync(IReadOnlyCollection<long> entryIds)
    {
        var ids = entryIds.Distinct().ToArray();
        if (ids.Length == 0) return Array.Empty<TranslationRow>().ToLookup(r => r.EntryId);
        await using var conn = await db.OpenConnectionAsync();
        var rows = await conn.QueryAsync<TranslationRow>("""
            SELECT entry_id, lang, title, body, status, source_revision, error, format
            FROM entry_translations WHERE entry_id = ANY(@ids)
            ORDER BY entry_id, array_position(ARRAY['ko', 'en', 'ja'], lang), lang
            """, new { ids });
        return rows.ToLookup(r => r.EntryId);
    }
}
