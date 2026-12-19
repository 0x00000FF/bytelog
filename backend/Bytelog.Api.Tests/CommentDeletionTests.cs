using Bytelog.Api.Data;
using Bytelog.Api.Entries;

namespace Bytelog.Api.Tests;

/// <summary>
/// Deleted comments: a comment its author withdraws stays as a mark in its place; one an admin takes
/// down goes, with a mark only where replies hang under it; older deletions behave as before. Who
/// deleted it, and whether a kept comment still fits its thread to be restored.
/// </summary>
public class CommentDeletionTests
{
    private const long PostAuthor = 1, Alice = 2, Bob = 3, Admin = 9;
    private static long _next = 100;

    private static EntryRow Row(long? parentId, long author = Alice, string visibility = "public", string? deletedBy = null, bool deleted = false,
        string kind = EntryKinds.Post, DateTime? restoredAt = null) => new()
    {
        Id = _next++, PublicId = $"e{_next:D11}", ParentId = parentId, RootId = parentId is null ? null : 1, AuthorId = author,
        Visibility = visibility, DeletedAt = deleted || deletedBy is not null ? DateTime.UtcNow : null, DeletedBy = deletedBy, Kind = kind,
        RestoredAt = restoredAt,
    };

    private static List<long> Shown(EntryRow root, Viewer viewer, params EntryRow[] below) =>
        EntryService.Prune(root, below, viewer, root.AuthorId, adminSeesPrivate: root.IsGuestbook && viewer.IsAdmin).Select(r => r.Id).ToList();

    [Fact]
    public void A_comment_its_author_deleted_stays_as_a_mark_without_replies()
    {
        var post = Row(null, PostAuthor);
        var gone = Row(post.Id, deletedBy: "author");
        Assert.Equal([gone.Id], Shown(post, Viewer.Anonymous, gone));
        Assert.Equal([gone.Id], Shown(post, new Viewer(Bob, false), gone));
    }

    [Fact]
    public void A_comment_an_admin_deleted_goes_unless_replies_hang_under_it()
    {
        var post = Row(null, PostAuthor);
        var taken = Row(post.Id, deletedBy: "admin");
        Assert.Empty(Shown(post, Viewer.Anonymous, taken));
        var reply = Row(taken.Id, Bob);
        Assert.Equal([taken.Id, reply.Id], Shown(post, Viewer.Anonymous, taken, reply));
    }

    [Fact]
    public void Older_deletions_keep_their_rule()
    {
        var post = Row(null, PostAuthor);
        var old = Row(post.Id, deleted: true);
        Assert.Empty(Shown(post, Viewer.Anonymous, old));
        var reply = Row(old.Id, Bob);
        Assert.Equal([old.Id, reply.Id], Shown(post, Viewer.Anonymous, old, reply));
    }

    [Fact]
    public void A_private_comment_leaves_its_mark_only_where_it_was_seen()
    {
        var post = Row(null, PostAuthor);
        var secret = Row(post.Id, Alice, "private", deletedBy: "author");
        Assert.Empty(Shown(post, new Viewer(Bob, false), secret));
        Assert.Equal([secret.Id], Shown(post, new Viewer(Alice, false), secret));
        Assert.Equal([secret.Id], Shown(post, new Viewer(PostAuthor, false), secret));
    }

    [Fact]
    public void Guestbook_replies_follow_the_same_rules()
    {
        var entry = Row(null, PostAuthor, kind: EntryKinds.Guestbook);
        var withdrawn = Row(entry.Id, Alice, deletedBy: "author", kind: EntryKinds.Guestbook);
        var taken = Row(entry.Id, Bob, deletedBy: "admin", kind: EntryKinds.Guestbook);
        Assert.Equal([withdrawn.Id], Shown(entry, Viewer.Anonymous, withdrawn, taken));
        Assert.Equal([withdrawn.Id], Shown(entry, new Viewer(Admin, true), withdrawn, taken));
    }

    [Theory]
    [InlineData(Alice, Alice, "author")]
    [InlineData(Alice, Admin, "admin")]
    [InlineData(Admin, Admin, "author")]
    public void A_deletion_is_by_the_author_or_an_admin(long author, long deleter, string expected)
        => Assert.Equal(expected, EntryRepository.DeletedByOf(author, deleter));

    [Fact]
    public void A_kept_comment_comes_back_only_if_it_still_fits_its_thread()
    {
        var salt = new byte[16];
        var other = Enumerable.Repeat((byte)7, 16).ToArray();
        Assert.True(EntryRepository.RestoreFits(false, null, null, encrypted: false, null, null));
        Assert.False(EntryRepository.RestoreFits(false, null, null, encrypted: true, 600_000, salt));
        Assert.True(EntryRepository.RestoreFits(true, 600_000, salt, encrypted: true, 600_000, (byte[])salt.Clone()));
        Assert.False(EntryRepository.RestoreFits(true, 600_000, salt, encrypted: true, 600_000, other));
        Assert.False(EntryRepository.RestoreFits(true, 600_000, salt, encrypted: true, 700_000, salt));
        Assert.False(EntryRepository.RestoreFits(true, 600_000, salt, encrypted: false, null, null));
    }
}
