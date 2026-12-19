using System.Security.Cryptography;
using System.Text;
using Bytelog.Api.Data;
using Bytelog.Api.Entries;

namespace Bytelog.Api.Tests;

public class AccessProofTests
{
    private const long Author = 1, Reader = 2, Admin = 3, ReplyAuthor = 4;

    private static readonly byte[] Token = HMACSHA256.HashData(new byte[32], Encoding.UTF8.GetBytes("bytelog:access:v1"));
    private static readonly byte[] StoredHash = SHA256.HashData(Token);

    private static PostAccess Post(bool isProtected = true, byte[]? hash = null) => new(10, isProtected, Author, hash);

    private static ProtectionInput Protection(string? token) => new(
        600_000, Convert.ToBase64String(new byte[16]), Convert.ToBase64String(new byte[12]), Convert.ToBase64String(new byte[48]), token);

    // ---- token and hash -----------------------------------------------------------------------

    [Fact]
    public void A_token_is_32_bytes_of_base64()
    {
        Assert.True(AccessProof.TryParse(Convert.ToBase64String(Token), out var t));
        Assert.Equal(Token, t);
        Assert.False(AccessProof.TryParse(Convert.ToBase64String(new byte[31]), out _));
        Assert.False(AccessProof.TryParse(Convert.ToBase64String(new byte[33]), out _));
        Assert.False(AccessProof.TryParse("not base64!", out _));
        Assert.False(AccessProof.TryParse("", out _));
        Assert.False(AccessProof.TryParse(null, out _));
        Assert.False(AccessProof.TryParse(new string('A', 200), out _));
    }

    [Fact]
    public void The_server_keeps_the_sha256_of_the_token_and_compares_it()
    {
        Assert.Equal(StoredHash, AccessProof.Hash(Token));
        Assert.True(AccessProof.Matches(StoredHash, Token));
        var other = (byte[])Token.Clone();
        other[0] ^= 1;
        Assert.False(AccessProof.Matches(StoredHash, other));
        Assert.False(AccessProof.Matches(StoredHash, null));
        Assert.False(AccessProof.Matches(null, Token));
        // The stored hash itself is not a token.
        Assert.False(AccessProof.Matches(StoredHash, StoredHash));
    }

    [Fact]
    public void A_wrong_proof_is_rejected_but_a_post_without_a_hash_counts_nothing()
    {
        var wrong = new AccessProof(new byte[32]);
        Assert.False(wrong.Verify(StoredHash));
        Assert.True(wrong.Rejected);

        var malformed = new AccessProof(null);
        Assert.False(malformed.Verify(StoredHash));
        Assert.True(malformed.Rejected);

        var legacy = new AccessProof(Token);
        Assert.False(legacy.Verify(null));
        Assert.False(legacy.Rejected);

        var right = new AccessProof(Token);
        Assert.True(right.Verify(StoredHash));
        Assert.False(right.Rejected);
    }

    [Fact]
    public void Wrong_proofs_are_limited_per_client()
    {
        using var limiter = new AccessProofLimiter(3, TimeSpan.FromMinutes(10));
        Assert.False(limiter.IsBlocked("a"));
        for (var i = 0; i < 3; i++) limiter.RecordMiss("a");
        Assert.True(limiter.IsBlocked("a"));
        Assert.False(limiter.IsBlocked("b"));
        // Checking does not use up anything.
        for (var i = 0; i < 10; i++) Assert.False(limiter.IsBlocked("c"));
    }

    // ---- who sees replies ---------------------------------------------------------------------

    [Fact]
    public void Replies_of_an_unprotected_post_are_open_to_everyone()
    {
        Assert.True(EntryService.RepliesOpen(Post(isProtected: false), Viewer.Anonymous, null));
        Assert.True(EntryService.RepliesOpen(Post(isProtected: false), new Viewer(Reader, false), new AccessProof(new byte[32])));
    }

    [Fact]
    public void Replies_of_a_protected_post_need_the_proof()
    {
        var post = Post(hash: StoredHash);
        Assert.False(EntryService.RepliesOpen(post, Viewer.Anonymous, null));
        Assert.False(EntryService.RepliesOpen(post, new Viewer(Reader, false), null));
        Assert.False(EntryService.RepliesOpen(post, Viewer.Anonymous, new AccessProof(new byte[32])));
        Assert.True(EntryService.RepliesOpen(post, Viewer.Anonymous, new AccessProof(Token)));
        Assert.True(EntryService.RepliesOpen(post, new Viewer(Reader, false), new AccessProof(Token)));
    }

    [Fact]
    public void The_author_and_admins_always_see_the_replies()
    {
        var post = Post(hash: StoredHash);
        Assert.True(EntryService.RepliesOpen(post, new Viewer(Author, false), null));
        Assert.True(EntryService.RepliesOpen(post, new Viewer(Admin, true), null));
        Assert.True(EntryService.RepliesOpen(Post(hash: null), new Viewer(Author, false), null));
        Assert.True(EntryService.RepliesOpen(Post(hash: null), new Viewer(Admin, true), null));
    }

    [Fact]
    public void A_legacy_post_without_a_hash_opens_to_no_one_else()
    {
        var legacy = Post(hash: null);
        var proof = new AccessProof(Token);
        Assert.False(EntryService.RepliesOpen(legacy, Viewer.Anonymous, proof));
        Assert.False(EntryService.RepliesOpen(legacy, new Viewer(Reader, false), proof));
        Assert.False(proof.Rejected);
    }

    [Fact]
    public void A_locked_reply_permalink_shows_its_post_unless_the_viewer_wrote_it()
    {
        var post = new EntryRow { Id = 10, PublicId = "PostPostPost", AuthorId = Author, Visibility = "protected" };
        var mid = new EntryRow { Id = 11, PublicId = "MidMidMidMid", ParentId = 10, RootId = 10, AuthorId = Reader };
        var reply = new EntryRow { Id = 12, PublicId = "ReplyReplyRe", ParentId = 11, RootId = 10, AuthorId = ReplyAuthor };

        var (entry, ancestors) = EntryService.LockedView(reply, [post, mid], new Viewer(Reader, false));
        Assert.Same(post, entry);
        Assert.Empty(ancestors);

        (entry, ancestors) = EntryService.LockedView(reply, [post, mid], Viewer.Anonymous);
        Assert.Same(post, entry);
        Assert.Empty(ancestors);

        (entry, ancestors) = EntryService.LockedView(reply, [post, mid], new Viewer(ReplyAuthor, false));
        Assert.Same(reply, entry);
        Assert.Equal(2, ancestors.Count);

        (entry, ancestors) = EntryService.LockedView(post, [], Viewer.Anonymous);
        Assert.Same(post, entry);
        Assert.Empty(ancestors);
    }

    // ---- counts -------------------------------------------------------------------------------

    [Fact]
    public void Lists_count_a_protected_posts_replies_only_for_its_author_and_admins()
    {
        var prot = new EntryRow { AuthorId = Author, Visibility = "protected", ReplyCount = 4 };
        var open = new EntryRow { AuthorId = Author, Visibility = "public", ReplyCount = 4 };
        Assert.Null(EntryService.ReplyCountFor(prot, Viewer.Anonymous));
        Assert.Null(EntryService.ReplyCountFor(prot, new Viewer(Reader, false)));
        Assert.Equal(4, EntryService.ReplyCountFor(prot, new Viewer(Author, false)));
        Assert.Equal(4, EntryService.ReplyCountFor(prot, new Viewer(Admin, true)));
        Assert.Equal(4, EntryService.ReplyCountFor(open, Viewer.Anonymous));
    }

    // ---- validation ---------------------------------------------------------------------------

    [Fact]
    public void A_protected_post_carries_its_token_as_a_hash()
    {
        Assert.True(EntryRules.TryValidate(true, "protected", null, "제목", null, null, null, null,
            Protection(Convert.ToBase64String(Token)), out var d, out var e), string.Join(",", e.Keys));
        Assert.Equal(StoredHash, d.Protection!.AccessHash);

        Assert.True(EntryRules.TryValidate(true, "protected", null, "제목", null, null, null, null, Protection(null), out d, out _));
        Assert.Null(d.Protection!.AccessHash);

        Assert.False(EntryRules.TryValidate(true, "protected", null, "제목", null, null, null, null,
            Protection(Convert.ToBase64String(new byte[16])), out _, out e));
        Assert.Contains("protection", e.Keys);
    }

    [Fact]
    public void Replies_carry_no_token()
    {
        Assert.False(EntryRules.TryValidate(false, "public", null, null, null, null, null, null,
            Protection(Convert.ToBase64String(Token)), out _, out var e));
        Assert.Contains("protection", e.Keys);
        Assert.True(EntryRules.TryValidate(false, "public", null, null, null, null, null, null, Protection(null), out _, out _));
    }
}
