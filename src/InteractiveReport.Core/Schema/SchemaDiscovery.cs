using System.Data;
using System.Data.Common;
using InteractiveReport.Core.Composition;
using InteractiveReport.Core.Execution;
using InteractiveReport.Core.Model;
using Microsoft.Extensions.Logging;
using SqlKata;

namespace InteractiveReport.Core.Schema;

/// <summary>
/// Replaces external data-dictionary knowledge by running the wrapped base query with a
/// WHERE 1=0 probe and read the result schema off the reader. The developer's SELECT
/// plus this discovered set is the entire model. Labels here are the server's neutral
/// derivation (prettified names) — friendly names are client-side presentation,
/// delivered through the default report, never applied to the engine's schema.
/// </summary>
public static class SchemaDiscovery
{
    /// <summary>
    /// Probes a report's base query and returns its ordered result schema.
    /// </summary>
    /// <param name="connection">The open report connection on which to run the zero-row probe.</param>
    /// <param name="def">The resolved report definition containing the base SQL and dialect.</param>
    /// <param name="contextParams">Trusted values for context parameters referenced by the base SQL.</param>
    /// <param name="logger">The host-provided logger that receives diagnostic events; <see langword="null"/> disables logging.</param>
    /// <param name="ct">Signals that the operation should be canceled; defaults to <c>default</c>.</param>
    /// <param name="now">The request instant used for reader-parameter discovery defaults.</param>
    /// <returns>A task containing the validated schema in provider column order.</returns>
    /// <remarks>Executes the base query with a false predicate and schema-only reader behavior.</remarks>
    /// <exception cref="InvalidOperationException">Thrown when the probe returns an unnamed, empty, or duplicate schema.</exception>
    public static async Task<ReportSchema> Discover(
        DbConnection connection,
        ReportDefinition def,
        IReadOnlyDictionary<string, object?> contextParams,
        ILogger? logger,
        CancellationToken ct = default,
        DateTimeOffset? now = null)
    {
        ReportSqlTemplate.RequireResolved(def);
        (def, contextParams) = ReportParameters.Bind(def, new ReportState(), now ?? DateTimeOffset.UtcNow, contextParams, discovery: true);
        var probe = new Query()
            .FromRaw(SqlKataSyntax.PreserveRaw(
                $"({def.Sql}) {SqlKataSyntax.BaseRelationAlias}")) // Provider constraint: no AS: Oracle table aliases.
            .WhereRaw("1 = 0");

        var compiled = DialectSupport.GetCompiler(def.GetEffectiveDialect()).Compile(probe);

        await using var cmd = CommandBuilder.Build(connection, compiled, contextParams, def, logger);
        DbDataReader reader;
        try
        {
            reader = await cmd.ExecuteReaderAsync(CommandBehavior.SchemaOnly, ct);
        }
        catch (Exception ex) when (!ct.IsCancellationRequested)
        {
            var diagnosis = DbErrorClassifier.Classify(def.GetEffectiveDialect(), ex);
            logger?.LogError(
                ex,
                "Schema discovery probe failed for report '{Report}' on connection '{Connection}' (Dialect: {Dialect}, Category: {Category}, Code: {ProviderCode}): {Summary}. Hint: {Hint}",
                def.Name,
                def.Connection,
                def.GetEffectiveDialect(),
                diagnosis.Category,
                diagnosis.ProviderCode ?? "none",
                diagnosis.Summary,
                diagnosis.RemediationHint ?? "Check report base SQL syntax, table existence, and database user permissions.");
            throw;
        }

        await using (reader)
        {
            var columns = new List<ColumnModel>();
            var dialect = def.GetEffectiveDialect();
            foreach (var col in reader.GetColumnSchema())
            {
                var name = col.ColumnName;
                if (string.IsNullOrWhiteSpace(name))
                    throw new InvalidOperationException(
                        $"Report '{def.Name}': base query returns an unnamed column (position {col.ColumnOrdinal}). Alias every expression.");

                var (type, known) = ColumnType(col, dialect, DeclaredType(def, name));
                columns.Add(new ColumnModel
                {
                    Name = name,
                    Label = ColumnModel.Prettify(name),
                    ClrType = type,
                    HasKnownType = known,
                    IsNullable = col.AllowDBNull ?? true,
                });
            }

            return ReportSchema.Create(def.Name, columns);
        }
    }

    /// <summary>Returns the type the definition declares for a column, in lower case, or <see langword="null"/>.</summary>
    private static string? DeclaredType(ReportDefinition def, string name)
        => def.Columns?.FirstOrDefault(pair => string.Equals(pair.Key, name, StringComparison.OrdinalIgnoreCase))
            .Value?.Type?.Trim().ToLowerInvariant();

    /// <summary>
    /// Resolves a column's CLR type and whether the provider vouches for it. Only SQLite leaves that open.
    /// </summary>
    private static (Type Type, bool Known) ColumnType(DbColumn column, ReportDialect dialect, string? declared)
    {
        var type = column.DataType ?? typeof(object);
        if (dialect != ReportDialect.Sqlite) return (type, column.DataType is not null);

        // Provider constraint: Microsoft.Data.Sqlite reports every source expression as
        // BLOB / byte[] during a zero-row probe. Only an origin column carries a meaningful type.
        var known = column.DataType is not null && !string.IsNullOrWhiteSpace(column.BaseColumnName);
        // Microsoft.Data.Sqlite reads ISO dates as strings. Keep the declared temporal
        // kind for expression binding, date filters and calendar selection.
        if (type == typeof(string))
            type = column.DataTypeName?.ToUpperInvariant() switch
            {
                "DATE" => typeof(DateOnly),
                "DATETIME" or "TIMESTAMP" => typeof(DateTime),
                _ => type,
            };

        var kind = ColumnModel.GetKind(type);
        return declared switch
        {
            "number" when !known || kind != ColumnKind.Number => (typeof(decimal), true),
            "date" when !known || kind != ColumnKind.Date => (typeof(DateTime), true),
            // Text stays open: the expression emitter casts such a column wherever text is needed,
            // and a comparison with a number still compares the stored value.
            "text" when !known || kind != ColumnKind.Text => (typeof(string), false),
            null when !known => (typeof(string), false),
            _ => (type, known),
        };
    }
}
