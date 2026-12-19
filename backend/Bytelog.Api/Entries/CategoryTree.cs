namespace Bytelog.Api.Entries;

/// <summary>A category's place in the tree: its parent (null for a root) and its 0-based order among siblings.</summary>
public sealed record CategoryNode(long Id, long? ParentId, int Position, string Name = "");

public enum CategoryTreeStatus { Ok, NotFound, ParentNotFound, Cycle, TooDeep }

/// <summary>
/// The rules of the category tree, kept apart from the database so they can be tested on their own:
/// at most <see cref="MaxDepth"/> levels (a root is level 1), no category under itself or one of its
/// descendants, and dense sibling positions (0, 1, 2, …) after every change.
/// </summary>
public static class CategoryTree
{
    public const int MaxDepth = 3;

    /// <summary>Siblings in display order: position, then name, then id.</summary>
    private static List<CategoryNode> ChildrenOf(IEnumerable<CategoryNode> nodes, long? parentId) =>
        [.. nodes.Where(n => n.ParentId == parentId)
            .OrderBy(n => n.Position).ThenBy(n => n.Name, StringComparer.Ordinal).ThenBy(n => n.Id)];

    /// <summary>Every node in tree order (parents before their children), each with its level (root = 1).</summary>
    public static IReadOnlyList<(CategoryNode Node, int Depth)> Flatten(IReadOnlyCollection<CategoryNode> nodes)
    {
        var byParent = nodes.ToLookup(n => n.ParentId);
        var known = nodes.Select(n => n.Id).ToHashSet();
        var result = new List<(CategoryNode, int)>(nodes.Count);
        var seen = new HashSet<long>();
        void Walk(long? parentId, int depth)
        {
            foreach (var n in byParent[parentId].OrderBy(n => n.Position).ThenBy(n => n.Name, StringComparer.Ordinal).ThenBy(n => n.Id))
            {
                if (!seen.Add(n.Id)) continue;
                result.Add((n, depth));
                Walk(n.Id, depth + 1);
            }
        }
        Walk(null, 1);
        // A node whose parent is missing (should not happen) is still listed, as a root.
        foreach (var orphan in nodes.Where(n => n.ParentId is { } p && !known.Contains(p)))
        {
            if (!seen.Add(orphan.Id)) continue;
            result.Add((orphan, 1));
            Walk(orphan.Id, 2);
        }
        return result;
    }

    /// <summary>Level of a node (root = 1), or 0 when it is unknown.</summary>
    public static int DepthOf(IReadOnlyCollection<CategoryNode> nodes, long id)
    {
        var byId = nodes.ToDictionary(n => n.Id);
        var depth = 0;
        for (long? cur = id; cur is { } c && byId.TryGetValue(c, out var n) && depth <= nodes.Count; cur = n.ParentId) depth++;
        return depth;
    }

    /// <summary>Levels in the subtree rooted at <paramref name="id"/>: 1 for a leaf.</summary>
    public static int HeightOf(IReadOnlyCollection<CategoryNode> nodes, long id)
    {
        var byParent = nodes.ToLookup(n => n.ParentId);
        int Height(long n, int guard) => guard > nodes.Count ? 0 : 1 + byParent[n].Select(c => Height(c.Id, guard + 1)).DefaultIfEmpty(0).Max();
        return Height(id, 0);
    }

    /// <summary>The node itself and all of its descendants.</summary>
    public static HashSet<long> SubtreeOf(IReadOnlyCollection<CategoryNode> nodes, long id)
    {
        var byParent = nodes.ToLookup(n => n.ParentId);
        var set = new HashSet<long> { id };
        var stack = new Stack<long>([id]);
        while (stack.TryPop(out var cur))
            foreach (var c in byParent[cur])
                if (set.Add(c.Id)) stack.Push(c.Id);
        return set;
    }

    /// <summary>Where a new category under <paramref name="parentId"/> goes: the end of its siblings.</summary>
    public static CategoryTreeStatus CanAdd(IReadOnlyCollection<CategoryNode> nodes, long? parentId, out int position)
    {
        position = 0;
        if (parentId is { } p)
        {
            if (nodes.All(n => n.Id != p)) return CategoryTreeStatus.ParentNotFound;
            if (DepthOf(nodes, p) + 1 > MaxDepth) return CategoryTreeStatus.TooDeep;
        }
        position = nodes.Count(n => n.ParentId == parentId);
        return CategoryTreeStatus.Ok;
    }

    /// <summary>
    /// Moves <paramref name="id"/> (with its subtree) under <paramref name="parentId"/> at
    /// <paramref name="index"/> among its new siblings (clamped). Returns the nodes whose parent
    /// or position changed, with their new values; siblings are renumbered densely on both sides.
    /// </summary>
    public static (CategoryTreeStatus Status, IReadOnlyList<CategoryNode> Changed) Move(
        IReadOnlyCollection<CategoryNode> nodes, long id, long? parentId, int index)
    {
        var moving = nodes.FirstOrDefault(n => n.Id == id);
        if (moving is null) return (CategoryTreeStatus.NotFound, []);
        if (parentId is { } p)
        {
            if (nodes.All(n => n.Id != p)) return (CategoryTreeStatus.ParentNotFound, []);
            if (SubtreeOf(nodes, id).Contains(p)) return (CategoryTreeStatus.Cycle, []);
        }
        var newDepth = parentId is { } q ? DepthOf(nodes, q) + 1 : 1;
        if (newDepth + HeightOf(nodes, id) - 1 > MaxDepth) return (CategoryTreeStatus.TooDeep, []);

        var after = new Dictionary<long, CategoryNode>();
        var oldSiblings = ChildrenOf(nodes, moving.ParentId).Where(n => n.Id != id).ToList();
        var newSiblings = moving.ParentId == parentId ? oldSiblings : ChildrenOf(nodes, parentId);
        newSiblings.Insert(Math.Clamp(index, 0, newSiblings.Count), moving with { ParentId = parentId });
        Renumber(oldSiblings, after);
        Renumber(newSiblings, after);
        return (CategoryTreeStatus.Ok, Changes(nodes, after));
    }

    /// <summary>
    /// Takes <paramref name="id"/> out of the tree: its children move up to its parent, in their
    /// order, at the place it had. Returns the nodes (other than the removed one) that changed.
    /// </summary>
    public static (CategoryTreeStatus Status, IReadOnlyList<CategoryNode> Changed) Remove(IReadOnlyCollection<CategoryNode> nodes, long id)
    {
        var removed = nodes.FirstOrDefault(n => n.Id == id);
        if (removed is null) return (CategoryTreeStatus.NotFound, []);
        var siblings = ChildrenOf(nodes, removed.ParentId);
        var at = siblings.FindIndex(n => n.Id == id);
        siblings.RemoveAt(at);
        siblings.InsertRange(at, ChildrenOf(nodes, id).Select(c => c with { ParentId = removed.ParentId }));
        var after = new Dictionary<long, CategoryNode>();
        Renumber(siblings, after);
        return (CategoryTreeStatus.Ok, Changes(nodes.Where(n => n.Id != id).ToList(), after));
    }

    private static void Renumber(List<CategoryNode> siblings, Dictionary<long, CategoryNode> into)
    {
        for (var i = 0; i < siblings.Count; i++) into[siblings[i].Id] = siblings[i] with { Position = i };
    }

    private static List<CategoryNode> Changes(IEnumerable<CategoryNode> before, Dictionary<long, CategoryNode> after) =>
        [.. before.Select(n => after.TryGetValue(n.Id, out var a) && (a.ParentId != n.ParentId || a.Position != n.Position) ? a : null)
            .OfType<CategoryNode>()];
}
