using Bytelog.Api.Entries;

namespace Bytelog.Api.Tests;

public class CategoryTreeTests
{
    //  1 A          (root)
    //    2 A1
    //      3 A1x
    //    4 A2
    //  5 B
    //  6 C
    //    7 C1
    private static readonly CategoryNode[] Tree =
    [
        new(1, null, 0, "A"), new(2, 1, 0, "A1"), new(3, 2, 0, "A1x"), new(4, 1, 1, "A2"),
        new(5, null, 1, "B"), new(6, null, 2, "C"), new(7, 6, 0, "C1"),
    ];

    private static List<CategoryNode> Apply(IReadOnlyCollection<CategoryNode> nodes, IReadOnlyList<CategoryNode> changed, long? removed = null)
    {
        var byId = changed.ToDictionary(n => n.Id);
        return [.. nodes.Where(n => n.Id != removed).Select(n => byId.GetValueOrDefault(n.Id, n))];
    }

    private static long[] Children(IEnumerable<CategoryNode> nodes, long? parent) =>
        [.. nodes.Where(n => n.ParentId == parent).OrderBy(n => n.Position).Select(n => n.Id)];

    private static void AssertDense(IReadOnlyCollection<CategoryNode> nodes)
    {
        foreach (var g in nodes.GroupBy(n => n.ParentId))
            Assert.Equal(Enumerable.Range(0, g.Count()), g.Select(n => n.Position).Order());
    }

    [Fact]
    public void Flatten_lists_parents_before_children_with_levels()
    {
        var flat = CategoryTree.Flatten(Tree);
        Assert.Equal([1L, 2, 3, 4, 5, 6, 7], flat.Select(f => f.Node.Id));
        Assert.Equal([1, 2, 3, 2, 1, 1, 2], flat.Select(f => f.Depth));
    }

    [Fact]
    public void Depth_and_height_count_levels()
    {
        Assert.Equal(1, CategoryTree.DepthOf(Tree, 1));
        Assert.Equal(3, CategoryTree.DepthOf(Tree, 3));
        Assert.Equal(3, CategoryTree.HeightOf(Tree, 1));
        Assert.Equal(2, CategoryTree.HeightOf(Tree, 2));
        Assert.Equal(1, CategoryTree.HeightOf(Tree, 5));
    }

    [Fact]
    public void Reordering_among_siblings_renumbers_densely()
    {
        var (status, changed) = CategoryTree.Move(Tree, 6, null, 0);
        Assert.Equal(CategoryTreeStatus.Ok, status);
        var after = Apply(Tree, changed);
        Assert.Equal([6L, 1, 5], Children(after, null));
        AssertDense(after);
        Assert.DoesNotContain(changed, n => n.Id == 7);
    }

    [Fact]
    public void Moving_down_within_the_same_parent_counts_the_index_without_the_moved_node()
    {
        var (_, changed) = CategoryTree.Move(Tree, 1, null, 1);
        Assert.Equal([5L, 1, 6], Children(Apply(Tree, changed), null));
    }

    [Fact]
    public void Moving_to_another_parent_closes_the_gap_and_opens_a_place()
    {
        var (status, changed) = CategoryTree.Move(Tree, 4, 6, 0);
        Assert.Equal(CategoryTreeStatus.Ok, status);
        var after = Apply(Tree, changed);
        Assert.Equal([2L], Children(after, 1));
        Assert.Equal([4L, 7], Children(after, 6));
        AssertDense(after);
    }

    [Theory]
    [InlineData(-5, new long[] { 5, 1, 6 })]
    [InlineData(99, new long[] { 1, 6, 5 })]
    public void The_index_is_clamped(int index, long[] expected)
    {
        var (_, changed) = CategoryTree.Move(Tree, 5, null, index);
        Assert.Equal(expected, Children(Apply(Tree, changed), null));
    }

    [Fact]
    public void A_category_cannot_go_under_itself_or_its_descendants()
    {
        Assert.Equal(CategoryTreeStatus.Cycle, CategoryTree.Move(Tree, 1, 1, 0).Status);
        Assert.Equal(CategoryTreeStatus.Cycle, CategoryTree.Move(Tree, 1, 2, 0).Status);
        Assert.Equal(CategoryTreeStatus.Cycle, CategoryTree.Move(Tree, 1, 3, 0).Status);
        Assert.Empty(CategoryTree.Move(Tree, 1, 3, 0).Changed);
    }

    [Fact]
    public void Depth_limit_counts_the_moved_subtree()
    {
        // A1 has a child: under C1 (level 2) it would reach level 4.
        Assert.Equal(CategoryTreeStatus.TooDeep, CategoryTree.Move(Tree, 2, 7, 0).Status);
        // Under C (level 1) it reaches exactly level 3.
        Assert.Equal(CategoryTreeStatus.Ok, CategoryTree.Move(Tree, 2, 6, 0).Status);
        // A (height 3) cannot go under anything.
        Assert.Equal(CategoryTreeStatus.TooDeep, CategoryTree.Move(Tree, 1, 5, 0).Status);
        // A leaf can go to level 3, not below a level-3 category.
        Assert.Equal(CategoryTreeStatus.Ok, CategoryTree.Move(Tree, 5, 7, 0).Status);
        Assert.Equal(CategoryTreeStatus.TooDeep, CategoryTree.Move(Tree, 5, 3, 0).Status);
    }

    [Fact]
    public void Unknown_ids_are_refused()
    {
        Assert.Equal(CategoryTreeStatus.NotFound, CategoryTree.Move(Tree, 99, null, 0).Status);
        Assert.Equal(CategoryTreeStatus.ParentNotFound, CategoryTree.Move(Tree, 5, 99, 0).Status);
    }

    [Fact]
    public void Moving_to_the_same_place_changes_nothing()
        => Assert.Empty(CategoryTree.Move(Tree, 4, 1, 1).Changed);

    [Fact]
    public void Removing_promotes_children_into_its_place()
    {
        var (status, changed) = CategoryTree.Remove(Tree, 1);
        Assert.Equal(CategoryTreeStatus.Ok, status);
        var after = Apply(Tree, changed, removed: 1);
        Assert.Equal([2L, 4, 5, 6], Children(after, null));
        Assert.Equal([3L], Children(after, 2));
        AssertDense(after);
    }

    [Fact]
    public void Removing_a_nested_category_promotes_to_its_parent()
    {
        var (_, changed) = CategoryTree.Remove(Tree, 2);
        var after = Apply(Tree, changed, removed: 2);
        Assert.Equal([3L, 4], Children(after, 1));
        AssertDense(after);
    }

    [Fact]
    public void Removing_a_leaf_closes_the_gap()
    {
        var (_, changed) = CategoryTree.Remove(Tree, 5);
        Assert.Equal([1L, 6], Children(Apply(Tree, changed, removed: 5), null));
        Assert.Equal(CategoryTreeStatus.NotFound, CategoryTree.Remove(Tree, 99).Status);
    }

    [Fact]
    public void New_categories_go_last_and_respect_the_depth_limit()
    {
        Assert.Equal(CategoryTreeStatus.Ok, CategoryTree.CanAdd(Tree, null, out var root));
        Assert.Equal(3, root);
        Assert.Equal(CategoryTreeStatus.Ok, CategoryTree.CanAdd(Tree, 1, out var child));
        Assert.Equal(2, child);
        Assert.Equal(CategoryTreeStatus.Ok, CategoryTree.CanAdd(Tree, 2, out _));
        Assert.Equal(CategoryTreeStatus.TooDeep, CategoryTree.CanAdd(Tree, 3, out _));
        Assert.Equal(CategoryTreeStatus.ParentNotFound, CategoryTree.CanAdd(Tree, 99, out _));
    }
}
