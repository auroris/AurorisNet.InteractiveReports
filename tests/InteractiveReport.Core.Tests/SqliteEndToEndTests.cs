using System.Data.Common;
using InteractiveReport.Client.FileDownload;
using InteractiveReport.Core.Execution;
using InteractiveReport.Core.Model;
using InteractiveReport.Core.Schema;
using InteractiveReport.Core.Validation;
using Microsoft.Data.Sqlite;
using static InteractiveReport.Core.Tests.TestFixtures;

namespace InteractiveReport.Core.Tests;

/// <summary>
/// Full engine pass — discover, validate, compose, execute — against a real (in-memory,
/// shared-cache) SQLite database with hand-written rows, so assertions are exact.
/// </summary>
public sealed class SqliteEndToEndTests : IClassFixture<SqliteE2EFixture>
{
    private readonly SqliteE2EFixture _db;
    private readonly ReportExecutor _executor;

    public SqliteEndToEndTests(SqliteE2EFixture db)
    {
        _db = db;
        _executor = new ReportExecutor(db, new SchemaCache());
    }

    private static readonly IReadOnlyDictionary<string, object?> NoParams = new Dictionary<string, object?>();

    private ReportDefinition Definition => new()
    {
        Name = "orders-e2e",
        Connection = "E2E",
        Dialect = ReportDialect.Sqlite,
        Sql = "SELECT ORDER_ID, CUSTOMER, STATUS, AMOUNT, NOTES FROM ORDERS",
    };

    [Fact]
    public async Task Calendar_filters_the_full_relation_orders_events_and_truncates_with_true_total()
    {
        var def = Definition;
        def.Sql = "SELECT ORDER_ID, CUSTOMER, STATUS, AMOUNT, NOTES, ORDER_DATE FROM ORDERS";
        def.MaxCalendarEvents = 1;
        def.EditLink = new() { UrlTemplate = "/edit/{ORDER_ID}" };
        var calendar = new TableComposable { Kind = "calendar", Start = "ir1", End = "ir2", Title = "CUSTOMER" };
        var state = new ReportState
        {
            ActiveTable = "events",
            Search = "pending",
            Page = new() { Index = 9, Size = 1 },
            Range = new() { From = "2026-02-16", To = "2026-02-19" },
            Tables = new() { ["events"] = new() { From = "definition", Composables = [
                calendar,
                new TableComposable { Kind = "filter", Filters = [new() { Expr = "AMOUNT < 10000" }] },
                new TableComposable { Kind = "compute", Computed = [
                    new() { Id = "ir1", Expr = "TO_DATE(ORDER_DATE)" },
                    new() { Id = "ir2", Expr = "CASE WHEN ORDER_ID = 7 THEN TO_DATE('2026-02-16') ELSE TO_DATE('2020-01-01') END" },
                ] },
            ] } },
        };
        var result = await _executor.Query(def, state, NoParams, TestContext.Current.CancellationToken);
        Assert.Equal(2, result.TotalRows);
        Assert.Equal(["ir1", "ir2", "CUSTOMER"], result.Columns.Select(c => c.Name));
        var first = Assert.Single(result.Rows);
        Assert.Equal(["ir1", "ir2", "CUSTOMER", "ORDER_ID"], first.Keys);
        Assert.Equal("Umbrella", first["CUSTOMER"]);
        Assert.Equal(1, result.Page.Index);
        Assert.Equal(state.Range.From, result.Document!.Range!.From);

        calendar.End = null;
        result = await _executor.Query(def, state, NoParams, TestContext.Current.CancellationToken);
        Assert.Equal(1, result.TotalRows);
        Assert.Equal("acme llc", Assert.Single(result.Rows)["CUSTOMER"]);

        state.Range = null;
        result = await _executor.Query(def, state, NoParams, TestContext.Current.CancellationToken);
        Assert.Equal(2, result.TotalRows);
        Assert.Equal("Umbrella", Assert.Single(result.Rows)["CUSTOMER"]);
    }

    [Fact]
    public async Task Hydrated_document_supplies_default_paging_and_can_be_submitted_for_the_next_page()
    {
        var definition = Definition;
        definition.DefaultPageSize = 2;
        var state = Doc(source: new StageLayer { Sorts = [new SortRule { Col = "ORDER_ID" }] });
        state.Page = null;

        var first = await _executor.Query(definition, state, NoParams, TestContext.Current.CancellationToken);
        Assert.Null(state.Page);
        Assert.Equal((1, 2), (first.Document!.Page!.Index, first.Document.Page.Size));
        Assert.Equal([1L, 2L], first.Rows.Select(row => Convert.ToInt64(row["ORDER_ID"])));

        first.Document.Page.Index = 2;
        var next = await _executor.Query(definition, first.Document, NoParams, TestContext.Current.CancellationToken);
        Assert.Equal((2, 2), (next.Page.Index, next.Page.Size));
        Assert.Equal([3L, 4L], next.Rows.Select(row => Convert.ToInt64(row["ORDER_ID"])));
    }

    [Fact]
    public async Task Hydrating_a_chart_keeps_document_paging_independent_of_its_unpaged_result()
    {
        var definition = Definition;
        definition.DefaultPageSize = 2;
        var state = Doc(tail: [ChartStage(chart =>
        {
            chart.Type = "bar";
            chart.Label = "CUSTOMER";
            chart.Values = [new() { Id = "ir91", Col = "AMOUNT" }];
        })]);
        state.Page = null;

        var result = await _executor.Query(definition, state, NoParams, TestContext.Current.CancellationToken);
        Assert.True(result.Rows.Count > definition.DefaultPageSize);
        Assert.Equal(result.Rows.Count, result.Page.Size);
        Assert.Equal((1, 2), (result.Document!.Page!.Index, result.Document.Page.Size));
        Assert.Null(state.Page);
    }

    [Fact]
    public async Task Schema_is_discovered_from_the_probe()
    {
        var schema = await _executor.GetSchema(Definition, NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(["ORDER_ID", "CUSTOMER", "STATUS", "AMOUNT", "NOTES"], schema.Select(c => c.Name));
        Assert.Equal(ColumnKind.Number, schema.Single(c => c.Name == "AMOUNT").Kind);
        Assert.Equal(ColumnKind.Text, schema.Single(c => c.Name == "CUSTOMER").Kind);
    }

    [Fact]
    public async Task Friendly_names_never_touch_discovery_or_query_results()
    {
        // columnLabels is configuration the schema endpoint hands to the client;
        // the engine's schema and query metadata stay on server-derived labels,
        // and a state's labels map is opaque display state on this path.
        var def = Definition;
        def.ColumnLabels = new() { ["ORDER_ID"] = "Order #" };

        var schema = await _executor.GetSchema(def, NoParams, TestContext.Current.CancellationToken);
        Assert.Equal("Order Id", schema.Lookup["ORDER_ID"].Label);

        var result = await _executor.Query(def, Doc(source: new StageLayer
        {
            Labels = new() { ["CUSTOMER"] = "Client", ["GHOST"] = "Opaque" },
        }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal("Customer", result.AvailableColumns.Single(c => c.Name == "CUSTOMER").Label);
        Assert.Equal(
            "Customer",
            result.Document!.Tables![result.Document.ActiveTable!].Schema!
                .Single(column => column.Name == "CUSTOMER").Label);
        Assert.Empty(result.Ignored);
    }

    [Fact]
    public async Task Grid_rows_include_hidden_renderer_sources_but_metadata_and_exports_do_not()
    {
        var state = Doc(source: new StageLayer
        {
            Columns = ["CUSTOMER"],
            Formats = new()
            {
                ["CUSTOMER"] = new ColumnFormat
                {
                    DisplayAs = "link",
                    UrlColumn = "NOTES",
                    TextColumn = "CUSTOMER",
                },
            },
        });

        var result = await _executor.Query(Definition, state, NoParams, TestContext.Current.CancellationToken);
        Assert.Equal(["CUSTOMER"], result.Columns.Select(c => c.Name));
        Assert.All(result.Rows, row => Assert.Equal(["CUSTOMER", "NOTES"], row.Keys));

        var export = await _executor.Download(Definition, state, NoParams, ct: TestContext.Current.CancellationToken);
        Assert.Equal(["CUSTOMER"], export.Columns.Select(c => c.Name));
        Assert.All(export.Rows, row => Assert.Equal(["CUSTOMER"], row.Keys));
    }

    [Fact]
    public async Task Hidden_computed_column_can_use_hidden_base_data_and_feed_a_link_renderer()
    {
        var state = Doc(
            source: new StageLayer
            {
                Computed =
                [
                    new ComputedColumn
                    {
                        Id = "ir1",
                        Label = "Order URL",
                        Expr = "'/orders/' || ORDER_ID",
                    },
                ],
                Columns = ["CUSTOMER"],
                Sorts = [new SortRule { Col = "ORDER_ID" }],
                Formats = new()
                {
                    ["CUSTOMER"] = new ColumnFormat
                    {
                        DisplayAs = "link",
                        UrlColumn = "ir1",
                        TextColumn = "CUSTOMER",
                    },
                },
            },
            page: new PageRequest { Index = 1, Size = 1 });

        var result = await _executor.Query(Definition, state, NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(["CUSTOMER"], result.Columns.Select(c => c.Name));
        Assert.True(result.AvailableColumns.Single(c => c.Name == "ir1").Computed);
        var row = Assert.Single(result.Rows);
        Assert.Equal(["CUSTOMER", "ir1"], row.Keys);
        Assert.Equal("/orders/1", row["ir1"]);
        Assert.DoesNotContain("ORDER_ID", row.Keys);

        var export = await _executor.Download(Definition, state, NoParams, ct: TestContext.Current.CancellationToken);
        Assert.Equal(["CUSTOMER"], export.Columns.Select(c => c.Name));
        Assert.Equal("Acme Corp", export.Rows[0]["CUSTOMER"]);
        Assert.All(export.Rows, exported => Assert.DoesNotContain("ir1", exported.Keys));
    }

    /// An action-labeled column: CASE labels some rows and leaves the rest NULL
    /// (the blank-label-means-no-button convention).
    private ReportDefinition ActionDefinition => new()
    {
        Name = "orders-actions-e2e",
        Connection = "E2E",
        Dialect = ReportDialect.Sqlite,
        Sql = "SELECT ORDER_ID, CUSTOMER, STATUS, "
            + "CASE WHEN STATUS = 'PENDING' THEN 'Approve' END AS ACTION_APPROVE FROM ORDERS",
    };

    [Fact]
    public async Task Action_rows_carry_the_hidden_key_and_export_the_raw_label()
    {
        var state = Doc(source: new StageLayer
        {
            Columns = ["CUSTOMER", "ACTION_APPROVE"],
            Sorts = [new SortRule { Col = "ORDER_ID" }],
            Formats = new()
            {
                ["ACTION_APPROVE"] = new ColumnFormat
                {
                    DisplayAs = "action",
                    Command = "approve",
                    KeyColumn = "ORDER_ID",
                },
            },
        });

        var result = await _executor.Query(ActionDefinition, state, NoParams, TestContext.Current.CancellationToken);
        Assert.Equal(["CUSTOMER", "ACTION_APPROVE"], result.Columns.Select(c => c.Name));
        Assert.All(result.Rows, row => Assert.Equal(["CUSTOMER", "ACTION_APPROVE", "ORDER_ID"], row.Keys));
        Assert.Contains(result.Rows, row => Equals(row["ACTION_APPROVE"], "Approve"));

        var export = await _executor.Download(ActionDefinition, state, NoParams, ct: TestContext.Current.CancellationToken);
        Assert.Equal(["CUSTOMER", "ACTION_APPROVE"], export.Columns.Select(c => c.Name));
        Assert.All(export.Rows, row => Assert.DoesNotContain("ORDER_ID", row.Keys));
        // Labels export as their raw value — never an HTML fragment; NULL stays empty.
        Assert.Contains(export.Rows, row => Equals(row["ACTION_APPROVE"], "Approve"));
        Assert.Contains(export.Rows, row => row["ACTION_APPROVE"] is null);
    }

    [Fact]
    public async Task Sqlite_discovery_types_expression_columns_as_open_text()
    {
        // Microsoft.Data.Sqlite has no decltype for expression columns on the
        // zero-row probe, so CASE/literal columns are read as text whose type stays
        // open: a comparison with a number still uses the stored value.
        var schema = await _executor.GetSchema(ActionDefinition, NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(ColumnKind.Text, schema.Lookup["ACTION_APPROVE"].Kind);
        Assert.False(schema.Lookup["ACTION_APPROVE"].HasKnownType);
        Assert.Equal(ColumnKind.Text, schema.Lookup["CUSTOMER"].Kind);
    }

    [Fact]
    public async Task French_files_translate_the_headings_that_the_server_makes_up_and_no_others()
    {
        var token = TestContext.Current.CancellationToken;
        var french = System.Globalization.CultureInfo.GetCultureInfo("fr-CA");
        async Task<string[]> Headings(ReportState state)
            => CsvReportPresentation.Render(await _executor.Query(Definition, state, NoParams, token), french)
                .Columns.Select(column => column.Label).ToArray();
        MetricRule[] metrics = [new() { Id = "ir1", Col = "AMOUNT", Fn = AggregateFn.Sum }, new() { Id = "ir2", Col = "CUSTOMER", Fn = AggregateFn.CountDistinct }];
        var labels = new StageLayer { Labels = new() { ["AMOUNT"] = "Montant" } };

        Assert.Equal(["Status", "Nombre", "Somme de Amount", "Nombre distinct de Customer"],
            await Headings(Doc(tail: [Group(["STATUS"], metrics)])));
        // A column renamed above the group keeps its name inside the heading, and a table below passes the heading on.
        Assert.Equal(["Status", "Nombre", "Somme de Montant", "Nombre distinct de Customer"],
            await Headings(Doc(source: labels, tail: [Group(["STATUS"], metrics), new ReportTable { Composables = [] }])));
        // A heading that a person wrote is theirs, whatever it looks like.
        Assert.Equal(["Status", "Count", "sum(x)", "Nombre distinct de Customer"],
            await Headings(Doc(tail: [Group(["STATUS"], metrics, new StageLayer { Labels = new() { ["__count"] = "Count", ["ir1"] = "sum(x)" } })])));

        var pivot = Pivot(["CUSTOMER"], ["STATUS"], metrics);
        pivot.Composables![0].Totals = true;
        var state = Doc(tail: [pivot]);
        var table = CsvReportPresentation.Render(await _executor.Query(Definition, state, NoParams, token), french);
        Assert.Contains("SHIPPED · Somme de Amount", table.Columns.Select(column => column.Label));
        Assert.Contains("Somme\u00A0:", table.Rows.Select(row => row["CUSTOMER"]));
        // CSV values are for programs and keep their invariant form.
        Assert.DoesNotContain(table.Rows.SelectMany(row => row.Values).OfType<CsvFormattedValue>(), value => value.Text.Contains(','));
        var english = CsvReportPresentation.Render(await _executor.Query(Definition, state, NoParams, token));
        Assert.Contains("SHIPPED · sum(Amount)", english.Columns.Select(column => column.Label));
        Assert.Contains("Sum:", english.Rows.Select(row => row["CUSTOMER"]));
    }

    [Fact]
    public async Task Grid_download_renderers_emit_file_appropriate_text_and_urls()
    {
        var state = Doc(source: new StageLayer
        {
            Computed =
            [
                new ComputedColumn { Id = "ir1", Expr = "'/orders/' || ORDER_ID || '?a=1&b=2'" },
                new ComputedColumn { Id = "ir2", Expr = "'/images/' || ORDER_ID || '.png?a=1&b=2'" },
                new ComputedColumn { Id = "ir3", Expr = "'<Order & Customer>'" },
                new ComputedColumn { Id = "ir4", Expr = "'javascript:alert(1)'" },
            ],
            Columns = ["CUSTOMER", "NOTES", "STATUS"],
            Filters = [Filter("ORDER_ID = 1")],
            Formats = new()
            {
                ["CUSTOMER"] = new ColumnFormat
                {
                    DisplayAs = "link",
                    UrlColumn = "ir1",
                    TextColumn = "ir3",
                },
                ["NOTES"] = new ColumnFormat
                {
                    DisplayAs = "image",
                    UrlColumn = "ir2",
                },
                ["STATUS"] = new ColumnFormat
                {
                    DisplayAs = "link",
                    UrlColumn = "ir4",
                    TextColumn = "ir3",
                },
            },
        });

        var export = await _executor.Download(Definition, state, NoParams, ct: TestContext.Current.CancellationToken);
        var row = Assert.Single(export.Rows);

        Assert.Equal("<Order & Customer>", row["CUSTOMER"]);
        Assert.Equal("/images/1.png?a=1&b=2", row["NOTES"]);
        Assert.Equal("<Order & Customer>", row["STATUS"]);
        Assert.Equal(["CUSTOMER", "NOTES", "STATUS"], row.Keys);
    }

    [Fact]
    public async Task Grid_export_link_text_uses_the_source_columns_mask()
    {
        var export = await _executor.Download(Definition, Doc(source: new StageLayer
        {
            Computed = [new ComputedColumn { Id = "ir1", Expr = "'/orders/' || ORDER_ID" }],
            Columns = ["CUSTOMER"],
            Filters = [Filter("ORDER_ID = 1")],
            Formats = new()
            {
                ["CUSTOMER"] = new ColumnFormat
                {
                    DisplayAs = "link",
                    UrlColumn = "ir1",
                    TextColumn = "AMOUNT",
                },
                ["AMOUNT"] = new ColumnFormat { Mask = "$#,##0.00" },
            },
        }), NoParams, ct: TestContext.Current.CancellationToken);

        Assert.Equal("$9,000.00", Convert.ToString(Assert.Single(export.Rows)["CUSTOMER"]));
    }

    [Fact]
    public async Task Export_applies_the_documents_labels_because_it_renders_what_the_user_sees()
    {
        var def = Definition;
        def.ColumnLabels = new() { ["ORDER_ID"] = "Order #" };

        // Document metadata overlays the definition mapping. A mapping is cleared
        // only by an explicit empty labels composable.
        var grid = await _executor.Download(def, Doc(source: new StageLayer
        {
            Columns = ["ORDER_ID", "AMOUNT"],
            Labels = new() { ["AMOUNT"] = "Order Total" },
        }), NoParams, ct: TestContext.Current.CancellationToken);

        Assert.Equal(["ORDER_ID", "AMOUNT"], grid.Columns.Select(c => c.Name));
        Assert.Equal(["Order #", "Order Total"], grid.Columns.Select(c => c.Label));

        // A document with no labels of its own falls back to the configured mapping,
        // and synthetic aggregate columns rebuild their labels from the display name.
        var grouped = await _executor.Download(def, Doc(tail:
        [
            Group(by: ["STATUS"], values: [Metric("ir1", "ORDER_ID", AggregateFn.Max)]),
        ]), NoParams, ct: TestContext.Current.CancellationToken);

        Assert.Equal(["Status", "Count", "max(Order #)"], grouped.Columns.Select(c => c.Label));

        var inherited = await _executor.Download(def, Doc(
            source: new StageLayer { Labels = new() { ["AMOUNT"] = "Revenue" } },
            tail:
            [
                Group(by: ["STATUS"], values: [Metric("ir1", "AMOUNT", AggregateFn.Sum)]),
            ]), NoParams, ct: TestContext.Current.CancellationToken);

        Assert.Equal(["Status", "Count", "sum(Revenue)"], inherited.Columns.Select(c => c.Label));
    }

    [Fact]
    public async Task Filter_sort_page_end_to_end()
    {
        var result = await _executor.Query(Definition, Doc(
            source: new StageLayer
            {
                Filters = [Filter("STATUS = 'SHIPPED'")],
                Sorts = [new SortRule { Col = "AMOUNT", Dir = SortDir.Desc }],
            },
            page: new PageRequest { Index = 1, Size = 3 }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(5, result.TotalRows);                       // 5 SHIPPED rows seeded
        Assert.Equal(3, result.Rows.Count);                      // but only a page of 3
        var amounts = result.Rows.Select(r => Convert.ToDecimal(r["AMOUNT"])).ToArray();
        Assert.Equal([9000m, 7500m, 5000m], amounts);            // descending, from the top
    }

    [Fact]
    public async Task Second_page_continues_the_ordering()
    {
        var state = Doc(
            source: new StageLayer
            {
                Filters = [Filter("STATUS = 'SHIPPED'")],
                Sorts = [new SortRule { Col = "AMOUNT", Dir = SortDir.Desc }],
            },
            page: new PageRequest { Index = 2, Size = 3 });

        var result = await _executor.Query(Definition, state, NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(5, result.TotalRows);
        Assert.Equal(2, result.Rows.Count);
        Assert.Equal([3000m, 1500m], result.Rows.Select(r => Convert.ToDecimal(r["AMOUNT"])));
    }

    [Fact]
    public async Task Explicit_null_placement_controls_query_and_export_order()
    {
        var nullsLast = Doc(source: new StageLayer
        {
            Sorts =
            [
                new SortRule { Col = "NOTES", Nulls = NullPlacement.Last },
                new SortRule { Col = "ORDER_ID" },
            ],
        });

        var query = await _executor.Query(Definition, nullsLast, NoParams, TestContext.Current.CancellationToken);
        Assert.All(query.Rows.Take(7), row => Assert.NotNull(row["NOTES"]));
        Assert.All(query.Rows.TakeLast(3), row => Assert.Null(row["NOTES"]));

        var export = await _executor.Download(Definition, nullsLast, NoParams, ct: TestContext.Current.CancellationToken);
        Assert.All(export.Rows.Take(7), row => Assert.NotNull(row["NOTES"]));
        Assert.All(export.Rows.TakeLast(3), row => Assert.Null(row["NOTES"]));

        var nullsFirst = await _executor.Query(Definition, Doc(source: new StageLayer
        {
            Sorts =
            [
                new SortRule { Col = "NOTES", Dir = SortDir.Desc, Nulls = NullPlacement.First },
                new SortRule { Col = "ORDER_ID" },
            ],
        }), NoParams, TestContext.Current.CancellationToken);
        Assert.All(nullsFirst.Rows.Take(3), row => Assert.Null(row["NOTES"]));
        Assert.All(nullsFirst.Rows.Skip(3), row => Assert.NotNull(row["NOTES"]));
    }

    [Fact]
    public async Task Positive_max_rows_caps_all_queries_and_exports()
    {
        var def = Definition;
        def.MaxRows = 3;
        def.MaxPageSize = 3;
        def.DefaultPageSize = 3;
        var state = Doc(
            source: new StageLayer { Sorts = [new SortRule { Col = "ORDER_ID" }] },
            page: new PageRequest { Index = 8, Size = 0 });

        var query = await _executor.Query(def, state, NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(10, query.TotalRows);
        Assert.Equal(3, query.Rows.Count);
        Assert.Equal(1, query.Page.Index);
        Assert.Equal(0, query.Page.Size);

        var export = await _executor.Download(def, state, NoParams, ct: TestContext.Current.CancellationToken);
        Assert.True(export.Truncated);
        Assert.Equal(3, export.Rows.Count);
    }

    [Fact]
    public async Task Positive_max_rows_caps_all_group_queries()
    {
        var def = Definition;
        def.MaxRows = 2;
        def.MaxPageSize = 2;
        def.DefaultPageSize = 2;
        var state = Doc(
            tail: [Group(by: ["STATUS"])],
            page: new PageRequest { Index = 1, Size = 0 });

        var query = await _executor.Query(def, state, NoParams, TestContext.Current.CancellationToken);

        Assert.True(query.TotalRows > 2);
        Assert.Equal(2, query.Rows.Count);
        Assert.Equal(0, query.Page.Size);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-1)]
    public async Task Nonpositive_max_rows_leaves_all_queries_and_exports_unlimited(int maxRows)
    {
        var def = Definition;
        def.MaxRows = maxRows;
        var state = Doc(
            source: new StageLayer { Sorts = [new SortRule { Col = "ORDER_ID" }] },
            page: new PageRequest { Index = 1, Size = 0 });

        var query = await _executor.Query(def, state, NoParams, TestContext.Current.CancellationToken);
        var export = await _executor.Download(def, state, NoParams, ct: TestContext.Current.CancellationToken);

        Assert.Equal(10, query.Rows.Count);
        Assert.Equal(10, export.Rows.Count);
        Assert.False(export.Truncated);
    }

    [Fact]
    public async Task Export_limits_are_independent_of_unpaged_queries_on_the_same_definition()
    {
        var definition = Definition;
        definition.MaxRows = 2;
        definition.MaxExportRows = 0;
        var state = Doc(page: new PageRequest { Index = 1, Size = 0 });
        var ct = TestContext.Current.CancellationToken;

        Assert.Equal(10, (await _executor.Query(definition, state, NoParams, ReportDelivery.Download, ct)).Rows.Count);
        Assert.Equal(2, (await _executor.Query(definition, state, NoParams, ct)).Rows.Count);
        Assert.Equal(2, (await _executor.Query(definition, state, NoParams, ReportDelivery.Print, ct)).Rows.Count);
        definition.MaxExportRows = 3;
        Assert.Equal(3, (await _executor.Query(definition, state, NoParams, ReportDelivery.Download, ct)).Rows.Count);
    }

    [Fact]
    public async Task Search_is_case_insensitive_across_text_columns()
    {
        var result = await _executor.Query(Definition, Doc(search: "ACME"), NoParams, TestContext.Current.CancellationToken);

        // 'Acme Corp' ×2 and 'acme llc' ×1
        Assert.Equal(3, result.TotalRows);
    }

    [Fact]
    public async Task Text_filters_match_exactly_or_by_asterisk_wildcard_without_case()
    {
        var exact = await _executor.Query(Definition, Doc(source: new StageLayer
        {
            Filters = [Filter("LOWER(CUSTOMER) = LOWER('ACME CORP')")],
        }), NoParams, TestContext.Current.CancellationToken);
        var wildcard = await _executor.Query(Definition, Doc(source: new StageLayer
        {
            Filters = [Filter("WILDCARD_MATCH(CUSTOMER, 'a*corp')")],
        }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(2, exact.TotalRows);
        Assert.Equal(2, wildcard.TotalRows);
    }

    [Fact]
    public async Task Lov_uses_the_submitted_active_relation_and_searches_before_returning_values()
    {
        var document = Doc(source: new StageLayer
        {
            Filters = [Filter("STATUS = 'PENDING'")],
        });

        var result = await _executor.Lov(Definition, new ReportLovRequest
        {
            Document = document,
            Table = "source",
            Column = "CUSTOMER",
            Search = "AC",
        }, NoParams, TestContext.Current.CancellationToken);

        Assert.Equal("source", result.Table);
        Assert.Equal("CUSTOMER", result.Column);
        Assert.Equal("text", result.Type);
        Assert.Equal(["acme llc"], result.Items);
        Assert.False(result.Truncated);
    }

    [Fact]
    public async Task Key_columns_order_rows_with_equal_sort_values_across_pages()
    {
        // The derived key runs against the stored order, so only the setting can produce this sequence.
        var definition = Definition;
        definition.Sql = "SELECT ORDER_ID, STATUS, -ORDER_ID AS REVERSED FROM ORDERS";
        definition.KeyColumns = ["REVERSED"];
        var seen = new List<(string Status, long Id)>();
        for (var index = 1; index <= 4; index++)
        {
            var page = await _executor.Query(
                definition,
                Doc(source: new StageLayer { Sorts = [new SortRule { Col = "STATUS" }], Columns = ["ORDER_ID", "STATUS"] },
                    page: new PageRequest { Index = index, Size = 3 }),
                NoParams,
                TestContext.Current.CancellationToken);
            seen.AddRange(page.Rows.Select(row => ((string)row["STATUS"]!, (long)row["ORDER_ID"]!)));
        }
        Assert.Equal(10, seen.Count);
        Assert.Equal(seen.OrderBy(row => row.Status, StringComparer.Ordinal).ThenByDescending(row => row.Id), seen);

        // A group no longer has the key, and its dimensions already tell its rows apart.
        var grouped = await _executor.Query(
            definition, Doc(tail: [Group(["STATUS"])]), NoParams, TestContext.Current.CancellationToken);
        Assert.Equal(grouped.Rows.Select(row => (string)row["STATUS"]!).Order(StringComparer.Ordinal), grouped.Rows.Select(row => (string)row["STATUS"]!));
    }

    [Fact]
    public async Task Lov_returns_only_the_first_50_distinct_items()
    {
        var definition = new ReportDefinition
        {
            Name = "lov-limit",
            Connection = "E2E",
            Dialect = ReportDialect.Sqlite,
            Sql = "WITH RECURSIVE values_source(value) AS "
                + "(SELECT 1 UNION ALL SELECT value + 1 FROM values_source WHERE value < 60) "
                + "SELECT value AS VALUE FROM values_source",
        };

        var result = await _executor.Lov(definition, new ReportLovRequest
        {
            Document = new ReportState(),
            Table = "definition",
            Column = "VALUE",
        }, NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(ReportExecutor.MaxLovItems, result.Items.Count);
        // A calculated column has no type on SQLite: its values are offered as text, in their own order.
        Assert.Equal("1", result.Items[0]);
        Assert.Equal("50", result.Items[^1]);
        Assert.True(result.Truncated);
    }

    [Theory]
    [InlineData(null, "CUSTOMER", 0, "table")]
    [InlineData("  ", "CUSTOMER", 0, "table")]
    [InlineData("other", "CUSTOMER", 0, "table")]
    [InlineData("source", null, 0, "column")]
    [InlineData("source", " ", 0, "column")]
    [InlineData("source", "NOPE", 0, "column")]
    [InlineData("source", "CUSTOMER", 201, "search")]
    public async Task Lov_rejects_a_request_that_does_not_name_one_active_table_column(
        string? table,
        string? column,
        int searchLength,
        string path)
    {
        var error = await Assert.ThrowsAsync<ReportValidationException>(() => _executor.Lov(Definition, new ReportLovRequest
        {
            Document = Doc(),
            Table = table,
            Column = column,
            Search = searchLength == 0 ? null : new string('a', searchLength),
        }, NoParams, TestContext.Current.CancellationToken));

        Assert.Equal(path, Assert.Single(error.Errors).Path);
    }

    [Fact]
    public async Task Lov_reads_only_the_active_table_of_the_submitted_document()
    {
        var ct = TestContext.Current.CancellationToken;
        var document = Doc(tail: [Group(by: ["STATUS"])]);
        Task<ReportLovResult> Lov(string table, string column, string? search = null)
            => _executor.Lov(Definition, new ReportLovRequest
            {
                Document = document,
                Table = table,
                Column = column,
                Search = search,
            }, NoParams, ct);

        // The parent table is in the document, but only the active table was authorized and compiled.
        var parent = await Assert.ThrowsAsync<ReportValidationException>(() => Lov("source", "CUSTOMER"));
        Assert.Equal("table", Assert.Single(parent.Errors).Path);
        // A column of the parent that grouping dropped is not a column of the active table.
        var dropped = await Assert.ThrowsAsync<ReportValidationException>(() => Lov("group1", "CUSTOMER"));
        Assert.Equal("column", Assert.Single(dropped.Errors).Path);

        var statuses = await Lov(" GROUP1 ", " status ");
        Assert.Equal("group1", statuses.Table);
        Assert.Equal("STATUS", statuses.Column);
        Assert.Equal(["CANCELLED", "NEW", "PENDING", "SHIPPED"], statuses.Items);
        // The longest search the request accepts runs; it simply matches nothing.
        Assert.Empty((await Lov("group1", "STATUS", new string('z', 200))).Items);
    }

    [Fact]
    public async Task A_flat_chain_at_the_nesting_limit_executes()
    {
        // A chain never nests in the source text, but the emitted SQL nests once per operator.
        // 63 operators are what the 64-level limit allows, and the database runs them.
        var expression = "AMOUNT" + string.Concat(Enumerable.Repeat("+1", 63));

        var result = await _executor.Query(Definition, Doc(
            source: new StageLayer
            {
                Computed = [new ComputedColumn { Id = "ir1", Expr = expression }],
                Sorts = [new SortRule { Col = "ORDER_ID" }],
            },
            page: new PageRequest { Index = 1, Size = 1 }), NoParams, TestContext.Current.CancellationToken);

        // ORDER_ID 1 is the 9000 order.
        Assert.Equal(9063m, Convert.ToDecimal(Assert.Single(result.Rows)["ir1"]));
    }

    [Theory]
    [InlineData(64)]
    [InlineData(990)]
    public async Task A_flat_chain_past_the_nesting_limit_is_a_validation_error_before_any_sql(int operators)
    {
        // 990 chained additions fit in 2,000 characters; unchecked, they reached the database
        // as 990 nested parentheses.
        var expression = "AMOUNT" + string.Concat(Enumerable.Repeat("+1", operators));
        Assert.True(expression.Length <= 2000);

        var error = await Assert.ThrowsAsync<ReportValidationException>(() => _executor.Query(Definition, Doc(
            source: new StageLayer
            {
                Computed = [new ComputedColumn { Id = "ir1", Expr = expression }],
                Sorts = [new SortRule { Col = "ORDER_ID" }],
            },
            page: new PageRequest { Index = 1, Size = 1 }), NoParams, TestContext.Current.CancellationToken));

        Assert.Contains(error.Errors, item => item.Message.Contains("expression nesting exceeds 64 levels"));
    }

    [Fact]
    public async Task Search_shapes_every_complete_set_but_export_ignores_request_paging()
    {
        var state = Doc(
            source: new StageLayer
            {
                Sorts = [new SortRule { Col = "ORDER_ID" }],
                Breaks = ["CUSTOMER"],
                Aggregates = [new AggregateRule { Col = "AMOUNT", Fn = AggregateFn.Sum }],
                Highlights =
                [
                    new HighlightRule
                    {
                        Id = "positive",
                        Expr = "AMOUNT > 0",
                        Style = new HighlightStyle { Bg = "yellow" },
                    },
                ],
            },
            search: "ACME",
            page: new PageRequest { Index = 2, Size = 1 });

        var result = await _executor.Query(Definition, state, NoParams, TestContext.Current.CancellationToken);
        var export = await _executor.Download(Definition, state, NoParams, ct: TestContext.Current.CancellationToken);

        Assert.Equal(3, result.TotalRows);
        Assert.Single(result.Rows);
        Assert.Equal(14000m, Convert.ToDecimal(result.Aggregates["AMOUNT"]["sum"]));
        Assert.Equal(2, result.BreakTotals.Count);
        Assert.Single(result.Highlights);
        Assert.Equal(0, result.Highlights[0].Row);
        Assert.Equal(3, export.Rows.Count);
        Assert.All(export.Rows, row =>
            Assert.Contains("acme", Convert.ToString(row["CUSTOMER"])!, StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public async Task Blank_matches_null_and_empty_string_on_sqlite()
    {
        var result = await _executor.Query(Definition, Doc(source: new StageLayer
        {
            Filters = [Filter("NOTES IS NULL OR NOTES = ''")],
        }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(4, result.TotalRows);                       // 3 NULL + 1 ''
    }

    [Fact]
    public async Task Disabled_condition_with_removed_column_remains_loadable()
    {
        var result = await _executor.Query(Definition, Doc(source: new StageLayer
        {
            Filters = [new FilterRule { Enabled = false, Expr = "REMOVED_COLUMN = 'x'" }],
        }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(10, result.TotalRows);
        Assert.Empty(result.Ignored);
    }

    [Fact]
    public async Task Between_and_in_compose_together()
    {
        var result = await _executor.Query(Definition, Doc(source: new StageLayer
        {
            Filters =
            [
                Filter("AMOUNT BETWEEN 1000 AND 8000"),
                Filter("IN_LIST(STATUS, 'SHIPPED', 'PENDING')"),
            ],
        }), NoParams, TestContext.Current.CancellationToken);

        // SHIPPED: 7500, 5000, 3000, 1500 in range; PENDING: 2000 in range
        Assert.Equal(5, result.TotalRows);
    }

    [Fact]
    public async Task Aggregates_cover_the_whole_filtered_set_not_the_page()
    {
        var result = await _executor.Query(Definition, Doc(
            source: new StageLayer
            {
                Filters = [Filter("STATUS = 'SHIPPED'")],
                Aggregates =
                [
                    new AggregateRule { Col = "AMOUNT", Fn = AggregateFn.Sum },
                    new AggregateRule { Col = "AMOUNT", Fn = AggregateFn.Avg },
                    new AggregateRule { Col = "AMOUNT", Fn = AggregateFn.Median },
                    new AggregateRule { Col = "AMOUNT", Fn = AggregateFn.Min },
                    new AggregateRule { Col = "AMOUNT", Fn = AggregateFn.Max },
                ],
            },
            page: new PageRequest { Index = 1, Size = 2 }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(2, result.Rows.Count);                      // page of 2...
        var amount = result.Aggregates["AMOUNT"];
        Assert.Equal(26000m, Convert.ToDecimal(amount["sum"]));  // ...totals over all 5
        Assert.Equal(5200m, Convert.ToDecimal(amount["avg"]));
        Assert.Equal(5000m, Convert.ToDecimal(amount["median"]));
        Assert.Equal(1500m, Convert.ToDecimal(amount["min"]));
        Assert.Equal(9000m, Convert.ToDecimal(amount["max"]));
    }

    [Fact]
    public async Task Median_ignores_nulls_and_averages_the_middle_pair()
    {
        var result = await _executor.Query(Definition, Doc(source: new StageLayer
        {
            Computed =
            [
                new ComputedColumn
                {
                    Id = "ir1",
                    Expr = "CASE WHEN ORDER_ID = 1 THEN NULL ELSE AMOUNT END",
                },
            ],
            Filters = [Filter("ORDER_ID <= 5")],
            Aggregates = [new AggregateRule { Col = "ir1", Fn = AggregateFn.Median }],
        }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(4000m, Convert.ToDecimal(result.Aggregates["ir1"]["median"]));
    }

    [Fact]
    public async Task CountDistinct_counts_values_not_rows()
    {
        var result = await _executor.Query(Definition, Doc(source: new StageLayer
        {
            Aggregates = [new AggregateRule { Col = "CUSTOMER", Fn = AggregateFn.CountDistinct }],
        }), NoParams, TestContext.Current.CancellationToken);

        // 10 rows, but 'Acme Corp' appears twice → 9 distinct
        Assert.Equal(9L, Convert.ToInt64(result.Aggregates["CUSTOMER"]["countDistinct"]));
    }

    [Fact]
    public async Task Break_totals_group_and_order_like_the_page()
    {
        var result = await _executor.Query(Definition, Doc(source: new StageLayer
        {
            Breaks = ["STATUS"],
            Aggregates =
            [
                new AggregateRule { Col = "AMOUNT", Fn = AggregateFn.Sum },
                new AggregateRule { Col = "AMOUNT", Fn = AggregateFn.Median },
            ],
        }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(
            ["CANCELLED", "NEW", "PENDING", "SHIPPED"],
            result.BreakTotals.Select(b => (string)b.Key["STATUS"]!));
        Assert.Equal(4, result.BreakTotals.Count);
        Assert.Equal([1L, 1L, 3L, 5L], result.BreakTotals.Select(b => b.Rows));
        Assert.Equal(
            [6000m, 400m, 14800m, 26000m],
            result.BreakTotals.Select(b => Convert.ToDecimal(b.Aggregates["AMOUNT"]["sum"])));
        Assert.Equal(
            [6000m, 400m, 2000m, 5000m],
            result.BreakTotals.Select(b => Convert.ToDecimal(b.Aggregates["AMOUNT"]["median"])));

        // Page rows arrive grouped: STATUS sorts first even with no user sort.
        Assert.Equal("CANCELLED", result.Rows[0]["STATUS"]);
    }

    [Fact]
    public async Task Break_paging_reports_continuation_without_leaking_the_boundary_row()
    {
        var continuing = await _executor.Query(Definition, Doc(
            source: new StageLayer { Breaks = ["STATUS"] },
            page: new PageRequest { Index = 2, Size = 2 }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(2, continuing.Rows.Count);
        Assert.All(continuing.Rows, row => Assert.Equal("PENDING", row["STATUS"]));
        Assert.True(continuing.BreakContinues);

        var final = await _executor.Query(Definition, Doc(
            source: new StageLayer { Breaks = ["STATUS"] },
            page: new PageRequest { Index = 5, Size = 2 }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(2, final.Rows.Count);
        Assert.All(final.Rows, row => Assert.Equal("SHIPPED", row["STATUS"]));
        Assert.False(final.BreakContinues);
    }

    [Fact]
    public async Task User_sort_direction_on_break_column_reverses_groups()
    {
        var result = await _executor.Query(Definition, Doc(source: new StageLayer
        {
            Breaks = ["STATUS"],
            Sorts = [new SortRule { Col = "STATUS", Dir = SortDir.Desc }],
        }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal("SHIPPED", result.BreakTotals[0].Key["STATUS"]);
        Assert.Equal("SHIPPED", result.Rows[0]["STATUS"]);
    }

    [Fact]
    public async Task Aggregates_over_empty_filtered_set_are_null()
    {
        var result = await _executor.Query(Definition, Doc(source: new StageLayer
        {
            Filters = [Filter("STATUS = 'NO_SUCH_STATUS'")],
            Aggregates = [new AggregateRule { Col = "AMOUNT", Fn = AggregateFn.Sum }],
        }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(0, result.TotalRows);
        Assert.Null(result.Aggregates["AMOUNT"]["sum"]);
    }

    [Fact]
    public async Task Computed_column_filters_sorts_and_returns_values()
    {
        var result = await _executor.Query(Definition, Doc(source: new StageLayer
        {
            Computed = [new ComputedColumn { Id = "ir1", Label = "Double", Expr = "ROUND(AMOUNT * 2, 0)" }],
            Columns = ["CUSTOMER", "ir1"],
            Filters = [Filter("ir1 >= 10000")],
            Sorts = [new SortRule { Col = "ir1", Dir = SortDir.Desc }],
        }), NoParams, TestContext.Current.CancellationToken);

        // Doubled amounts ≥ 10000: 24000 (Stark), 18000 (Acme 9000), 15000 (Globex), 12000 (Tyrell), 10000 (Initech)
        Assert.Equal(5, result.TotalRows);
        Assert.Equal(["CUSTOMER", "ir1"], result.Columns.Select(c => c.Name));
        Assert.True(result.Columns.Single(c => c.Name == "ir1").Computed);
        var availableComputed = result.AvailableColumns.Single(c => c.Name == "ir1");
        Assert.True(availableComputed.Computed);
        Assert.Equal("number", availableComputed.Type);
        Assert.Equal(24000m, Convert.ToDecimal(result.Rows[0]["ir1"]));
        Assert.Equal("Stark Ind", result.Rows[0]["CUSTOMER"]);
    }

    [Fact]
    public async Task Relational_composables_follow_computed_dependencies_on_an_opaque_table_id()
    {
        var document = new ReportState
        {
            ActiveTable = "anything-the-author-chose",
            Tables = new()
            {
                ["anything-the-author-chose"] = new ReportTable
                {
                    From = "definition",
                    Composables =
                    [
                        new TableComposable
                        {
                            Kind = "compute",
                            // Forward references are scheduled by dependency, not by
                            // the composable's position in the document.
                            Computed = [new ComputedColumn { Id = "ir2", Expr = "ir1 + 1" }],
                        },
                        new TableComposable { Kind = "filter", Filters = [Filter("ir2 < 20000")] },
                        new TableComposable
                        {
                            Kind = "compute",
                            Computed = [new ComputedColumn { Id = "ir1", Expr = "AMOUNT * 2" }],
                        },
                        new TableComposable { Kind = "filter", Filters = [Filter("ir1 >= 10000")] },
                        new TableComposable
                        {
                            Kind = "sort",
                            Sorts = [new SortRule { Col = "ir2", Dir = SortDir.Desc }],
                        },
                        new TableComposable { Kind = "select", Columns = ["AMOUNT", "ir2"] },
                    ],
                },
            },
        };

        var result = await _executor.Query(Definition, document, NoParams, TestContext.Current.CancellationToken);

        Assert.Equal([9000m, 7500m, 6000m, 5000m],
            result.Rows.Select(row => Convert.ToDecimal(row["AMOUNT"])));
        Assert.Equal([18001m, 15001m, 12001m, 10001m],
            result.Rows.Select(row => Convert.ToDecimal(row["ir2"])));
    }

    [Fact]
    public async Task Aggregate_over_computed_column()
    {
        var result = await _executor.Query(Definition, Doc(source: new StageLayer
        {
            Computed = [new ComputedColumn { Id = "ir1", Expr = "AMOUNT * 2" }],
            Aggregates = [new AggregateRule { Col = "ir1", Fn = AggregateFn.Sum }],
        }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(94400m, Convert.ToDecimal(result.Aggregates["ir1"]["sum"]));   // 2 × 47200
    }

    [Fact]
    public async Task Text_computed_column_concatenates()
    {
        var result = await _executor.Query(Definition, Doc(source: new StageLayer
        {
            Computed = [new ComputedColumn { Id = "ir1", Expr = "UPPER(CUSTOMER) || '!'" }],
            Filters = [Filter("CUSTOMER = 'Globex'")],
        }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal("GLOBEX!", Assert.Single(result.Rows)["ir1"]);
    }

    [Fact]
    public async Task Case_computed_column_filters_and_sorts_like_any_other()
    {
        var result = await _executor.Query(Definition, Doc(source: new StageLayer
        {
            Computed = [new ComputedColumn
            {
                Id = "ir1",
                Label = "Size",
                Expr = "CASE WHEN AMOUNT >= 6000 THEN 'BIG' WHEN AMOUNT >= 2000 THEN 'MID' ELSE 'SMALL' END",
            }],
            Columns = ["CUSTOMER", "AMOUNT", "ir1"],
            Filters = [Filter("ir1 = 'BIG'")],
            Sorts = [new SortRule { Col = "AMOUNT", Dir = SortDir.Desc }],
        }), NoParams, TestContext.Current.CancellationToken);

        // BIG = amounts ≥ 6000: Stark 12000, Acme 9000, Globex 7500, Tyrell 6000.
        Assert.Equal(4, result.TotalRows);
        Assert.Equal(["Stark Ind", "Acme Corp", "Globex", "Tyrell Corp"],
            result.Rows.Select(r => (string)r["CUSTOMER"]!));
        Assert.All(result.Rows, r => Assert.Equal("BIG", r["ir1"]));
    }

    [Fact]
    public async Task Case_with_null_test_condition_aggregates()
    {
        var result = await _executor.Query(Definition, Doc(source: new StageLayer
        {
            Computed = [new ComputedColumn
            {
                Id = "ir1",
                Expr = "CASE WHEN NOTES IS NULL OR NOTES = '' THEN 0 ELSE 1 END",
            }],
            Aggregates = [new AggregateRule { Col = "ir1", Fn = AggregateFn.Sum }],
        }), NoParams, TestContext.Current.CancellationToken);

        // Rows with a real note: rush, fragile, call first, insured, standard, refunded.
        Assert.Equal(6m, Convert.ToDecimal(result.Aggregates["ir1"]["sum"]));
    }

    // ORDER_DATE is stored (and discovered) as ISO text — the SQLite date story.
    // TO_DATE gives it the logical Date type; everything downstream is the portable
    // date vocabulary running on canonical datetime() text.
    private ReportDefinition DateDefinition
    {
        get
        {
            var def = Definition;
            def.Sql = "SELECT ORDER_ID, CUSTOMER, AMOUNT, ORDER_DATE FROM ORDERS";
            return def;
        }
    }

    [Fact]
    public async Task Date_window_between_counts_2026_orders()
    {
        var result = await _executor.Query(DateDefinition, Doc(source: new StageLayer
        {
            Computed = [new ComputedColumn
            {
                Id = "ir1",
                Expr = "CASE WHEN TO_DATE(ORDER_DATE) BETWEEN TO_DATE('2026-01-01') AND TO_DATE('2026-12-31') THEN 1 ELSE 0 END",
            }],
            Aggregates = [new AggregateRule { Col = "ir1", Fn = AggregateFn.Sum }],
        }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(5m, Convert.ToDecimal(result.Aggregates["ir1"]["sum"]));
    }

    [Fact]
    public async Task Between_is_inclusive_and_does_not_reorder_date_bounds()
    {
        var result = await _executor.Query(DateDefinition, Doc(source: new StageLayer
        {
            Computed =
            [
                new ComputedColumn
                {
                    Id = "ir1",
                    Expr = "CASE WHEN TO_DATE(ORDER_DATE) BETWEEN TO_DATE('2026-02-08') AND TO_DATE('2026-02-08') THEN 1 ELSE 0 END",
                },
                new ComputedColumn
                {
                    Id = "ir2",
                    Expr = "CASE WHEN TO_DATE(ORDER_DATE) BETWEEN TO_DATE('2026-12-31') AND TO_DATE('2026-01-01') THEN 1 ELSE 0 END",
                },
            ],
            Aggregates =
            [
                new AggregateRule { Col = "ir1", Fn = AggregateFn.Sum },
                new AggregateRule { Col = "ir2", Fn = AggregateFn.Sum },
            ],
        }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(1m, Convert.ToDecimal(result.Aggregates["ir1"]["sum"]));
        Assert.Equal(0m, Convert.ToDecimal(result.Aggregates["ir2"]["sum"]));
    }

    [Fact]
    public async Task Date_trunc_equality_finds_the_february_orders()
    {
        var result = await _executor.Query(DateDefinition, Doc(source: new StageLayer
        {
            Computed = [new ComputedColumn
            {
                Id = "ir1",
                Expr = "CASE WHEN DATE_TRUNC('MONTH', TO_DATE(ORDER_DATE)) = TO_DATE('2026-02-01') THEN 1 ELSE 0 END",
            }],
            Aggregates = [new AggregateRule { Col = "ir1", Fn = AggregateFn.Sum }],
        }), NoParams, TestContext.Current.CancellationToken);

        // Feb 2026: acme llc (02-16), Umbrella (02-08), Tyrell Corp (02-19).
        Assert.Equal(3m, Convert.ToDecimal(result.Aggregates["ir1"]["sum"]));
    }

    [Fact]
    public async Task To_string_formats_via_the_portable_tokens()
    {
        var result = await _executor.Query(DateDefinition, Doc(source: new StageLayer
        {
            Computed = [new ComputedColumn { Id = "ir1", Expr = "TO_STRING(TO_DATE(ORDER_DATE), 'MM/DD/YYYY')" }],
            Filters = [Filter("CUSTOMER = 'Globex'")],
        }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal("07/21/2025", Assert.Single(result.Rows)["ir1"]);
    }

    [Fact]
    public async Task Date_arithmetic_shifts_whole_days_across_month_ends()
    {
        var result = await _executor.Query(DateDefinition, Doc(source: new StageLayer
        {
            Computed = [new ComputedColumn { Id = "ir1", Expr = "TO_STRING(TO_DATE(ORDER_DATE) + 10)" }],
            Filters = [Filter("CUSTOMER = 'Tyrell Corp'")],
        }), NoParams, TestContext.Current.CancellationToken);

        // 2026-02-19 + 10 crosses the February month end.
        Assert.Equal("2026-03-01", Assert.Single(result.Rows)["ir1"]);
    }

    [Fact]
    public async Task Timezone_setting_is_ignored_where_no_session_timezone_exists()
    {
        // SQLite has no session timezone: a configured TimeZone is a deliberate
        // no-op, never an error (ARCHITECTURE §8).
        var def = Definition;
        def.TimeZone = "Pacific/Auckland";

        var result = await _executor.Query(def, new ReportState(), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(10, result.TotalRows);
    }

    [Fact]
    public void Sqlite_now_matches_the_second_precision_of_datetime()
    {
        var instant = new DateTime(2026, 1, 1, 12, 0, 0, 987, DateTimeKind.Utc);
        var context = new InteractiveReport.Core.Expressions.EmitContext(ReportDialect.Sqlite, instant);
        Assert.Equal(instant.AddMilliseconds(-987), context.EvaluationUtcNow);
    }

    [Fact]
    public async Task Now_sits_inside_a_sane_window_on_every_row()
    {
        var result = await _executor.Query(DateDefinition, Doc(source: new StageLayer
        {
            Computed = [new ComputedColumn
            {
                Id = "ir1",
                Expr = "CASE WHEN NOW() BETWEEN TO_DATE('2020-01-01') AND NOW() + 1 THEN 1 ELSE 0 END",
            }],
            Aggregates = [new AggregateRule { Col = "ir1", Fn = AggregateFn.Sum }],
        }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(10m, Convert.ToDecimal(result.Aggregates["ir1"]["sum"]));
    }

    [Fact]
    public async Task Simple_case_maps_the_operand()
    {
        var result = await _executor.Query(Definition, Doc(source: new StageLayer
        {
            Computed = [new ComputedColumn
            {
                Id = "ir1",
                Expr = "CASE STATUS WHEN 'SHIPPED' THEN 'done' WHEN 'CANCELLED' THEN 'void' ELSE 'open' END",
            }],
            Filters = [Filter("CUSTOMER = 'Tyrell Corp'")],
        }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal("void", Assert.Single(result.Rows)["ir1"]);
    }

    [Fact]
    public async Task Highlights_hit_rows_and_cells_with_sql_parity()
    {
        var result = await _executor.Query(Definition, Doc(
            source: new StageLayer
            {
                Sorts = [new SortRule { Col = "AMOUNT", Dir = SortDir.Desc }],
                Highlights =
                [
                    new HighlightRule { Id = "big", Scope = "row", Expr = "AMOUNT > 5000", Style = new HighlightStyle { Bg = "#fee2e2" } },
                    new HighlightRule { Id = "acme", Scope = "cell", Col = "CUSTOMER", Expr = "CONTAINS(CUSTOMER, 'ACME')", Style = new HighlightStyle { Bg = "#fef3c7" } },
                    new HighlightRule { Id = "noNotes", Scope = "row", Expr = "NOTES IS NULL OR NOTES = ''", Style = new HighlightStyle { Bg = "#e0f2fe" } },
                ],
            },
            page: new PageRequest { Index = 1, Size = 10 }), NoParams, TestContext.Current.CancellationToken);

        // Amounts desc: 12000, 9000, 7500, 6000, 5000, 3000, 2000, 1500, 800, 400
        Assert.Equal([0, 1, 2, 3], result.Highlights.Where(h => h.Id == "big").Select(h => h.Row));

        var acme = result.Highlights.Where(h => h.Id == "acme").ToList();
        Assert.Equal([1, 5, 6], acme.Select(h => h.Row));            // Acme Corp ×2, acme llc (case-insensitive)
        Assert.All(acme, h => Assert.Equal("CUSTOMER", h.Col));

        // NOTES blank = 3 NULLs + 1 empty string: Globex(7500)→2, Initech(5000)→4, Hooli(1500)→7, Umbrella(800)→8
        Assert.Equal([2, 4, 7, 8], result.Highlights.Where(h => h.Id == "noNotes").Select(h => h.Row));
        Assert.Equal(["big", "acme"], result.Highlights.Where(h => h.Row == 1).Select(h => h.Id));
        Assert.All(result.Rows, row =>
            Assert.DoesNotContain(row.Keys, key => key.StartsWith("__ir_highlight_", StringComparison.OrdinalIgnoreCase)));
    }

    [Fact]
    public async Task Full_expression_conditions_drive_filters_and_highlights()
    {
        const string condition =
            "ROUND(AMOUNT, 0) >= 5000 AND "
            + "DATE_TRUNC('YEAR', TO_DATE(ORDER_DATE)) = TO_DATE('2026-01-01')";
        var definition = Definition;
        definition.Name = "orders-date-conditions";
        definition.Sql = "SELECT ORDER_ID, CUSTOMER, STATUS, AMOUNT, NOTES, ORDER_DATE FROM ORDERS";

        var filtered = await _executor.Query(definition, Doc(source: new StageLayer
        {
            Filters = [new FilterRule { Expr = condition }],
        }), NoParams, TestContext.Current.CancellationToken);
        Assert.Equal(2, filtered.TotalRows); // Stark and Tyrell

        var highlighted = await _executor.Query(definition, Doc(source: new StageLayer
        {
            Sorts = [new SortRule { Col = "AMOUNT", Dir = SortDir.Desc }],
            Highlights =
            [
                new HighlightRule
                {
                    Id = "full", Scope = "row", Expr = condition,
                    Style = new HighlightStyle { Bg = "#fee2e2" },
                },
            ],
        }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal([0, 3], highlighted.Highlights.Select(hit => hit.Row));
    }

    [Fact]
    public async Task Repeated_highlight_composables_share_identity_sequence_and_marker_names()
    {
        static HighlightRule Rule(string id, string expression) => new()
        {
            Id = id,
            Scope = "row",
            Expr = expression,
            Style = new HighlightStyle { Bg = "gold" },
        };

        var document = new ReportState
        {
            ActiveTable = "result",
            Tables = new()
            {
                ["result"] = new ReportTable
                {
                    From = "definition",
                    Composables =
                    [
                        new TableComposable { Kind = "highlight", Highlights = [Rule("large", "AMOUNT > 10000")] },
                        new TableComposable { Kind = "highlight", Highlights = [Rule("small", "AMOUNT < 500")] },
                    ],
                },
            },
        };

        var definition = Definition;
        var schema = await _executor.GetSchema(definition, NoParams, TestContext.Current.CancellationToken);
        var compiler = new ComposableTableCompiler(
            definition,
            document,
            schema,
            new DateTime(2026, 8, 29, 12, 0, 0, DateTimeKind.Utc),
            (_, _, _, _, _) => Task.FromResult(new List<PivotGroup>()));
        var plan = compiler.CompleteForTarget(await compiler.Compile("result", TestContext.Current.CancellationToken));
        Assert.Equal([10, 20], plan.Terminal.Decorations.Select(rule => rule.Effect.Sequence));
        Assert.Equal(2, plan.Terminal.Decorations
            .Select(rule => rule.Effect.ProjectionName)
            .Distinct(StringComparer.OrdinalIgnoreCase)
            .Count());

        var result = await _executor.Query(definition, document, NoParams, TestContext.Current.CancellationToken);
        var large = result.Highlights.Single(hit => hit.Id == "large");
        var small = result.Highlights.Single(hit => hit.Id == "small");
        Assert.Equal("Stark Ind", result.Rows[large.Row]["CUSTOMER"]);
        Assert.Equal("Wayne Ent", result.Rows[small.Row]["CUSTOMER"]);
    }

    [Fact]
    public async Task Group_stage_returns_grouped_page_with_counts_and_metric_ids()
    {
        var result = await _executor.Query(Definition, Doc(tail:
        [
            Group(by: ["STATUS"], values: [Metric("ir1", "AMOUNT", AggregateFn.Sum)]),
        ]), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(4, result.TotalRows);
        Assert.Equal(["STATUS", "__count", "ir1"], result.Columns.Select(c => c.Name));
        Assert.Equal("sum(Amount)", result.Columns[2].Label);
        Assert.Null(result.Columns[1].FormatSource);
        Assert.Null(result.Columns[2].FormatSource);
        Assert.Equal(["CANCELLED", "NEW", "PENDING", "SHIPPED"], result.Rows.Select(r => (string)r["STATUS"]!));
        Assert.Equal([1L, 1L, 3L, 5L], result.Rows.Select(r => Convert.ToInt64(r["__count"])));
        Assert.Equal([6000m, 400m, 14800m, 26000m], result.Rows.Select(r => Convert.ToDecimal(r["ir1"])));
    }

    [Fact]
    public async Task Group_stage_paginates_groups()
    {
        var result = await _executor.Query(Definition, Doc(
            tail: [Group(by: ["STATUS"])],
            page: new PageRequest { Index = 2, Size = 3 }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(4, result.TotalRows);
        var row = Assert.Single(result.Rows);
        Assert.Equal("SHIPPED", row["STATUS"]);
    }

    [Fact]
    public async Task Hidden_columns_remain_available_and_can_be_restored_on_every_composition()
    {
        async Task AssertHideAndRestore(ReportState document, string hidden, string kept)
        {
            var table = document.Tables![document.ActiveTable!];
            table.Composables ??= [];
            table.Composables.Add(new TableComposable { Kind = "select", Columns = [kept] });

            var hiddenResult = await _executor.Query(Definition, document, NoParams);

            Assert.DoesNotContain(hiddenResult.Columns, column => column.Name == hidden);
            Assert.Contains(hiddenResult.AvailableColumns, column => column.Name == hidden);
            Assert.All(hiddenResult.Columns, visible =>
                Assert.Contains(hiddenResult.AvailableColumns, available => available.Name == visible.Name));

            // Adopt the server-returned document, as the client does. Changing this
            // table nulls only its cache; the next response refreshes it and restores
            // the formerly hidden column through the same select composable.
            var returned = hiddenResult.Document!;
            var returnedTable = returned.Tables![returned.ActiveTable!];
            var select = returnedTable.Composables!.Last(item => item.Kind == "select");
            select.Columns = [hidden, kept];
            returnedTable.Schema = null;

            var restored = await _executor.Query(Definition, returned, NoParams);

            Assert.Contains(restored.Columns, column => column.Name == hidden);
            Assert.Contains(restored.AvailableColumns, column => column.Name == hidden);
        }

        await AssertHideAndRestore(Doc(), hidden: "AMOUNT", kept: "CUSTOMER");
        await AssertHideAndRestore(
            Doc(tail:
            [
                Group(by: ["STATUS"], values: [Metric("ir1", "AMOUNT", AggregateFn.Sum)]),
            ]),
            hidden: "STATUS",
            kept: "ir1");
        await AssertHideAndRestore(
            Doc(tail:
            [
                ChartStage(shape =>
                {
                    shape.Type = "bar";
                    shape.Label = "STATUS";
                    shape.Values = [new() { Id = "ir91", Fn = AggregateFn.Count }];
                }),
            ]),
            hidden: "STATUS",
            kept: "ir91");

        var pivotDocument = Doc(tail:
        [
            Pivot(
                rows: ["CUSTOMER"],
                cols: ["STATUS"],
                values: [Metric("ir1", "AMOUNT", AggregateFn.Sum)]),
        ]);
        var pivotSchema = await _executor.Query(Definition, pivotDocument, NoParams, TestContext.Current.CancellationToken);
        var shippedPivotCell = PivotCellId("pivot1", "ir1", "SHIPPED");
        var shipped = pivotSchema.AvailableColumns.Single(column =>
            column.Name == shippedPivotCell).Name;
        await AssertHideAndRestore(
            pivotSchema.Document!,
            hidden: "CUSTOMER",
            kept: shipped);
    }

    [Fact]
    public async Task Group_layer_compute_filter_sort_and_highlight_ride_the_stage()
    {
        var result = await _executor.Query(Definition, Doc(tail:
        [
            Group(
                by: ["STATUS"],
                values: [Metric("ir1", "AMOUNT", AggregateFn.Sum)],
                layer: new StageLayer
                {
                    Computed =
                    [
                        new ComputedColumn { Id = "ir2", Label = "Per Order", Expr = "ROUND(ir1 * 1.0 / __count, 2)" },
                    ],
                    Filters = [Filter("ir2 >= 1000")],
                    Sorts = [new SortRule { Col = "ir1", Dir = SortDir.Desc }],
                    Highlights =
                    [
                        new HighlightRule
                        {
                            Id = "big", Scope = "row", Expr = "ir1 > 20000",
                            Style = new HighlightStyle { Bg = "#fee2e2" },
                        },
                    ],
                }),
        ]), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(3, result.TotalRows);

        // Metadata comes from ForGroupStage: dims, __count, metrics by id, layer computed.
        Assert.Equal(["STATUS", "__count", "ir1", "ir2"], result.Columns.Select(c => c.Name));
        Assert.Equal(["Status", "Count", "sum(Amount)", "Per Order"], result.Columns.Select(c => c.Label));
        Assert.Null(result.Columns[2].FormatSource);
        Assert.False(result.Columns[2].Computed);
        Assert.True(result.Columns[3].Computed);
        Assert.Null(result.Columns[3].FormatSource);

        // Sorted by the metric, descending; computed values derive from ir1 and __count.
        Assert.Equal(["SHIPPED", "PENDING", "CANCELLED"], result.Rows.Select(r => (string)r["STATUS"]!));
        Assert.Equal([26000m, 14800m, 6000m], result.Rows.Select(r => Convert.ToDecimal(r["ir1"])));
        Assert.Equal([5L, 3L, 1L], result.Rows.Select(r => Convert.ToInt64(r["__count"])));
        Assert.Equal([5200m, 4933.33m, 6000m], result.Rows.Select(r => Convert.ToDecimal(r["ir2"])));
        Assert.All(result.Rows, row => Assert.Equal(["STATUS", "__count", "ir1", "ir2"], row.Keys));

        // The group-layer highlight evaluated in SQL against the stage table.
        var hit = Assert.Single(result.Highlights);
        Assert.Equal((0, "big", null), (hit.Row, hit.Id, hit.Col));
        Assert.All(result.Rows, row =>
            Assert.DoesNotContain(row.Keys, key => key.StartsWith("__ir_highlight_", StringComparison.OrdinalIgnoreCase)));
    }

    [Fact]
    public async Task Group_layer_breaks_and_aggregates_describe_the_completed_group_table()
    {
        var result = await _executor.Query(Definition, Doc(
            tail:
            [
                Group(
                    by: ["STATUS", "CUSTOMER"],
                    values: [Metric("ir1", "AMOUNT", AggregateFn.Sum)],
                    layer: new StageLayer
                    {
                        Computed =
                        [
                            new ComputedColumn { Id = "ir2", Expr = "ir1 * 1.0 / __count" },
                        ],
                        Filters = [Filter("ir1 >= 1000")],
                        Breaks = ["STATUS"],
                        Aggregates =
                        [
                            new AggregateRule { Col = "ir1", Fn = AggregateFn.Sum },
                            new AggregateRule { Col = "__count", Fn = AggregateFn.Sum },
                            new AggregateRule { Col = "ir2", Fn = AggregateFn.Sum },
                        ],
                    }),
            ],
            page: new PageRequest { Index = 1, Size = 4 }), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(7, result.TotalRows); // NEW and Umbrella's small PENDING group were filtered post-group.
        Assert.Equal(4, result.Rows.Count);
        Assert.Equal(["CANCELLED", "PENDING", "PENDING", "SHIPPED"], result.Rows.Select(row => row["STATUS"]));
        Assert.True(result.BreakContinues); // The next page also begins inside SHIPPED.

        Assert.Equal(46000m, Convert.ToDecimal(result.Aggregates["ir1"]["sum"]));
        Assert.Equal(8m, Convert.ToDecimal(result.Aggregates["__count"]["sum"]));
        Assert.Equal(40000m, Convert.ToDecimal(result.Aggregates["ir2"]["sum"]));

        var pending = result.BreakTotals.Single(total => Equals(total.Key["STATUS"], "PENDING"));
        Assert.Equal(2, pending.Rows); // Two surviving Group rows, not source rows.
        Assert.Equal(14000m, Convert.ToDecimal(pending.Aggregates["ir1"]["sum"]));
        Assert.Equal(2m, Convert.ToDecimal(pending.Aggregates["__count"]["sum"]));

        var shipped = result.BreakTotals.Single(total => Equals(total.Key["STATUS"], "SHIPPED"));
        Assert.Equal(4, shipped.Rows); // Four customer groups contain five source rows.
        Assert.Equal(26000m, Convert.ToDecimal(shipped.Aggregates["ir1"]["sum"]));
        Assert.Equal(5m, Convert.ToDecimal(shipped.Aggregates["__count"]["sum"]));
        Assert.Equal(20000m, Convert.ToDecimal(shipped.Aggregates["ir2"]["sum"]));
    }

    [Fact]
    public async Task Grid_and_group_share_sql_terminal_result_assembly()
    {
        static StageLayer TerminalLayer(string valueColumn) => new()
        {
            Columns = [valueColumn],
            Breaks = ["STATUS"],
            Highlights =
            [
                new HighlightRule
                {
                    Id = "terminal",
                    Scope = "row",
                    Expr = $"{valueColumn} > 0",
                    Style = new HighlightStyle { Bg = "gold" },
                },
            ],
        };

        async Task AssertTerminal(ReportState document, string valueColumn, long totalRows)
        {
            var result = await _executor.Query(Definition, document, NoParams);

            Assert.Equal([valueColumn], result.Columns.Select(column => column.Name));
            Assert.Contains(result.AvailableColumns, column => column.Name == "STATUS");
            Assert.Equal((2, 2), (result.Page.Index, result.Page.Size));
            Assert.Equal(totalRows, result.TotalRows);
            Assert.Equal(2, result.Rows.Count);
            Assert.True(result.BreakContinues);
            Assert.Equal([0, 1], result.Highlights.Select(hit => hit.Row));
            Assert.All(result.Highlights, hit => Assert.Equal("terminal", hit.Id));
            Assert.Equal(4, result.BreakTotals.Count);
            Assert.All(result.Rows, row =>
            {
                Assert.Equal(2, row.Count);
                Assert.Contains(valueColumn, row.Keys);
                Assert.Contains("STATUS", row.Keys);
                Assert.DoesNotContain(row.Keys, key =>
                    key.StartsWith("__ir_highlight_", StringComparison.OrdinalIgnoreCase));
            });
        }

        var page = new PageRequest { Index = 2, Size = 2 };
        await AssertTerminal(
            Doc(source: TerminalLayer("AMOUNT"), page: page),
            "AMOUNT",
            totalRows: 10);
        await AssertTerminal(
            Doc(
                tail:
                [
                    Group(
                        by: ["STATUS", "CUSTOMER"],
                        values: [Metric("ir1", "AMOUNT", AggregateFn.Sum)],
                        layer: TerminalLayer("ir1")),
                ],
                page: page),
            "ir1",
            totalRows: 9);
    }

    [Fact]
    public async Task Pivot_view_builds_the_matrix_in_memory()
    {
        var cancelledCell = PivotCellId("pivot1", "ir1", "CANCELLED");
        var newCell = PivotCellId("pivot1", "ir1", "NEW");
        var pendingCell = PivotCellId("pivot1", "ir1", "PENDING");
        var shippedCell = PivotCellId("pivot1", "ir1", "SHIPPED");
        var state = Doc(tail:
        [
            Pivot(rows: ["CUSTOMER"], cols: ["STATUS"], values: [Metric("ir1", "AMOUNT", AggregateFn.Sum)], totals: true),
        ]);
        var result = await _executor.Query(Definition, state, NoParams, TestContext.Current.CancellationToken);

        // 9 distinct customers; columns = CUSTOMER + 4 statuses (sorted: CANCELLED, NEW, PENDING, SHIPPED)
        Assert.Equal(9, result.TotalRows);
        Assert.Equal(5, result.Columns.Count);
        Assert.Equal(
            [cancelledCell, newCell, pendingCell, shippedCell],
            result.Columns.Skip(1).Select(c => c.Name));
        Assert.Equal(["CANCELLED", "NEW", "PENDING", "SHIPPED"], result.Columns.Skip(1).Select(c => c.Label));
        Assert.All(result.Columns.Skip(1), column => Assert.Null(column.FormatSource));
        Assert.All(result.Columns.Skip(1), column => Assert.Equal("ir1", column.PivotMetricId));
        Assert.All(
            result.Document!.Tables![state.ActiveTable!].Schema!.Skip(1),
            column => Assert.Equal("ir1", column.PivotMetricId));

        var acme = result.Rows.Single(r => (string?)r["CUSTOMER"] == "Acme Corp");
        Assert.Equal(12000m, Convert.ToDecimal(acme[shippedCell]));       // SHIPPED: 9000 + 3000
        Assert.False(acme.TryGetValue(pendingCell, out var pending) && pending is not null);   // no PENDING cell
        Assert.Equal(6000m, Convert.ToDecimal(result.Aggregates[cancelledCell]["sum"]));
        Assert.Equal(400m, Convert.ToDecimal(result.Aggregates[newCell]["sum"]));
        Assert.Equal(14800m, Convert.ToDecimal(result.Aggregates[pendingCell]["sum"]));
        Assert.Equal(26000m, Convert.ToDecimal(result.Aggregates[shippedCell]["sum"]));

        var export = await _executor.Download(Definition, state, NoParams, ct: TestContext.Current.CancellationToken);
        var exportedTotal = export.Rows[^1];
        Assert.Equal("Sum:", exportedTotal["CUSTOMER"]);
        Assert.Equal(26000m, Convert.ToDecimal(exportedTotal[shippedCell]));

        var hiddenDimensionExport = await _executor.Download(Definition, Doc(tail:
        [
            Pivot(
                rows: ["CUSTOMER"],
                cols: ["STATUS"],
                values: [Metric("ir1", "AMOUNT", AggregateFn.Sum)],
                totals: true,
                layer: new StageLayer { Columns = [shippedCell] }),
        ]), NoParams, ct: TestContext.Current.CancellationToken);
        Assert.Equal([shippedCell], hiddenDimensionExport.Columns.Select(column => column.Name));
        Assert.Equal(26000m, Convert.ToDecimal(hiddenDimensionExport.Rows[^1][shippedCell]));

        var averages = await _executor.Query(Definition, Doc(tail:
        [
            Pivot(rows: ["CUSTOMER"], cols: ["STATUS"], values: [Metric("ir1", "AMOUNT", AggregateFn.Avg)], totals: true),
        ]), NoParams, TestContext.Current.CancellationToken);
        Assert.Equal(5200d, Convert.ToDouble(averages.Aggregates[shippedCell]["avg"]));
    }

    [Fact]
    public async Task Pivot_export_applies_terminal_labels_formats_and_link_renderer()
    {
        var shipped = PivotCellId("pivot1", "ir1", "SHIPPED");
        var state = Doc(tail:
        [
            Pivot(
                rows: ["CUSTOMER"],
                cols: ["STATUS"],
                values: [Metric("ir1", "AMOUNT", AggregateFn.Sum)],
                layer: new StageLayer
                {
                    Computed =
                    [
                        new ComputedColumn
                        {
                            Id = "ir2",
                            Label = "Customer URL",
                            Expr = "'/customer'",
                        },
                    ],
                    Columns = ["CUSTOMER", shipped],
                    Labels = new() { [shipped] = "Shipped Revenue" },
                    Formats = new()
                    {
                        [shipped] = new ColumnFormat
                        {
                            DisplayAs = "link",
                            UrlColumn = "ir2",
                            TextColumn = shipped,
                            Mask = "$#,##0.00",
                        },
                    },
                }),
        ]);

        var query = await _executor.Query(Definition, state, NoParams, TestContext.Current.CancellationToken);
        Assert.Equal(["Customer", "SHIPPED"], query.Columns.Select(column => column.Label));
        Assert.Equal(
            "SHIPPED",
            query.Document!.Tables![state.ActiveTable!].Schema!
                .Single(column => column.Name == shipped).Label);

        var export = await _executor.Download(Definition, state, NoParams, ct: TestContext.Current.CancellationToken);
        Assert.Equal(["Customer", "Shipped Revenue"], export.Columns.Select(column => column.Label));
        var acme = export.Rows.Single(row => Equals(row["CUSTOMER"], "Acme Corp"));
        Assert.Equal("$12,000.00", Convert.ToString(acme[shipped]));
        Assert.Equal(["CUSTOMER", shipped], acme.Keys);
    }

    [Fact]
    public async Task Pivot_with_no_values_defaults_to_counts()
    {
        var shippedCount = PivotCellId("pivot1", "__count", "SHIPPED");
        var result = await _executor.Query(Definition, Doc(tail:
        [
            Pivot(rows: ["CUSTOMER"], cols: ["STATUS"]),
        ]), NoParams, TestContext.Current.CancellationToken);

        var acme = result.Rows.Single(r => (string?)r["CUSTOMER"] == "Acme Corp");
        Assert.Equal(2L, Convert.ToInt64(acme[shippedCount]));        // two SHIPPED orders
        Assert.All(result.Columns.Skip(1), column => Assert.Null(column.FormatSource));
        Assert.All(result.Columns.Skip(1), column => Assert.Equal("__count", column.PivotMetricId));

        var explicitCount = await _executor.Query(Definition, Doc(tail:
        [
            Pivot(rows: ["CUSTOMER"], cols: ["STATUS"], values: [Metric("ir1", "AMOUNT", AggregateFn.Count)]),
        ]), NoParams, TestContext.Current.CancellationToken);
        Assert.All(explicitCount.Columns.Skip(1), column => Assert.Null(column.FormatSource));
        Assert.All(explicitCount.Columns.Skip(1), column => Assert.Equal("ir1", column.PivotMetricId));
    }

    [Fact]
    public async Task Pivot_layer_computes_filters_sorts_highlights_and_projects_generated_cells()
    {
        var shipped = PivotCellId("pivot1", "ir1", "SHIPPED");
        var pending = PivotCellId("pivot1", "ir1", "PENDING");
        var state = Doc(tail:
        [
            Pivot(
                rows: ["CUSTOMER"],
                cols: ["STATUS"],
                values: [Metric("ir1", "AMOUNT", AggregateFn.Sum)],
                layer: new StageLayer
                {
                    Computed =
                    [
                        new ComputedColumn
                        {
                            Id = "ir2",
                            Label = "Shipped Less Pending",
                            Expr = $"COALESCE(`{shipped}`, 0) - COALESCE(`{pending}`, 0)",
                        },
                    ],
                    Filters = [Filter("ir2 >= 10000")],
                    Sorts = [new SortRule { Col = "ir2", Dir = SortDir.Desc }],
                    Highlights =
                    [
                        new HighlightRule
                        {
                            Id = "h1", Scope = "cell", Col = shipped,
                            Expr = $"`{shipped}` > 10000",
                            Style = new HighlightStyle { Bg = "gold" },
                        },
                    ],
                    Columns = ["CUSTOMER", shipped, "ir2"],
                    Labels = new() { [shipped] = "Shipped", ["ir2"] = "Shipped Less Pending" },
                }),
        ]);

        var result = await _executor.Query(Definition, state, NoParams, TestContext.Current.CancellationToken);

        var acme = Assert.Single(result.Rows);
        Assert.Equal("Acme Corp", acme["CUSTOMER"]);
        Assert.Equal(12000m, Convert.ToDecimal(acme[shipped]));
        Assert.Equal(12000m, Convert.ToDecimal(acme["ir2"]));
        Assert.Equal(["CUSTOMER", shipped, "ir2"], acme.Keys);
        // Label composables are client presentation. Query/cache metadata stays on
        // structural labels; export applies the override.
        Assert.Equal(["Customer", "SHIPPED", "Shipped Less Pending"], result.Columns.Select(column => column.Label));
        var hit = Assert.Single(result.Highlights);
        Assert.Equal((0, "h1", shipped), (hit.Row, hit.Id, hit.Col));
    }

    [Fact]
    public async Task Pivot_uses_the_shared_break_aggregate_and_hidden_projection_path()
    {
        var shipped = PivotCellId("pivot1", "ir1", "SHIPPED");
        var result = await _executor.Query(Definition, Doc(tail:
        [
            Pivot(
                rows: ["CUSTOMER"],
                cols: ["STATUS"],
                values: [Metric("ir1", "AMOUNT", AggregateFn.Sum)],
                layer: new StageLayer
                {
                    Columns = [shipped],
                    Breaks = ["CUSTOMER"],
                    Aggregates = [new AggregateRule { Col = shipped, Fn = AggregateFn.Sum }],
                }),
        ]), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal([shipped], result.Columns.Select(column => column.Name));
        Assert.Contains(result.Rows, row => row.ContainsKey("CUSTOMER"));
        Assert.Equal(26000m, Convert.ToDecimal(result.Aggregates[shipped]["sum"]));
        var acme = result.BreakTotals.Single(total => Equals(total.Key["CUSTOMER"], "Acme Corp"));
        Assert.Equal(12000m, Convert.ToDecimal(acme.Aggregates[shipped]["sum"]));
    }

    [Fact]
    public async Task Pivot_column_cap_is_a_validation_error()
    {
        var def = Definition;
        def.MaxPivotColumns = 2;

        var ex = await Assert.ThrowsAsync<ReportValidationException>(() =>
            _executor.Query(def, Doc(tail:
            [
                Pivot(rows: ["STATUS"], cols: ["CUSTOMER"]),
            ]), NoParams, TestContext.Current.CancellationToken));

        Assert.Contains(ex.Errors, e => e.Path == "tables.pivot1.composables[0].cols" && e.Message.Contains("max 2"));
    }

    [Theory]
    [InlineData("row and column", "tables.pivot1.composables[0].cols", "pivot column 'STATUS' is already a row dimension")]
    [InlineData("unknown rows", "tables.pivot1.composables[0].rows", "a pivot stage requires at least one valid row dimension")]
    [InlineData("unknown cols", "tables.pivot1.composables[0].cols", "a pivot stage requires at least one valid column dimension")]
    [InlineData("unknown group", "tables.group1.composables[0].by", "a group stage requires at least one valid group column")]
    public async Task Pivot_and_group_dimension_errors_identify_the_authored_field(string scenario, string path, string message)
    {
        var table = scenario switch
        {
            "row and column" => Pivot(rows: ["STATUS"], cols: ["STATUS"]),
            "unknown rows" => Pivot(rows: ["NOPE"], cols: ["STATUS"]),
            "unknown cols" => Pivot(rows: ["STATUS"], cols: ["NOPE"]),
            _ => Group(by: ["NOPE"]),
        };

        var error = await Assert.ThrowsAsync<ReportValidationException>(() =>
            _executor.Query(Definition, Doc(tail: [table]), NoParams, TestContext.Current.CancellationToken));

        Assert.Contains(error.Errors, e => e.Path == path && e.Message == message);
    }

    [Fact]
    public async Task Export_grid_caps_rows_and_flags_truncation()
    {
        var def = Definition;
        def.MaxRows = 3;

        var export = await _executor.Download(def, Doc(source: new StageLayer
        {
            Sorts = [new SortRule { Col = "AMOUNT", Dir = SortDir.Desc }],
        }), NoParams, ct: TestContext.Current.CancellationToken);

        Assert.True(export.Truncated);
        Assert.Equal(3, export.Rows.Count);
        Assert.Equal(12000m, Convert.ToDecimal(export.Rows[0]["AMOUNT"]));
    }

    [Fact]
    public async Task Export_group_stage_exports_all_groups_untruncated()
    {
        var export = await _executor.Download(Definition, Doc(tail:
        [
            Group(by: ["STATUS"], values: [Metric("ir1", "AMOUNT", AggregateFn.Sum)]),
        ]), NoParams, ct: TestContext.Current.CancellationToken);

        Assert.False(export.Truncated);
        Assert.Equal(4, export.Rows.Count);
        Assert.Equal(["STATUS", "__count", "ir1"], export.Columns.Select(c => c.Name));
    }

    [Fact]
    public async Task Group_export_applies_terminal_labels_and_image_renderer()
    {
        var state = Doc(tail:
        [
            Group(
                by: ["STATUS"],
                values: [Metric("ir1", "AMOUNT", AggregateFn.Sum)],
                layer: new StageLayer
                {
                    Computed =
                    [
                        new ComputedColumn
                        {
                            Id = "ir2",
                            Label = "Status image",
                            Expr = "'/status.png'",
                        },
                    ],
                    Columns = ["ir1"],
                    Labels = new() { ["ir1"] = "Revenue image" },
                    Formats = new()
                    {
                        ["ir1"] = new ColumnFormat
                        {
                            DisplayAs = "image",
                            UrlColumn = "ir2",
                        },
                    },
                }),
        ]);

        var query = await _executor.Query(Definition, state, NoParams, TestContext.Current.CancellationToken);
        Assert.Equal("sum(Amount)", Assert.Single(query.Columns).Label);
        Assert.Equal(
            "sum(Amount)",
            query.Document!.Tables![state.ActiveTable!].Schema!
                .Single(column => column.Name == "ir1").Label);

        var export = await _executor.Download(Definition, state, NoParams, ct: TestContext.Current.CancellationToken);
        Assert.Equal("Revenue image", Assert.Single(export.Columns).Label);
        Assert.All(export.Rows, row =>
        {
            Assert.Equal("/status.png", row["ir1"]);
            Assert.Equal(["ir1"], row.Keys);
        });
    }

    [Fact]
    public async Task Group_export_does_not_inherit_a_source_tables_renderer()
    {
        var state = Doc(
            source: new StageLayer
            {
                Formats = new()
                {
                    ["AMOUNT"] = new ColumnFormat
                    {
                        DisplayAs = "link",
                        UrlColumn = "NOTES",
                        Mask = "$#,##0.00",
                    },
                },
            },
            tail:
            [
                Group(
                    by: ["STATUS"],
                    values: [Metric("ir1", "AMOUNT", AggregateFn.Sum)],
                    layer: new StageLayer { Columns = ["ir1"] }),
            ]);

        var export = await _executor.Download(Definition, state, NoParams, ct: TestContext.Current.CancellationToken);

        Assert.Equal("$6,000.00", Convert.ToString(export.Rows[0]["ir1"]));
        Assert.DoesNotContain("<a", Convert.ToString(export.Rows[0]["ir1"]));
    }

    [Fact]
    public async Task Group_export_inherits_labels_and_masks_but_not_parent_renderers()
    {
        ReportTable Ancestor() => Group(
            by: ["STATUS"],
            values: [Metric("ir1", "AMOUNT", AggregateFn.Sum)],
            layer: new StageLayer
            {
                Computed = [new ComputedColumn { Id = "ir2", Expr = "'/ancestor'" }],
                Labels = new() { ["ir1"] = "Ancestor revenue" },
                Formats = new()
                {
                    ["ir1"] = new ColumnFormat
                    {
                        DisplayAs = "link",
                        UrlColumn = "ir2",
                        TextColumn = "ir1",
                        Mask = "$#,##0.00",
                    },
                },
            });

        var source = new StageLayer
        {
            Labels = new() { ["AMOUNT"] = "Input revenue" },
            Formats = new()
            {
                ["AMOUNT"] = new ColumnFormat
                {
                    DisplayAs = "link",
                    UrlColumn = "NOTES",
                    Mask = "$#,##0.00",
                },
            },
        };
        var inheritedState = Doc(
            source,
            tail:
            [
                Ancestor(),
                new ReportTable
                {
                    Composables = Composables(new StageLayer { Columns = ["ir1"] }),
                },
            ]);
        var query = await _executor.Query(Definition, inheritedState, NoParams, TestContext.Current.CancellationToken);
        Assert.Equal("sum(Amount)", Assert.Single(query.Columns).Label);
        Assert.Equal(
            "sum(Amount)",
            query.Document!.Tables![inheritedState.ActiveTable!].Schema!
                .Single(column => column.Name == "ir1").Label);

        var inherited = await _executor.Download(Definition, inheritedState, NoParams, ct: TestContext.Current.CancellationToken);

        Assert.Equal("Ancestor revenue", Assert.Single(inherited.Columns).Label);
        Assert.Equal("$6,000.00", Convert.ToString(inherited.Rows[0]["ir1"]));
        Assert.DoesNotContain("<a", Convert.ToString(inherited.Rows[0]["ir1"]));

        var clearedState = Doc(
            source,
            tail:
            [
                Ancestor(),
                new ReportTable
                {
                    Composables = Composables(new StageLayer
                    {
                        Columns = ["ir1"],
                        Labels = new(),
                        Formats = new(),
                    }),
                },
            ]);
        var clearedQuery = await _executor.Query(Definition, clearedState, NoParams, TestContext.Current.CancellationToken);
        var cleared = await _executor.Download(Definition, clearedState, NoParams, ct: TestContext.Current.CancellationToken);

        Assert.Equal("sum(Amount)", Assert.Single(cleared.Columns).Label);
        Assert.Equal(6000m, Convert.ToDecimal(cleared.Rows[0]["ir1"]));
        Assert.Null(clearedQuery.Document!.Tables![clearedState.ActiveTable!].Schema!
            .Single(column => column.Name == "ir1").FormatSource);
    }

    [Fact]
    public async Task Chart_bucket_keeps_the_date_role_name_format_and_original_count_distinct_operand()
    {
        var def = Definition;
        def.Sql = "SELECT ORDER_DATE, AMOUNT FROM ORDERS";
        var source = new StageLayer
        {
            Computed = [new() { Id = "ir1", Label = "Order date", Expr = "TO_DATE(ORDER_DATE)" }],
            Formats = new() { ["ir1"] = new() { Mask = "yyyy" } },
            Labels = new() { ["ir1"] = "Period" },
        };
        var chart = ChartStage(s =>
        {
            s.Type = "line"; s.Label = "IR1"; s.Values = [new() { Id = "ir91", Col = "ir1", Fn = AggregateFn.CountDistinct }]; s.Bucket = "year";
        });
        var state = Doc(source, [chart]);
        var ct = TestContext.Current.CancellationToken;
        var result = await _executor.Query(def, state, NoParams, ct);
        Assert.Equal(("ir1", "Order date", "date"), (result.Columns[0].Name, result.Columns[0].Label, result.Columns[0].Type));
        Assert.Equal([5L, 5L], result.Rows.Select(r => Convert.ToInt64(r["ir91"])));
        var export = await _executor.Download(def, state, NoParams, ct: ct);
        Assert.Equal("Period", export.Columns[0].Label);
        Assert.Equal(["2025", "2026"], export.Rows.Select(r => r["ir1"]));
        chart.Composables![0].Sort = new() { By = "label", Dir = SortDir.Desc };
        chart.Composables.Add(new() { Kind = "formats", Formats = new() { ["ir1"] = new() { Mask = "yyyy-mm" } } });
        export = await _executor.Download(def, state, NoParams, ct: ct);
        Assert.Equal(["2026-01", "2025-01"], export.Rows.Select(r => r["ir1"]));
    }

    [Theory]
    [InlineData("day", null, "bucket", "bucket requires a date label")]
    [InlineData("invalid", null, "bucket", "bucket must be day, week, month, quarter or year")]
    [InlineData(null, "monday", "weekStart", "weekStart requires a week bucket")]
    [InlineData("week", "tuesday", "weekStart", "weekStart must be monday or sunday")]
    public async Task Chart_bucket_errors_identify_the_authored_field(string? unit, string? weekStart, string field, string message)
    {
        var state = Doc(tail: [ChartStage(c =>
        {
            c.Type = "bar"; c.Label = "STATUS"; c.Values = [new() { Id = "ir91", Fn = AggregateFn.Count }]; c.Bucket = unit; c.WeekStart = weekStart;
        })]);
        var error = await Assert.ThrowsAsync<ReportValidationException>(
            () => _executor.Query(Definition, state, NoParams, TestContext.Current.CancellationToken));
        Assert.Contains(error.Errors, e => e.Path == $"tables.chart1.composables[0].{field}" && e.Message == message);
    }

    [Theory]
    [InlineData("week", "monday",
        new[] { "2025-03-03", "2025-05-12", "2025-07-21", "2025-11-03", "2025-12-29", "2026-02-02", "2026-02-16", "2026-03-30", "2026-06-22" },
        new long[] { 1, 1, 1, 1, 1, 1, 2, 1, 1 })]
    [InlineData("week", "sunday",
        new[] { "2025-03-09", "2025-05-11", "2025-07-20", "2025-11-02", "2025-12-28", "2026-02-08", "2026-02-15", "2026-03-29", "2026-06-21" },
        new long[] { 1, 1, 1, 1, 1, 1, 2, 1, 1 })]
    [InlineData("quarter", null,
        new[] { "2025-01-01", "2025-04-01", "2025-07-01", "2025-10-01", "2026-01-01", "2026-04-01" },
        new long[] { 1, 1, 1, 2, 3, 2 })]
    public async Task Chart_week_and_quarter_buckets_group_the_seeded_days_by_calendar(
        string bucket,
        string? weekStart,
        string[] firstDays,
        long[] counts)
    {
        // The seed has a Sunday (2025-03-09, 2026-02-08), a Monday (2026-02-16) and a Thursday of the
        // same week (2026-02-19), so a bucket that is off by a day or a week moves a row.
        var def = Definition;
        def.Sql = "SELECT ORDER_DATE FROM ORDERS";
        var state = Doc(
            new StageLayer
            {
                Computed = [new() { Id = "ir1", Expr = "TO_DATE(ORDER_DATE)" }],
                Formats = new() { ["ir1"] = new() { Mask = "yyyy-mm-dd" } },
            },
            [ChartStage(s =>
            {
                s.Type = "line"; s.Label = "ir1"; s.Values = [new() { Id = "ir91", Fn = AggregateFn.Count }];
                s.Bucket = bucket; s.WeekStart = weekStart; s.Sort = new ChartSortSpec { By = "label", Dir = SortDir.Asc };
            })]);
        var ct = TestContext.Current.CancellationToken;

        var result = await _executor.Query(def, state, NoParams, ct);
        var export = await _executor.Download(def, state, NoParams, ct: ct);

        Assert.Equal(counts, result.Rows.Select(row => Convert.ToInt64(row["ir91"])));
        Assert.Equal(firstDays, export.Rows.Select(row => Convert.ToString(row["ir1"])));
    }

    [Fact]
    public async Task Chart_view_aggregates_the_whole_filtered_set()
    {
        var result = await _executor.Query(Definition, Doc(
            source: new StageLayer { Filters = [Filter("STATUS <> 'NEW'")] },
            tail:
            [
                ChartStage(shape =>
                {
                    shape.Type = "bar";
                    shape.Label = "STATUS";
                    shape.Values = [new() { Id = "ir91", Col = "AMOUNT", Fn = AggregateFn.Sum }];
                    shape.Sort = new ChartSortSpec { By = "value", Dir = SortDir.Desc };
                }),
            ]), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(["STATUS", "ir91"], result.Columns.Select(c => c.Name));
        Assert.Equal("sum(Amount)", result.Columns[1].Label);
        Assert.Equal("number", result.Columns[1].Type);
        Assert.Null(result.Columns[1].FormatSource);
        Assert.Equal(3, result.TotalRows);
        Assert.Equal(["SHIPPED", "PENDING", "CANCELLED"], result.Rows.Select(r => (string)r["STATUS"]!));
        Assert.Equal([26000m, 14800m, 6000m], result.Rows.Select(r => Convert.ToDecimal(r["ir91"])));
        Assert.All(result.Rows, r => Assert.Equal(2, r.Count));      // the grouped __count never leaks
    }

    [Fact]
    public async Task Chart_output_uses_the_shared_ordinary_composable_processor()
    {
        var chart = ChartStage(shape =>
        {
            shape.Type = "bar";
            shape.Label = "STATUS";
            shape.Values = [new() { Id = "ir91", Col = "AMOUNT", Fn = AggregateFn.Sum }];
        });
        chart.Composables!.AddRange(
        [
            new TableComposable
            {
                Kind = "compute",
                Computed = [new ComputedColumn { Id = "ir2", Expr = "ir91 / 100" }],
            },
            new TableComposable { Kind = "filter", Filters = [Filter("ir2 >= 100")] },
            new TableComposable
            {
                Kind = "sort",
                Sorts = [new SortRule { Col = "ir2", Dir = SortDir.Asc }],
            },
            new TableComposable { Kind = "break", Breaks = ["STATUS"] },
            new TableComposable
            {
                Kind = "aggregate",
                Aggregates = [new AggregateRule { Col = "ir2", Fn = AggregateFn.Sum }],
            },
            new TableComposable
            {
                Kind = "highlight",
                Highlights =
                [
                    new HighlightRule
                    {
                        Id = "large", Scope = "row", Expr = "ir2 > 200",
                        Style = new HighlightStyle { Bg = "gold" },
                    },
                ],
            },
            new TableComposable { Kind = "select", Columns = ["ir2"] },
        ]);

        var result = await _executor.Query(Definition, Doc(tail: [chart]), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(["ir2"], result.Columns.Select(column => column.Name));
        Assert.Equal([148m, 260m], result.Rows.Select(row => Convert.ToDecimal(row["ir2"])));
        Assert.All(result.Rows, row => Assert.Contains("STATUS", row.Keys));
        Assert.Equal(408m, Convert.ToDecimal(result.Aggregates["ir2"]["sum"]));
        Assert.Equal(2, result.BreakTotals.Count);
        Assert.Equal((1, "large"), (Assert.Single(result.Highlights).Row, Assert.Single(result.Highlights).Id));
    }

    [Fact]
    public async Task Chart_view_supports_median_metrics()
    {
        var result = await _executor.Query(Definition, Doc(tail:
        [
            ChartStage(shape =>
            {
                shape.Type = "bar";
                shape.Label = "STATUS";
                shape.Values = [new() { Id = "ir91", Col = "AMOUNT", Fn = AggregateFn.Median }];
            }),
        ]), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(["STATUS", "ir91"], result.Columns.Select(c => c.Name));
        Assert.Equal("median(Amount)", result.Columns[1].Label);
        Assert.Equal(["CANCELLED", "NEW", "PENDING", "SHIPPED"], result.Rows.Select(r => (string)r["STATUS"]!));
        Assert.Equal([6000m, 400m, 2000m, 5000m], result.Rows.Select(r => Convert.ToDecimal(r["ir91"])));
    }

    [Theory]
    [InlineData(null, AggregateFn.Sum)]
    [InlineData("MISSING", AggregateFn.Sum)]
    [InlineData("STATUS", null)]
    public async Task Invalid_chart_metric_input_identifies_the_authored_column(string? col, AggregateFn? fn)
    {
        var state = Doc(tail: [ChartStage(shape =>
        {
            shape.Type = "bar";
            shape.Label = "STATUS";
            shape.Values = [new() { Id = "ir1", Col = col, Fn = fn }];
        })]);
        var error = await Assert.ThrowsAsync<ReportValidationException>(() =>
            _executor.Query(Definition, state, NoParams, TestContext.Current.CancellationToken));
        Assert.Contains(error.Errors, e => e.Path == "tables.chart1.composables[0].values[0].col");
    }

    [Fact]
    public async Task Chart_count_alone_counts_rows_per_label()
    {
        var result = await _executor.Query(Definition, Doc(tail:
        [
            ChartStage(shape =>
            {
                shape.Type = "pie";
                shape.Label = "STATUS";
                shape.Values = [new() { Id = "ir91", Fn = AggregateFn.Count }];
            }),
        ]), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(["STATUS", "ir91"], result.Columns.Select(c => c.Name));
        Assert.Equal("Count", result.Columns[1].Label);
        Assert.Equal(["CANCELLED", "NEW", "PENDING", "SHIPPED"], result.Rows.Select(r => (string)r["STATUS"]!));
        Assert.Equal([1L, 1L, 3L, 5L], result.Rows.Select(r => Convert.ToInt64(r["ir91"])));
    }

    [Fact]
    public async Task Chart_aggregate_metric_key_does_not_overwrite_a_v0_label()
    {
        var def = Definition;
        def.Name = "chart-v0-label";
        def.Sql = "SELECT STATUS AS v0, AMOUNT FROM ORDERS";

        var result = await _executor.Query(def, Doc(tail:
        [
            ChartStage(shape =>
            {
                shape.Type = "bar";
                shape.Label = "v0";
                shape.Values = [new() { Id = "ir91", Col = "AMOUNT", Fn = AggregateFn.Sum }];
            }),
        ]), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(["v0", "ir91"], result.Columns.Select(c => c.Name));
        Assert.Null(result.Columns[1].FormatSource);
        Assert.Equal(["CANCELLED", "NEW", "PENDING", "SHIPPED"], result.Rows.Select(r => (string)r["v0"]!));
        Assert.Equal([6000m, 400m, 14800m, 26000m], result.Rows.Select(r => Convert.ToDecimal(r["ir91"])));
    }

    [Fact]
    public async Task Chart_count_metric_key_does_not_overwrite_an___count_label()
    {
        var def = Definition;
        def.Name = "chart-count-label";
        def.Sql = "SELECT STATUS AS __count FROM ORDERS";

        var result = await _executor.Query(def, Doc(tail:
        [
            ChartStage(shape =>
            {
                shape.Type = "pie";
                shape.Label = "__count";
                shape.Values = [new() { Id = "ir91", Fn = AggregateFn.Count }];
            }),
        ]), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(["__count", "ir91"], result.Columns.Select(c => c.Name));
        Assert.Equal(["CANCELLED", "NEW", "PENDING", "SHIPPED"], result.Rows.Select(r => (string)r["__count"]!));
        Assert.Equal([1L, 1L, 3L, 5L], result.Rows.Select(r => Convert.ToInt64(r["ir91"])));
    }

    [Fact]
    public async Task Pie_chart_rejects_negative_metrics()
    {
        var ex = await Assert.ThrowsAsync<ReportValidationException>(() =>
            _executor.Query(Definition, Doc(
                source: new StageLayer
                {
                    Computed = [new ComputedColumn { Id = "ir1", Label = "Loss", Expr = "0 - AMOUNT" }],
                },
                tail:
                [
                    ChartStage(shape =>
                    {
                        shape.Type = "pie";
                        shape.Label = "STATUS";
                        shape.Values = [new() { Id = "ir91", Col = "ir1", Fn = AggregateFn.Sum }];
                    }),
                ]), NoParams, TestContext.Current.CancellationToken));

        Assert.Contains(ex.Errors, error =>
            error.Path == "tables.chart1.composables[0].values[0]" && error.Message.Contains("non-negative", StringComparison.OrdinalIgnoreCase));
    }

    [Fact]
    public async Task Pie_with_hidden_metric_falls_back_to_a_generic_table()
    {
        var chart = ChartStage(shape =>
        {
            shape.Type = "pie";
            shape.Label = "STATUS";
            shape.Values = [new() { Id = "ir91", Col = "ir1", Fn = AggregateFn.Sum }];
        });
        chart.Composables!.Add(new TableComposable
        {
            Kind = "select",
            Columns = ["STATUS"],
        });

        var state = Doc(
                source: new StageLayer
                {
                    Computed = [new ComputedColumn { Id = "ir1", Label = "Loss", Expr = "0 - AMOUNT" }],
                },
                tail: [chart]);
        var result = await _executor.Query(Definition, state, NoParams, TestContext.Current.CancellationToken);
        var export = await _executor.Download(Definition, state, NoParams, ct: TestContext.Current.CancellationToken);

        Assert.Equal(["STATUS"], result.Columns.Select(column => column.Name));
        Assert.All(result.Rows, row => Assert.Equal(["STATUS"], row.Keys));
        Assert.Equal(["STATUS"], export.Columns.Select(column => column.Name));
        Assert.All(export.Rows, row => Assert.Equal(["STATUS"], row.Keys));
    }

    [Fact]
    public async Task Pie_validation_runs_after_downstream_filters()
    {
        var chart = ChartStage(shape =>
        {
            shape.Type = "pie";
            shape.Label = "STATUS";
            shape.Values = [new() { Id = "ir91", Col = "ir1", Fn = AggregateFn.Sum }];
        });
        chart.Composables!.Add(new TableComposable
        {
            Kind = "filter",
            Filters = [Filter("ir91 >= 0")],
        });

        var result = await _executor.Query(Definition, Doc(
            source: new StageLayer
            {
                Computed = [new ComputedColumn { Id = "ir1", Label = "Loss", Expr = "0 - AMOUNT" }],
            },
            tail: [chart]), NoParams, TestContext.Current.CancellationToken);

        Assert.Empty(result.Rows);
        Assert.Equal(0, result.TotalRows);
    }

    [Fact]
    public async Task Chart_without_fn_plots_one_point_per_filtered_row()
    {
        var result = await _executor.Query(DateDefinition, Doc(
            source: new StageLayer { Filters = [Filter("AMOUNT >= 5000")] },
            tail:
            [
                ChartStage(shape =>
                {
                    shape.Type = "line";
                    shape.Label = "ORDER_DATE";
                    shape.Values = [new() { Id = "ir91", Col = "AMOUNT" }];
                }),
            ]), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(5, result.TotalRows);
        Assert.Equal(["ORDER_DATE", "ir91"], result.Columns.Select(c => c.Name));
        Assert.Null(result.Columns[1].FormatSource);
        Assert.Equal(
            [5000m, 7500m, 9000m, 6000m, 12000m],                    // label (date-text) ascending
            result.Rows.Select(r => Convert.ToDecimal(r["ir91"])));
    }

    [Fact]
    public async Task Raw_chart_uses_distinct_keys_when_label_and_value_are_the_same_column()
    {
        var result = await _executor.Query(Definition, Doc(tail:
        [
            ChartStage(shape =>
            {
                shape.Type = "line";
                shape.Label = "AMOUNT";
                shape.Values = [new() { Id = "ir91", Col = "AMOUNT" }];
            }),
        ]), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal(["AMOUNT", "ir91"], result.Columns.Select(c => c.Name));
        Assert.Null(result.Columns[1].FormatSource);
        Assert.All(result.Rows, row =>
            Assert.Equal(Convert.ToDecimal(row["AMOUNT"]), Convert.ToDecimal(row["ir91"])));
    }

    [Fact]
    public async Task Chart_aggregates_computed_value_by_computed_label()
    {
        var result = await _executor.Query(Definition, Doc(
            source: new StageLayer
            {
                Computed =
                [
                    new ComputedColumn { Id = "ir1", Label = "Size", Expr = "CASE WHEN AMOUNT >= 6000 THEN 'BIG' ELSE 'SMALL' END" },
                    new ComputedColumn { Id = "ir2", Label = "Doubled", Expr = "AMOUNT * 2" },
                ],
            },
            tail:
            [
                ChartStage(shape =>
                {
                    shape.Type = "bar";
                    shape.Label = "ir1";
                    shape.Values = [new() { Id = "ir91", Col = "ir2", Fn = AggregateFn.Sum }];
                }),
            ]), NoParams, TestContext.Current.CancellationToken);

        Assert.Equal("sum(Doubled)", result.Columns[1].Label);
        Assert.Null(result.Columns[1].FormatSource);
        Assert.Equal(["BIG", "SMALL"], result.Rows.Select(r => (string)r["ir1"]!));
        Assert.Equal([69000m, 25400m], result.Rows.Select(r => Convert.ToDecimal(r["ir91"])));
    }

    [Fact]
    public async Task Adding_a_chart_metric_preserves_the_existing_metric_heading_mask_and_sort()
    {
        var chart = ChartStage(s =>
        {
            s.Type = "bar"; s.Label = "STATUS";
            s.Values = [new() { Id = "ir5", Col = "AMOUNT", Fn = AggregateFn.Sum }];
        });
        chart.Composables!.AddRange([
            new() { Kind = "labels", Labels = new() { ["ir5"] = "Revenue" } },
            new() { Kind = "formats", Formats = new() { ["ir5"] = new() { Mask = "0.00" } } },
            new() { Kind = "sort", Sorts = [new() { Col = "ir5", Dir = SortDir.Desc }] },
        ]);
        var ct = TestContext.Current.CancellationToken;
        var state = Doc(tail: [chart]);
        var first = await _executor.Download(Definition, state, NoParams, ct: ct);
        chart.Composables[0].Values!.Insert(0, new() { Id = "ir6", Fn = AggregateFn.Count });
        var second = await _executor.Download(Definition, state, NoParams, ct: ct);
        Assert.Equal(["STATUS", "ir6", "ir5"], second.Columns.Select(c => c.Name));
        Assert.Equal("Revenue", second.Columns.Single(c => c.Name == "ir5").Label);
        Assert.Equal(first.Rows.Select(r => r["ir5"]), second.Rows.Select(r => r["ir5"]));
        Assert.Equal("26000.00", second.Rows[0]["ir5"]?.ToString());
        Assert.Equal("SHIPPED", second.Rows[0]["STATUS"]);
    }

    [Theory]
    [InlineData("scatter", "values")]
    [InlineData("bubble", "values")]
    [InlineData("kpi", "values")]
    [InlineData("scatter", "values[1].fn")]
    [InlineData("bubble", "values[1].fn")]
    [InlineData("kpi", "values[0].fn")]
    [InlineData("bubble", "values[2].col")]
    [InlineData("scatter", "label")]
    [InlineData("bubble", "series")]
    [InlineData("kpi", "label")]
    [InlineData("kpi", "series")]
    [InlineData("kpi", "labelAxisTitle")]
    [InlineData("kpi", "valueAxisTitle")]
    [InlineData("scatter", "bucket")]
    [InlineData("bubble", "weekStart")]
    [InlineData("scatter", "sort")]
    [InlineData("bubble", "stack")]
    [InlineData("scatter", "orientation")]
    [InlineData("kpi", "hole")]
    public async Task Point_and_KPI_shape_errors_report_the_invalid_field(string type, string field)
    {
        var table = ChartStage(s =>
        {
            s.Type = type;
            s.Values = [new() { Id = "ir5", Col = "AMOUNT" }, new() { Id = "ir7", Col = "ORDER_ID" }];
            if (type == "bubble") s.Values.Add(new() { Id = "ir8", Col = "AMOUNT" });
            if (type == "kpi") s.Values = [new() { Id = "ir5", Col = "AMOUNT", Fn = AggregateFn.Sum }];
            switch (field)
            {
                case "values": s.Values.RemoveAt(0); break;
                case "values[0].fn": s.Values[0].Fn = null; break;
                case "values[1].fn" when type == "scatter": s.Values[1].Fn = AggregateFn.Sum; break;
                case "values[1].fn": s.Label = "STATUS"; s.Values[0].Fn = s.Values[2].Fn = AggregateFn.Sum; break;
                case "values[2].col": s.Values[2].Col = "STATUS"; break;
                case "bucket": s.Bucket = "week"; break;
                case "weekStart": s.WeekStart = "monday"; break;
                case "sort": s.Sort = new() { By = "label" }; break;
                case "stack": s.Stack = "none"; break;
                case "hole": s.Hole = false; break;
                case "orientation": s.Orientation = "vertical"; break;
                case "labelAxisTitle": s.LabelAxisTitle = "X"; break;
                case "valueAxisTitle": s.ValueAxisTitle = "Y"; break;
                case "series": s.Series = "MISSING"; break;
                case "label": s.Label = type == "kpi" ? "STATUS" : "MISSING"; foreach (var metric in s.Values) metric.Fn = AggregateFn.Sum; break;
            }
        });
        var error = await Assert.ThrowsAsync<ReportValidationException>(() =>
            _executor.Query(Definition, Doc(tail: [table]), NoParams, TestContext.Current.CancellationToken));
        Assert.Contains(error.Errors, e => e.Path == "tables.chart1.composables[0]." + field);
    }

    [Fact]
    public async Task Unlabelled_points_count_rows_and_series_and_bubble_size_uses_its_id_after_selection()
    {
        var ct = TestContext.Current.CancellationToken;
        var def = Definition;
        var chart = ChartStage(s =>
        {
            s.Type = "bubble";
            s.Series = "status";
            s.Values = [new() { Id = "ir7", Col = "ir1" }, new() { Id = "ir2", Col = "ir1" }, new() { Id = "ir8", Col = "AMOUNT" }];
        });
        chart.Composables!.Add(new() { Kind = "select", Columns = ["ir8", "ir7", "status", "ir2"] });
        var state = Doc(source: new StageLayer { Computed = [new() { Id = "ir1", Expr = "0 - AMOUNT" }] }, tail: [chart]);
        var rows = await _executor.Query(def, state, NoParams, ct);
        Assert.Equal(10, rows.TotalRows);
        Assert.Equal(["ir8", "ir7", "STATUS", "ir2"], rows.Columns.Select(c => c.Name));
        Assert.All(rows.Rows, r => Assert.True(Convert.ToDecimal(r["ir7"]) < 0 && Convert.ToDecimal(r["ir2"]) < 0));
        def.MaxChartPoints = 9;
        var error = await Assert.ThrowsAsync<ReportValidationException>(() => _executor.Query(def, state, NoParams, ct));
        Assert.Contains(error.Errors, e => e.Message.Contains("10 points, more than the limit of 9"));
        def.MaxChartPoints = 10;
        def.MaxChartSeries = 3;
        error = await Assert.ThrowsAsync<ReportValidationException>(() => _executor.Query(def, state, NoParams, ct));
        Assert.Contains(error.Errors, e => e.Path.EndsWith(".series") && e.Message.Contains("4 series"));
        def.MaxChartSeries = 4;
        var shape = chart.Composables[0];
        shape.Values![2].Col = "ir1";
        foreach (var label in new string?[] { null, "CUSTOMER" })
        {
            shape.Label = label;
            if (label is not null)
            {
                chart.Composables[1].Columns!.Add(label);
                foreach (var metric in shape.Values) metric.Fn = AggregateFn.Sum;
            }
            error = await Assert.ThrowsAsync<ReportValidationException>(() => _executor.Query(def, state, NoParams, ct));
            Assert.Contains(error.Errors, e => e.Path.EndsWith(".values[2]") && e.Message == "bubble sizes must not be negative");
        }
    }

    [Fact]
    public async Task Numeric_series_compare_equal_widths_without_rounding_large_integers()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var connection = _db.CreateConnection("E2E");
        await connection.OpenAsync(ct);
        await using var command = connection.CreateCommand();
        command.CommandText = """
            CREATE TABLE chart_ints (LABEL TEXT, SERIES INTEGER);
            CREATE TABLE chart_reals (LABEL TEXT, SERIES REAL);
            INSERT INTO chart_ints VALUES ('A',1),('C',9007199254740992),('D',9007199254740993),('E',NULL),('F',1000000000000000128);
            INSERT INTO chart_reals VALUES ('B',1.0),('G',1000000000000000128);
            """;
        await command.ExecuteNonQueryAsync(ct);
        var def = Definition;
        def.Sql = "SELECT LABEL, SERIES FROM chart_ints UNION ALL SELECT LABEL, SERIES FROM chart_reals";
        var state = Doc(tail: [ChartStage(s =>
        {
            s.Type = "line"; s.Label = "LABEL"; s.Series = "SERIES"; s.Values = [new() { Id = "ir1", Fn = AggregateFn.Count }];
        })]);
        def.MaxChartSeries = 5;
        Assert.Equal(7, (await _executor.Query(def, state, NoParams, ct)).TotalRows);
        def.MaxChartSeries = 4;
        var error = await Assert.ThrowsAsync<ReportValidationException>(() => _executor.Query(def, state, NoParams, ct));
        Assert.Contains(error.Errors, e => e.Message.Contains("5 series"));
    }

    [Theory]
    [InlineData("many", "values")]
    [InlineData("pie metrics", "values")]
    [InlineData("pie series", "series")]
    [InlineData("combined", "series")]
    [InlineData("raw series", "values[0].fn")]
    [InlineData("raw multi", "values[1].fn")]
    [InlineData("same", "series")]
    [InlineData("unknown", "series")]
    [InlineData("other", "series")]
    [InlineData("bad stack", "stack")]
    [InlineData("line stack", "stack")]
    [InlineData("bar hole", "hole")]
    [InlineData("line orientation", "orientation")]
    [InlineData("pie label title", "labelAxisTitle")]
    [InlineData("pie value title", "valueAxisTitle")]
    [InlineData("multi value sort", "sort.by")]
    [InlineData("series value sort", "sort.by")]
    public async Task Chart_fields_report_their_authored_path(string scenario, string field)
    {
        var table = ChartStage(s =>
        {
            s.Type = "bar"; s.Label = "STATUS"; s.Values = [new() { Id = "ir1", Col = "AMOUNT", Fn = AggregateFn.Sum }];
            switch (scenario)
            {
                case "many": s.Values.AddRange(Enumerable.Range(2, 8).Select(i => new MetricRule { Id = $"ir{i}", Fn = AggregateFn.Count })); break;
                case "pie metrics": s.Type = "pie"; s.Values.Add(new() { Id = "ir2", Fn = AggregateFn.Count }); break;
                case "pie series": s.Type = "pie"; s.Series = "CUSTOMER"; break;
                case "combined": s.Series = "CUSTOMER"; s.Values.Add(new() { Id = "ir2", Fn = AggregateFn.Count }); break;
                case "raw series": s.Series = "CUSTOMER"; s.Values[0].Fn = null; break;
                case "raw multi": s.Values.Add(new() { Id = "ir2", Col = "AMOUNT" }); break;
                case "same": s.Series = "status"; break;
                case "unknown": s.Series = "MISSING"; break;
                case "other": s.Series = "RAW"; break;
                case "bad stack": s.Stack = "percent"; break;
                case "line stack": s.Type = "line"; s.Stack = "none"; break;
                case "bar hole": s.Hole = false; break;
                case "line orientation": s.Type = "line"; s.Orientation = "horizontal"; break;
                case "pie label title": s.Type = "pie"; s.LabelAxisTitle = "Category"; break;
                case "pie value title": s.Type = "pie"; s.ValueAxisTitle = "Amounts"; break;
                case "multi value sort": s.Sort = new() { By = "value" }; s.Values.Add(new() { Id = "ir2", Fn = AggregateFn.Count }); break;
                case "series value sort": s.Sort = new() { By = "value" }; s.Series = "CUSTOMER"; break;
            }
        });
        var def = Definition;
        if (scenario == "other") def.Sql = "SELECT STATUS, AMOUNT, RAW FROM ORDERS CROSS JOIN BINARY_DATA";
        var error = await Assert.ThrowsAsync<ReportValidationException>(() =>
            _executor.Query(def, Doc(tail: [table]), NoParams, TestContext.Current.CancellationToken));
        Assert.Contains(error.Errors, e => e.Path == "tables.chart1.composables[0]." + field);
    }

    [Fact]
    public async Task Chart_series_limits_count_pairs_then_distinct_values_and_stacks_check_each_metric()
    {
        var def = Definition;
        var chart = ChartStage(s =>
        {
            s.Type = "bar"; s.Label = "STATUS"; s.Series = "CUSTOMER";
            s.Values = [new() { Id = "ir1", Fn = AggregateFn.Count }];
        });
        var state = Doc(source: new StageLayer { Computed = [new() { Id = "ir3", Expr = "0 - AMOUNT" }] }, tail: [chart]);
        var ct = TestContext.Current.CancellationToken;
        def.MaxChartPoints = 8;
        var error = await Assert.ThrowsAsync<ReportValidationException>(() => _executor.Query(def, state, NoParams, ct));
        Assert.Contains(error.Errors, e => e.Message.Contains("9 points (label × series), more than the limit of 8"));
        def.MaxChartPoints = 9;
        def.MaxChartSeries = 8;
        error = await Assert.ThrowsAsync<ReportValidationException>(() => _executor.Query(def, state, NoParams, ct));
        Assert.Contains(error.Errors, e => e.Path.EndsWith(".series") && e.Message.Contains("9 series"));
        def.MaxChartSeries = 9;
        Assert.Equal(9, (await _executor.Query(def, state, NoParams, ct)).TotalRows);
        var shape = chart.Composables![0];
        shape.Series = null; shape.Stack = "stacked"; shape.Values!.Add(new() { Id = "ir2", Col = "ir3", Fn = AggregateFn.Sum });
        error = await Assert.ThrowsAsync<ReportValidationException>(() => _executor.Query(def, state, NoParams, ct));
        Assert.Contains(error.Errors, e => e.Path.EndsWith(".values[1]") && e.Message == "stacked charts require non-negative values");
    }

    [Fact]
    public async Task Chart_point_limit_is_a_precise_validation_error()
    {
        var def = Definition;
        def.MaxChartPoints = 3;

        var ex = await Assert.ThrowsAsync<ReportValidationException>(() =>
            _executor.Query(def, Doc(tail:
            [
                ChartStage(shape =>
                {
                    shape.Type = "pie";
                    shape.Label = "CUSTOMER";
                    shape.Values = [new() { Id = "ir91", Fn = AggregateFn.Count }];
                }),
            ]), NoParams, TestContext.Current.CancellationToken));                                          // 9 distinct customers > 3

        Assert.Contains(ex.Errors, e => e.Path == "tables.chart1.composables[0]" && e.Message.Contains("3 points"));
    }

    [Fact]
    public async Task Downstream_chart_filter_runs_before_the_terminal_point_cap()
    {
        var def = Definition;
        def.MaxChartPoints = 3;
        var chart = ChartStage(shape =>
        {
            shape.Type = "bar";
            shape.Label = "CUSTOMER";
            shape.Values = [new() { Id = "ir91", Fn = AggregateFn.Count }];
        });
        chart.Composables!.Add(new TableComposable
        {
            Kind = "filter",
            // Wayne sorts after the old maxPoints+1 source window, so this also proves
            // the shaped SQL was not truncated before the downstream predicate ran.
            Filters = [Filter("CUSTOMER = 'Wayne Ent'")],
        });

        var result = await _executor.Query(def, Doc(tail: [chart]), NoParams, TestContext.Current.CancellationToken);

        var row = Assert.Single(result.Rows);
        Assert.Equal("Wayne Ent", row["CUSTOMER"]);
        Assert.Equal(1L, Convert.ToInt64(row["ir91"]));
        Assert.Equal(1, result.TotalRows);
    }

    [Fact]
    public async Task Chart_silently_leaves_source_sorts_inactive()
    {
        var result = await _executor.Query(Definition, Doc(
            source: new StageLayer { Sorts = [new SortRule { Col = "AMOUNT", Dir = SortDir.Desc }] },
            tail:
            [
                ChartStage(shape =>
                {
                    shape.Type = "bar";
                    shape.Label = "STATUS";
                    shape.Values = [new() { Id = "ir91", Fn = AggregateFn.Count }];
                }),
            ]), NoParams, TestContext.Current.CancellationToken);

        Assert.Empty(result.Ignored);
        Assert.Equal(
            ["CANCELLED", "NEW", "PENDING", "SHIPPED"],              // chart's own label sort, not the grid sort
            result.Rows.Select(r => (string)r["STATUS"]!));
    }

    [Fact]
    public async Task Export_chart_view_exports_the_charted_points()
    {
        var chart = ChartStage(shape =>
        {
            shape.Type = "bar";
            shape.Label = "STATUS";
            shape.Values = [new() { Id = "ir91", Col = "AMOUNT", Fn = AggregateFn.Sum }];
        });
        chart.Composables!.AddRange(Composables(new StageLayer
        {
            Computed = [new ComputedColumn { Id = "ir2", Label = "Chart URL", Expr = "'/chart'" }],
            Columns = ["STATUS", "ir91"],
            Labels = new() { ["ir91"] = "Chart revenue" },
            Formats = new()
            {
                ["ir91"] = new ColumnFormat
                {
                    DisplayAs = "link",
                    UrlColumn = "ir2",
                    TextColumn = "ir91",
                    Mask = "$#,##0.00",
                },
            },
        }));
        var state = Doc(tail: [chart]);

        var query = await _executor.Query(Definition, state, NoParams, TestContext.Current.CancellationToken);
        Assert.Equal(["Status", "sum(Amount)"], query.Columns.Select(column => column.Label));
        Assert.Equal(
            "sum(Amount)",
            query.Document!.Tables![state.ActiveTable!].Schema!
                .Single(column => column.Name == "ir91").Label);

        var export = await _executor.Download(Definition, state, NoParams, ct: TestContext.Current.CancellationToken);

        Assert.False(export.Truncated);
        Assert.Equal(["STATUS", "ir91"], export.Columns.Select(c => c.Name));
        Assert.Equal(["Status", "Chart revenue"], export.Columns.Select(c => c.Label));
        Assert.Equal(4, export.Rows.Count);
        Assert.Equal("$6,000.00", Convert.ToString(export.Rows[0]["ir91"]));
        Assert.All(export.Rows, row => Assert.Equal(["STATUS", "ir91"], row.Keys));
    }

    [Fact]
    public async Task Highlight_on_computed_column_cell()
    {
        var result = await _executor.Query(Definition, Doc(source: new StageLayer
        {
            Computed = [new ComputedColumn { Id = "ir1", Expr = "AMOUNT * 2" }],
            Sorts = [new SortRule { Col = "AMOUNT", Dir = SortDir.Desc }],
            Highlights =
            [
                new HighlightRule { Id = "h1", Scope = "cell", Col = "ir1", Expr = "ir1 > 20000", Style = new HighlightStyle { Bg = "#fef3c7" } },
            ],
        }), NoParams, TestContext.Current.CancellationToken);

        var hit = Assert.Single(result.Highlights);
        Assert.Equal((0, "h1", "ir1"), (hit.Row, hit.Id, hit.Col));   // only Stark: 24000
    }
}

public sealed class SqliteE2EFixture : IReportConnectionFactory, IDisposable
{
    private readonly string _connectionString =
        $"Data Source=ir-e2e-{Guid.NewGuid():n};Mode=Memory;Cache=Shared";
    private readonly SqliteConnection _keepAlive;

    public SqliteE2EFixture()
    {
        _keepAlive = new SqliteConnection(_connectionString);
        _keepAlive.Open();

        using var cmd = _keepAlive.CreateCommand();
        cmd.CommandText = """
            CREATE TABLE ORDERS (
                ORDER_ID INTEGER PRIMARY KEY,
                CUSTOMER TEXT NOT NULL,
                STATUS   TEXT NOT NULL,
                AMOUNT   NUMERIC NOT NULL,
                NOTES    TEXT NULL,
                ORDER_DATE TEXT NOT NULL
            );
            CREATE TABLE BINARY_DATA (RAW BLOB);
            INSERT INTO ORDERS (CUSTOMER, STATUS, AMOUNT, NOTES, ORDER_DATE) VALUES
                ('Acme Corp',   'SHIPPED',   9000, 'rush',       '2025-11-03'),
                ('Globex',      'SHIPPED',   7500, NULL,         '2025-07-21'),
                ('Initech',     'SHIPPED',   5000, '',           '2025-03-09'),
                ('Acme Corp',   'SHIPPED',   3000, 'fragile',    '2025-12-30'),
                ('Hooli',       'SHIPPED',   1500, NULL,         '2025-05-14'),
                ('acme llc',    'PENDING',   2000, 'call first', '2026-02-16'),
                ('Umbrella',    'PENDING',    800, NULL,         '2026-02-08'),
                ('Stark Ind',   'PENDING',  12000, 'insured',    '2026-06-27'),
                ('Wayne Ent',   'NEW',        400, 'standard',   '2026-04-01'),
                ('Tyrell Corp', 'CANCELLED', 6000, 'refunded',   '2026-02-19');
            """;
        cmd.ExecuteNonQuery();
    }

    public DbConnection CreateConnection(string name) => new SqliteConnection(_connectionString);

    public void Dispose() => _keepAlive.Dispose();
}
