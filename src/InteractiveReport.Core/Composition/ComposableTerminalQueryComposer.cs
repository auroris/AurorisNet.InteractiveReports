using InteractiveReport.Core.Model;
using InteractiveReport.Core.Execution;
using InteractiveReport.Core.Planning;
using InteractiveReport.Core.Schema;
using InteractiveReport.Core.Validation;
using SqlKata;

namespace InteractiveReport.Core.Composition;

/// <summary>
/// Builds the common terminal datasets over any completed composable relation. Public
/// names are kept out of SQL; the reader restores them by ordinal from <c>PagePublicNames</c>.
/// </summary>
internal static class ComposableTerminalQueryComposer
{
    /// <summary>
    /// Composes main rows, total count, optional footer aggregates, and optional break totals.
    /// </summary>
    /// <param name="definition">Supplies dialect and row/chart limits.</param>
    /// <param name="relation">The completed lowered relation to query without mutating.</param>
    /// <param name="terminal">The bound owner-local projection, sorts, decorations, breaks, and aggregates.</param>
    /// <param name="evaluationUtcNow">The fixed UTC timestamp used to evaluate time-sensitive expressions consistently throughout the request.</param>
    /// <param name="pageIndex">The one-based page index passed to SQLKata.</param>
    /// <param name="pageSize">The positive page size when paging is active.</param>
    /// <param name="pageAll">Whether the request selected the explicit unpaged mode.</param>
    /// <param name="terminalShape">The optional group, pivot, or chart shape that supplies default ordering.</param>
    /// <param name="cap">Optional unpaged terminal row cap.</param>
    /// <param name="range">Optional civil-date interval for the calendar.</param>
    /// <returns>Independent SQLKata queries plus public names for the main-row projection.</returns>
    public static MappedTerminalQueries Compose(
        ReportDefinition definition,
        ComposableSqlRelation relation,
        BoundLocalResult terminal,
        DateTime evaluationUtcNow,
        int pageIndex,
        int pageSize,
        bool pageAll,
        CompiledShape? terminalShape,
        int? cap,
        (DateOnly From, DateOnly To)? range)
    {
        var dialect = definition.GetEffectiveDialect();
        var text = definition.EffectiveSqliteText;
        // ComposableSqlRelation still owns a mutable physical-name allocator.
        // Every terminal role receives an independent snapshot so adding a footer or break
        // query cannot rename aliases in an unrelated statement.
        var rowRelation = Isolate(relation);
        var core = Addressable(rowRelation);
        if (terminal.Calendar is { } calendar)
        {
            var startColumn = rowRelation.PhysicalColumns[calendar.Start.Name];
            if (range is { } interval)
            {
                var start = SqlKataSyntax.Identifier(dialect, startColumn);
                var last = start;
                if (calendar.End is not null)
                {
                    var end = SqlKataSyntax.Identifier(dialect, rowRelation.PhysicalColumns[calendar.End.Name]);
                    last = $"CASE WHEN {end} IS NULL OR {end} < {start} THEN {start} ELSE {end} END";
                }
                // ODP.NET accepts a DateTime for a civil midnight. The other providers bind DateOnly directly.
                object DateParameter(DateOnly date) => dialect is ReportDialect.Oracle or ReportDialect.Oracle11g
                    ? date.ToDateTime(TimeOnly.MinValue) : date;
                core.WhereRaw($"{start} < ? AND {last} >= ?", DateParameter(interval.To), DateParameter(interval.From));
            }
            else
                core.WhereNotNull(startColumn);
        }
        var count = core.Clone().AsCount();
        var effectiveSorts = EffectiveSorts(terminal, terminalShape, relation.Schema).ToList();
        var aggregates = terminal.Aggregates.Length == 0
            ? null
            : AggregateQuery(Isolate(relation), terminal.Aggregates, dialect);
        var breakTotals = terminal.Breaks.Length == 0
            ? null
            : BreakQuery(
                Isolate(relation),
                terminal.Breaks,
                terminal.Aggregates,
                effectiveSorts,
                dialect,
                text,
                definition.MaxRows);

        var projection = terminal.ProjectionColumns.ToList();

        var page = core.Clone().Select(
            projection.Select(column => rowRelation.PhysicalColumns[column.Name]).ToArray());
        var publicNames = projection.Select(column => column.Name).ToList();
        foreach (var rule in terminal.Decorations)
        {
            ExpressionRuleSqlApplicator.ApplyDecoration(
                page,
                rule,
                dialect,
                evaluationUtcNow,
                rowRelation.PhysicalColumns,
                text);
            publicNames.Add(rule.Effect.ProjectionName);
        }

        foreach (var sort in effectiveSorts)
            ApplySort(page, sort, rowRelation.PhysicalColumns[sort.Column.Name], dialect, text);
        foreach (var key in KeyColumns(definition, relation.Schema, effectiveSorts))
            page.OrderBy(rowRelation.PhysicalColumns[key]);

        if (cap.HasValue)
        {
            page.Limit(cap.Value + 1);
        }
        else if (!pageAll)
        {
            page.ForPage(pageIndex, pageSize);
            if (terminal.Breaks.Length > 0 && pageSize < int.MaxValue)
                page.Limit(pageSize + 1);
        }
        else if (definition.MaxRows > 0)
        {
            page.Limit(definition.MaxRows);
        }

        return new MappedTerminalQueries(
            new TerminalQueries(page, count, aggregates, breakTotals),
            publicNames);
    }

    /// <summary>
    /// Composes a bounded distinct-value lookup over one column of the completed active relation.
    /// </summary>
    /// <param name="definition">Supplies the SQL dialect.</param>
    /// <param name="relation">The completed active relation, including request search and document filters.</param>
    /// <param name="column">The resolved logical column to project.</param>
    /// <param name="search">Optional user text matched case-insensitively against the value's text form.</param>
    /// <param name="maxItems">The public item cap; one extra sentinel is requested to detect truncation.</param>
    /// <returns>An isolated, parameterized distinct-value query and its single public column name.</returns>
    public static MappedQuery ComposeLov(
        ReportDefinition definition,
        ComposableSqlRelation relation,
        ColumnModel column,
        string? search,
        int maxItems)
    {
        var dialect = definition.GetEffectiveDialect();
        var text = definition.EffectiveSqliteText;
        var lovRelation = Isolate(relation);
        var physicalName = lovRelation.PhysicalColumns[column.Name];
        var identifier = SqlKataSyntax.Identifier(dialect, physicalName);
        var operand = SqlKataSyntax.TextOperand(dialect, column, identifier);
        var query = Addressable(lovRelation);
        if (operand == identifier)
        {
            query.Select(physicalName).Distinct();
            if (text?.Collation is { } collation && column.Kind == ColumnKind.Text)
                query.OrderByRaw(CollatedOrder(identifier, collation));
            else
                query.OrderBy(physicalName);
        }
        else
        {
            // A filter on a column without a provider type compares its text, so the picker offers that
            // text: a stored 5.0 is '5.0' here, and not the 5 a JSON number would show. Grouping keeps
            // the stored values' own order, in which 9 comes before 10.
            query.SelectRaw($"{operand} AS {SqlKataSyntax.Identifier(dialect, lovRelation.Names.Column())}")
                .GroupByRaw(operand)
                .OrderByRaw(text?.Collation is { } collation
                    ? CollatedOrder($"MIN({identifier})", collation)
                    : $"MIN({identifier})");
        }

        if (!string.IsNullOrEmpty(search))
        {
            var searchable = dialect switch
            {
                ReportDialect.SqlServer => $"CONVERT(NVARCHAR(4000), {identifier})",
                ReportDialect.Oracle or ReportDialect.Oracle11g => $"TO_CHAR({identifier})",
                _ => $"CAST({identifier} AS TEXT)",
            };
            var fold = text?.FoldFunction ?? "LOWER";
            query.WhereRaw(
                $"{fold}({searchable}) LIKE {fold}(?){SqlLikePattern.EscapeClause}",
                SqlLikePattern.Contains(search, dialect));
        }

        query.Limit(maxItems + 1);
        return new MappedQuery(query, [column.Name]);
    }

    /// <summary>
    /// Composes the request-local aggregate query for the terminal relation.
    /// </summary>
    /// <param name="relation">An isolated completed relation.</param>
    /// <param name="aggregates">Validated terminal aggregates in result ordinal order.</param>
    /// <param name="dialect">The database dialect whose SQL rules apply.</param>
    /// <returns>A one-row query projecting only generated aggregate aliases.</returns>
    private static Query AggregateQuery(
        ComposableSqlRelation relation,
        IReadOnlyList<ValidAggregate> aggregates,
        ReportDialect dialect)
    {
        var used = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { "__ir_terminal_count" };
        var metrics = aggregates
            .Select((aggregate, index) => new ValidMetric(
                Unique($"__ir_terminal_a{index}", used),
                aggregate.Column,
                aggregate.Fn))
            .ToList();
        var grouped = ComposableSqlPlanner.Group(
            relation,
            $"{relation.SchemaName}#terminal-aggregates",
            [],
            metrics,
            dialect,
            "__ir_terminal_count");
        return ComposableSqlPlanner.Project(
            grouped,
            metrics.Select(metric => grouped.Schema.Lookup[metric.Id]).ToList());
    }

    /// <summary>
    /// Composes the control-break query for the terminal relation.
    /// </summary>
    /// <param name="relation">An isolated completed relation.</param>
    /// <param name="breaks">The ordered break columns whose values define a group boundary.</param>
    /// <param name="aggregates">Validated terminal aggregates in result ordinal order.</param>
    /// <param name="effectiveSorts">Final sorts; the leading break-key sorts order subtotal rows.</param>
    /// <param name="dialect">The database dialect whose SQL rules apply.</param>
    /// <param name="maxRows">The definition's row ceiling, which also bounds the number of break groups materialized; zero is unbounded.</param>
    /// <returns>A grouped query projecting break keys, generated count, and generated aggregate aliases.</returns>
    private static Query BreakQuery(
        ComposableSqlRelation relation,
        IReadOnlyList<ColumnModel> breaks,
        IReadOnlyList<ValidAggregate> aggregates,
        IReadOnlyList<ValidSort> effectiveSorts,
        ReportDialect dialect,
        SqliteTextOptions? text,
        int maxRows)
    {
        var used = new HashSet<string>(
            breaks.Select(column => column.Name),
            StringComparer.OrdinalIgnoreCase);
        var countName = Unique("__ir_terminal_count", used);
        var metrics = aggregates
            .Select((aggregate, index) => new ValidMetric(
                Unique($"__ir_terminal_a{index}", used),
                aggregate.Column,
                aggregate.Fn))
            .ToList();
        var grouped = ComposableSqlPlanner.Group(
            relation,
            $"{relation.SchemaName}#terminal-breaks",
            breaks,
            metrics,
            dialect,
            countName);
        var projected = breaks
            .Select(column => grouped.Schema.Lookup[column.Name])
            .Concat([grouped.Schema.Lookup[countName]])
            .Concat(metrics.Select(metric => grouped.Schema.Lookup[metric.Id]))
            .ToList();
        var query = ComposableSqlPlanner.Project(grouped, projected);
        foreach (var sort in effectiveSorts.Take(breaks.Count))
            ApplySort(query, sort, grouped.PhysicalColumns[sort.Column.Name], dialect, text);
        // Every page request materializes the whole subtotal set, one row per group. A break on a
        // high-cardinality column cannot produce more groups than the relation has rows, so the
        // definition's row ceiling bounds this query exactly as it bounds an unpaged export.
        if (maxRows > 0) query.Limit(maxRows);
        return query;
    }

    /// <summary>
    /// Allocates an internal identifier by prepending underscores until it is unique.
    /// </summary>
    /// <param name="candidate">The preferred generated identifier.</param>
    /// <param name="used">The set of identifiers already allocated in the generated scope.</param>
    /// <returns>A unique name derived from the requested base value.</returns>
    private static string Unique(string candidate, HashSet<string> used)
    {
        while (!used.Add(candidate)) candidate = $"_{candidate}";
        return candidate;
    }

    /// <summary>
    /// Wraps a completed relation as an addressable derived table.
    /// </summary>
    /// <param name="relation">The relation whose query should be cloned and aliased.</param>
    /// <returns>A new outer query reading from the cloned relation.</returns>
    private static Query Addressable(ComposableSqlRelation relation)
        => new Query().From(relation.Query.Clone().As(relation.Names.Relation()));

    /// <summary>
    /// Clones and isolates a query before provider-neutral SQL composition mutates it.
    /// </summary>
    /// <param name="relation">The relation whose mutable SQLKata and allocator state must be isolated.</param>
    /// <returns>A copy with cloned query, copied physical map, and a fresh allocator seeded from all logical/physical names.</returns>
    private static ComposableSqlRelation Isolate(ComposableSqlRelation relation)
    {
        var reserved = relation.Schema.Columns
            .Select(column => column.Name)
            .Concat(relation.PhysicalColumns.Values);
        return relation with
        {
            Query = relation.Query.Clone(),
            PhysicalColumns = new Dictionary<string, string>(
                relation.PhysicalColumns,
                StringComparer.OrdinalIgnoreCase),
            Names = new SqlPhysicalNameAllocator(reserved),
        };
    }

    /// <summary>
    /// Combines request sorts with terminal-shape defaults in execution order.
    /// </summary>
    /// <param name="terminal">The bound explicit sorts and break columns.</param>
    /// <param name="shape">The optional terminal shape supplying stable defaults.</param>
    /// <param name="schema">The completed schema used to resolve chart role columns.</param>
    /// <returns>Break columns first, then explicit sorts, then non-conflicting shape defaults.</returns>
    private static IEnumerable<ValidSort> EffectiveSorts(
        BoundLocalResult terminal,
        CompiledShape? shape,
        ReportSchema schema)
    {
        if (terminal.Calendar is not null) return terminal.Sorts;
        var owned = ShapeSorts(shape, schema, terminal.Sorts.Length > 0).ToList();
        var declared = terminal.Sorts.Concat(owned.Where(candidate => !terminal.Sorts.Any(sort =>
            string.Equals(sort.Column.Name, candidate.Column.Name, StringComparison.OrdinalIgnoreCase)))).ToList();
        if (terminal.Breaks.Length == 0) return declared;
        var byName = declared.ToDictionary(
            sort => sort.Column.Name,
            StringComparer.OrdinalIgnoreCase);
        var breakNames = new HashSet<string>(
            terminal.Breaks.Select(column => column.Name),
            StringComparer.OrdinalIgnoreCase);
        return terminal.Breaks
            .Select(column => byName.TryGetValue(column.Name, out var sort)
                ? sort
                : new ValidSort(column, SortDir.Asc))
            .Concat(declared.Where(sort => !breakNames.Contains(sort.Column.Name)));
    }

    /// <summary>
    /// Returns the definition's key columns that the relation still has and that no sort covers already.
    /// SQL Server refuses a column that appears twice in one ORDER BY.
    /// </summary>
    private static IEnumerable<string> KeyColumns(
        ReportDefinition definition,
        ReportSchema schema,
        IReadOnlyList<ValidSort> sorts)
        => (definition.KeyColumns ?? [])
            .Where(key => schema.TryGetValue(key, out _)
                && !sorts.Any(sort => string.Equals(sort.Column.Name, key, StringComparison.OrdinalIgnoreCase)))
            .Distinct(StringComparer.OrdinalIgnoreCase);

    /// <summary>
    /// Derives stable default sorts from the terminal shape.
    /// </summary>
    /// <param name="shape">The optional terminal group, pivot, or chart shape.</param>
    /// <param name="schema">The shape output schema; chart label and value occupy its first two columns.</param>
    /// <param name="hasTerminalSort">Whether an explicit sort suppresses chart-owned default ordering.</param>
    /// <returns>Ascending dimensions for group/pivot, chart-owned ordering for an unsorted chart, or an empty sequence.</returns>
    private static IEnumerable<ValidSort> ShapeSorts(
        CompiledShape? shape,
        ReportSchema schema,
        bool hasTerminalSort)
    {
        if (shape is { Kind: ShapeKind.Group, Dimensions: { } groupDimensions })
            return groupDimensions.Select(column => new ValidSort(column, SortDir.Asc));
        if (shape is { Kind: ShapeKind.Pivot, Dimensions: { } pivotRows })
            return pivotRows.Select(column => new ValidSort(column, SortDir.Asc));
        if (shape is not { Kind: ShapeKind.Chart, Chart: { Label: not null } chart } || hasTerminalSort)
            return [];

        var label = schema.Lookup[chart.Label.Name];
        if (chart.SortBy == ChartSortBy.Value)
            return [new ValidSort(schema.Lookup[chart.Metrics.Single().Id], chart.SortDir), new ValidSort(label, SortDir.Asc)];
        return chart.Series is { } series
            ? [new ValidSort(label, chart.SortDir), new ValidSort(schema.Lookup[series.Name], SortDir.Asc)]
            : [new ValidSort(label, chart.SortDir)];
    }

    /// <summary>
    /// Orders by a collation first and then by the value itself. A collation may hold two different values
    /// equal, and without the second key a control break on such a column would not stay in one piece.
    /// </summary>
    private static string CollatedOrder(string operand, string collation, string direction = "", string nulls = "")
        => $"{operand} COLLATE {collation}{direction}{nulls}, {operand}{direction}";

    /// <summary>
    /// Applies validated sort terms to a terminal SQL query.
    /// </summary>
    /// <param name="query">The mutable terminal query to order.</param>
    /// <param name="sort">The validated direction and optional null placement.</param>
    /// <param name="physicalName">The allocated SQL projection name.</param>
    /// <param name="dialect">The database dialect whose SQL rules apply.</param>
    /// <remarks>Mutates <paramref name="query"/>. SQL Server emulates explicit null placement with a leading CASE rank.</remarks>
    private static void ApplySort(
        Query query,
        ValidSort sort,
        string physicalName,
        ReportDialect dialect,
        SqliteTextOptions? text)
    {
        if (text?.Collation is { } collation && sort.Column.Kind == ColumnKind.Text)
        {
            var ordered = CollatedOrder(
                SqlKataSyntax.Identifier(dialect, physicalName),
                collation,
                sort.Dir == SortDir.Asc ? " ASC" : " DESC",
                sort.Nulls switch
                {
                    null => "",
                    NullPlacement.First => " NULLS FIRST",
                    _ => " NULLS LAST",
                });
            query.OrderByRaw(ordered);
            return;
        }
        if (sort.Nulls is null)
        {
            if (sort.Dir == SortDir.Asc) query.OrderBy(physicalName);
            else query.OrderByDesc(physicalName);
            return;
        }

        var direction = sort.Dir == SortDir.Asc ? "ASC" : "DESC";
        var placement = sort.Nulls == NullPlacement.First ? "FIRST" : "LAST";
        if (dialect != ReportDialect.SqlServer)
        {
            query.OrderByRaw(
                $"{SqlKataSyntax.Identifier(dialect, physicalName)} {direction} NULLS {placement}");
            return;
        }

        var nullRank = sort.Nulls == NullPlacement.First ? 0 : 1;
        query.OrderByRaw(
            $"CASE WHEN {SqlKataSyntax.Identifier(dialect, physicalName)} IS NULL THEN {nullRank} ELSE {1 - nullRank} END");
        if (sort.Dir == SortDir.Asc) query.OrderBy(physicalName);
        else query.OrderByDesc(physicalName);
    }
}

/// <summary>Contains the logical SQL result sets needed for a terminal table.</summary>
internal sealed record TerminalQueries(
    Query MainRows,
    Query Count,
    Query? FooterAggregates = null,
    Query? BreakTotals = null);

/// <summary>Pairs terminal SQL result sets with public main-row names in projection order.</summary>
internal sealed record MappedTerminalQueries(
    TerminalQueries Queries,
    IReadOnlyList<string> PagePublicNames);

/// <summary>Pairs one SQLKata query with public output names in projection order.</summary>
internal sealed record MappedQuery(Query Query, IReadOnlyList<string> PublicNames);
