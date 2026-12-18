using System.Text.Json.Serialization;

namespace Bytelog.Api.Revisions;

/// <summary>One edit step: keep <see cref="Keep"/> lines, delete <see cref="Delete"/> lines, or insert <see cref="Insert"/>.</summary>
public sealed record DiffOp(
    [property: JsonPropertyName("k"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? Keep = null,
    [property: JsonPropertyName("d"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] int? Delete = null,
    [property: JsonPropertyName("i"), JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string[]? Insert = null);

/// <summary>
/// Line-based diff for plain text. <c>Apply(a, Diff(a, b)) == b</c> always holds. The common prefix
/// and suffix are trimmed, then the middle is aligned with an LCS table; when the middle is too large
/// for that, it is replaced wholesale (still exact, just a bigger delta).
/// </summary>
public static class LineDiff
{
    public const int MaxLcsCells = 1_000_000;

    public static string[] Lines(string text) => text.Split('\n');

    public static List<DiffOp> Diff(string a, string b)
    {
        var x = Lines(a);
        var y = Lines(b);
        var ops = new List<DiffOp>();

        var prefix = 0;
        while (prefix < x.Length && prefix < y.Length && x[prefix] == y[prefix]) prefix++;
        var suffix = 0;
        while (suffix < x.Length - prefix && suffix < y.Length - prefix && x[^(suffix + 1)] == y[^(suffix + 1)]) suffix++;

        Keep(ops, prefix);
        var xm = x[prefix..(x.Length - suffix)];
        var ym = y[prefix..(y.Length - suffix)];
        if ((long)xm.Length * ym.Length <= MaxLcsCells) Middle(ops, xm, ym);
        else { Delete(ops, xm.Length); Insert(ops, ym); }
        Keep(ops, suffix);
        return ops;
    }

    public static string Apply(string a, IReadOnlyList<DiffOp> ops)
    {
        var x = Lines(a);
        var result = new List<string>(x.Length);
        var pos = 0;
        foreach (var op in ops)
        {
            if (op.Keep is { } k)
            {
                if (k < 0 || pos + k > x.Length) throw new InvalidDataException("Diff does not fit the text (keep).");
                result.AddRange(x.AsSpan(pos, k).ToArray());
                pos += k;
            }
            else if (op.Delete is { } d)
            {
                if (d < 0 || pos + d > x.Length) throw new InvalidDataException("Diff does not fit the text (delete).");
                pos += d;
            }
            else if (op.Insert is { } ins) result.AddRange(ins);
            else throw new InvalidDataException("Empty diff op.");
        }
        if (pos != x.Length) throw new InvalidDataException("Diff does not cover the whole text.");
        return string.Join('\n', result);
    }

    private static void Middle(List<DiffOp> ops, string[] x, string[] y)
    {
        int n = x.Length, m = y.Length;
        // lcs[i, j] = LCS length of x[i..] and y[j..]
        var lcs = new int[n + 1, m + 1];
        for (var i = n - 1; i >= 0; i--)
            for (var j = m - 1; j >= 0; j--)
                lcs[i, j] = x[i] == y[j] ? lcs[i + 1, j + 1] + 1 : Math.Max(lcs[i + 1, j], lcs[i, j + 1]);

        int a = 0, b = 0;
        var inserted = new List<string>();
        while (a < n || b < m)
        {
            if (a < n && b < m && x[a] == y[b]) { Flush(); Keep(ops, 1); a++; b++; }
            else if (b < m && (a == n || lcs[a, b + 1] >= lcs[a + 1, b])) { inserted.Add(y[b]); b++; }
            else { Flush(); Delete(ops, 1); a++; }
        }
        Flush();

        void Flush()
        {
            if (inserted.Count == 0) return;
            Insert(ops, inserted.ToArray());
            inserted.Clear();
        }
    }

    // Append helpers merge runs of the same op.
    private static void Keep(List<DiffOp> ops, int n)
    {
        if (n == 0) return;
        if (ops.Count > 0 && ops[^1].Keep is { } k) ops[^1] = new DiffOp(Keep: k + n);
        else ops.Add(new DiffOp(Keep: n));
    }

    private static void Delete(List<DiffOp> ops, int n)
    {
        if (n == 0) return;
        if (ops.Count > 0 && ops[^1].Delete is { } d) ops[^1] = new DiffOp(Delete: d + n);
        else ops.Add(new DiffOp(Delete: n));
    }

    private static void Insert(List<DiffOp> ops, string[] lines)
    {
        if (lines.Length == 0) return;
        if (ops.Count > 0 && ops[^1].Insert is { } i) ops[^1] = new DiffOp(Insert: [.. i, .. lines]);
        else ops.Add(new DiffOp(Insert: lines));
    }
}
