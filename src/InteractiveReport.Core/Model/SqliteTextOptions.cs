using System.Text.RegularExpressions;

namespace InteractiveReport.Core.Model;

/// <summary>
/// Names a SQL function and a collation that the host registers on its SQLite connections, so that text is
/// matched and ordered by the rules of a language. SQLite itself folds the letters A to Z only and orders
/// text by code point, which puts every accented capital after Z. Both names are off by default.
/// </summary>
public sealed partial record SqliteTextOptions
{
    private readonly string? _foldFunction;
    private readonly string? _collation;

    /// <summary>
    /// Gets the one-argument SQL function applied to both the column and the searched text wherever a match
    /// ignores case, in place of <c>LOWER</c>. It returns null for null, and leaves <c>%</c>, <c>_</c> and
    /// <c>\</c> as they are. Null keeps <c>LOWER</c>.
    /// </summary>
    /// <exception cref="ArgumentException">Thrown when the value is not a plain SQL identifier.</exception>
    public string? FoldFunction
    {
        get => _foldFunction;
        init => _foldFunction = Identifier(value, nameof(FoldFunction));
    }

    /// <summary>
    /// Gets the collation added to <c>ORDER BY</c> for text columns. Groups and distinct values are still told
    /// apart exactly. Null keeps the column's own order.
    /// </summary>
    /// <exception cref="ArgumentException">Thrown when the value is not a plain SQL identifier.</exception>
    public string? Collation
    {
        get => _collation;
        init => _collation = Identifier(value, nameof(Collation));
    }

    // Both names are written into SQL text, where a parameter cannot stand.
    private static string? Identifier(string? value, string name)
        => value is null || PlainIdentifier().IsMatch(value)
            ? value
            : throw new ArgumentException(
                $"{name} must be a letter or underscore followed by at most 62 letters, digits or underscores.", name);

    [GeneratedRegex(@"\A[A-Za-z_][A-Za-z0-9_]{0,62}\z")]
    private static partial Regex PlainIdentifier();
}
