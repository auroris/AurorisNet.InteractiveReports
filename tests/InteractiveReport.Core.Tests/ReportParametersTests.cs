using System.Data;
using System.Text.Json;
using InteractiveReport.Core.Execution;
using InteractiveReport.Core.Model;
using InteractiveReport.Core.Schema;
using InteractiveReport.Core.Validation;

namespace InteractiveReport.Core.Tests;

public sealed class ReportParametersTests(SqliteE2EFixture database) : IClassFixture<SqliteE2EFixture>
{
    private static readonly DateTimeOffset Now = new(2025, 1, 1, 3, 0, 0, TimeSpan.Zero);
    private static readonly Dictionary<string, object?> Context = [];
    private static JsonElement Json(string raw) => JsonSerializer.Deserialize<JsonElement>(raw);
    private static ReportParameterSpec Spec(ReportParameterType type, string? rawDefault = null) =>
        new() { Type = type, Label = type.ToString(), Default = rawDefault is null ? null : Json(rawDefault) };
    private static ReportDefinition Definition() => new()
    {
        Name = "reader-parameters", Connection = "sqlite", Sql = "SELECT ORDER_ID FROM ORDERS",
        Dialect = ReportDialect.Sqlite, TimeZone = "America/Edmonton", Parameters = [],
    };

    [Theory]
    [InlineData("_unit", "invalid parameter name")]
    [InlineData("9unit", "invalid parameter name")]
    [InlineData("a123456789012345678901234567890", "invalid parameter name")]
    [InlineData("asOF", "conflicts with another binding")]
    [InlineData("Tenant", "conflicts with another binding")]
    [InlineData("Periodstart", "conflicts with another binding")]
    [InlineData("period", "conflicts with another binding")]
    [InlineData("periodStartSeconds", "conflicts with another binding")]
    [InlineData("PERIODENDSECONDS", "conflicts with another binding")]
    [InlineData("asOfSeconds", "conflicts with another binding")]
    public void Rejects_invalid_and_colliding_names(string name, string reason)
    {
        var def = Definition();
        def.ContextParams = new() { ["tenant"] = new() { Claim = "tenant" } };
        def.Parameters!["Period"] = Spec(ReportParameterType.Period);
        def.Parameters[name] = Spec(ReportParameterType.Text);
        var error = Assert.Throws<InvalidOperationException>(() => ReportParameters.ValidateDefinition(def));
        Assert.Contains("parameters." + name, error.Message);
        Assert.Contains(reason, error.Message);
    }

    [Fact]
    public void A_context_parameter_named_asOfSeconds_conflicts_with_reader_parameters()
    {
        var def = Definition();
        def.ContextParams = new() { ["ASOFSECONDS"] = new() { Claim = "tenant" } };
        ReportParameters.ValidateDefinition(def);
        def.Parameters!["p"] = Spec(ReportParameterType.Text);
        var error = Assert.Throws<InvalidOperationException>(() => ReportParameters.ValidateDefinition(def));
        Assert.Contains("parameters.asOfSeconds: parameter name conflicts with another binding", error.Message);
    }

    [Fact]
    public void Checks_definition_size_zone_and_required_metadata()
    {
        var def = Definition();
        def.Parameters = Enumerable.Range(0, 21).ToDictionary(i => "p" + i, _ => Spec(ReportParameterType.Number));
        Assert.Contains("at most 20", Assert.Throws<InvalidOperationException>(() => ReportParameters.ValidateDefinition(def)).Message);
        def.Parameters.Remove("p20");
        ReportParameters.ValidateDefinition(def);
        def.TimeZone = "missing/zone";
        Assert.Contains("timeZone", Assert.Throws<InvalidOperationException>(() => ReportParameters.ValidateDefinition(def)).Message);
        def.TimeZone = "UTC";
        var spec = def.Parameters["p0"];
        spec.Type = null;
        Assert.Contains("parameters.p0.type", Assert.Throws<InvalidOperationException>(() => ReportParameters.ValidateDefinition(def)).Message);
        spec.Type = ReportParameterType.Number;
        spec.Label = new string('x', 101);
        Assert.Contains("parameters.p0.label", Assert.Throws<InvalidOperationException>(() => ReportParameters.ValidateDefinition(def)).Message);
    }

    [Theory]
    [InlineData(ReportParameterType.Number, "\"1\"")]
    [InlineData(ReportParameterType.Number, "79228162514264337593543950335.1")]
    [InlineData(ReportParameterType.Date, "\"tomorrow\"")]
    [InlineData(ReportParameterType.Date, "\"2023-02-29\"")]
    [InlineData(ReportParameterType.Period, "\"thisWeek\"")]
    [InlineData(ReportParameterType.Text, "true")]
    public void Checks_typed_defaults(ReportParameterType type, string raw)
    {
        var def = Definition();
        def.Parameters!["p"] = Spec(type, raw);
        Assert.Contains("parameters.p.default", Assert.Throws<InvalidOperationException>(() => ReportParameters.ValidateDefinition(def)).Message);
    }

    [Fact]
    public void Checks_choice_shape_uniqueness_and_default_membership()
    {
        var def = Definition();
        var spec = def.Parameters!["p"] = Spec(ReportParameterType.Number);
        spec.Choices = [];
        void Invalid(string expected) => Assert.Contains("parameters.p." + expected,
            Assert.Throws<InvalidOperationException>(() => ReportParameters.ValidateDefinition(def)).Message);
        Invalid("choices: choices require a text parameter");
        spec.Type = ReportParameterType.Text;
        Invalid("choices: choices must contain");
        spec.Choices = [new() { Value = "", Label = "No" }];
        Invalid("choices[0].value");
        spec.Choices = [new() { Value = "X" }];
        Invalid("choices[0].label");
        spec.Choices = [new() { Value = "X", Label = "One" }, new() { Value = "X", Label = "Two" }];
        Invalid("choices[1].value");
        spec.Choices.RemoveAt(1);
        spec.Default = Json("\"x\"");
        Invalid("default: default must be one of");
        spec.Default = Json("\" X \"");
        ReportParameters.ValidateDefinition(def);
    }

    [Fact]
    public void Checks_explicit_default_state_without_requiring_missing_values()
    {
        var def = Definition();
        def.Parameters = null;
        def.DefaultState = new() { Parameters = new() { ["other"] = Json("1") } };
        Assert.Contains("parameters.other", Assert.Throws<InvalidOperationException>(() => ReportParameters.ValidateDefinition(def)).Message);
        def.DefaultState = new() { AsOf = "2026-01-01" };
        Assert.Contains("asOf", Assert.Throws<InvalidOperationException>(() => ReportParameters.ValidateDefinition(def)).Message);
        def.DefaultState = new();
        def.Parameters = new() { ["service"] = new() { Type = ReportParameterType.Text, Label = "Service", Required = true } };
        ReportParameters.ValidateDefinition(def);
        var error = Assert.Throws<ReportValidationException>(() => ReportParameters.Resolve(def, new(), Now));
        Assert.Equal("parameters.service", Assert.Single(error.Errors).Path);
    }

    [Theory]
    [InlineData(ReportParameterType.Text, "42", "parameters.p")]
    [InlineData(ReportParameterType.Number, "\"12\"", "parameters.p")]
    [InlineData(ReportParameterType.Number, "-79228162514264337593543950335.01", "parameters.p")]
    [InlineData(ReportParameterType.Number, "1e29", "parameters.p")]
    [InlineData(ReportParameterType.Date, "\"1900-02-29\"", "parameters.p")]
    [InlineData(ReportParameterType.Date, "\"2024-1-1\"", "parameters.p")]
    [InlineData(ReportParameterType.Date, "\"0000-01-01\"", "parameters.p")]
    [InlineData(ReportParameterType.Period, "\"thisMonth\"", "parameters.p")]
    [InlineData(ReportParameterType.Period, "{\"to\":\"2025-01-01\"}", "parameters.p.from")]
    [InlineData(ReportParameterType.Period, "{\"from\":\"2025-01-01\",\"to\":null}", "parameters.p.to")]
    [InlineData(ReportParameterType.Period, "{\"from\":\"2025-01-01\",\"to\":\"2024-12-31\"}", "parameters.p.to")]
    [InlineData(ReportParameterType.Period, "{\"from\":1,\"to\":\"2026-01-01\"}", "parameters.p.from")]
    [InlineData(ReportParameterType.Period, "{\"until\":\"2026-01-01\"}", "parameters.p.until")]
    public void Invalid_submitted_values_identify_the_member(ReportParameterType type, string raw, string path)
    {
        var def = Definition();
        def.Parameters!["p"] = Spec(type);
        var doc = new ReportState { Parameters = new() { ["p"] = Json(raw) } };
        var error = Assert.Throws<ReportValidationException>(() => ReportParameters.Resolve(def, doc, Now));
        Assert.Equal(path, Assert.Single(error.Errors).Path);
    }

    [Fact]
    public void Validates_text_length_choices_duplicate_keys_and_required_clears()
    {
        var def = Definition();
        var spec = def.Parameters!["service"] = Spec(ReportParameterType.Text, "\"A\"");
        spec.Required = true;
        spec.Choices = [new() { Value = "A", Label = "Alpha" }];
        void Reject(Dictionary<string, JsonElement> values, string path, string reason)
        {
            var ex = Assert.Throws<ReportValidationException>(() => ReportParameters.Resolve(def, new() { Parameters = values }, Now));
            Assert.Contains(ex.Errors, error => error.Path == path && error.Message.Contains(reason, StringComparison.Ordinal));
        }
        Reject(new() { ["unknown"] = Json("1") }, "parameters.unknown", "unknown");
        Reject(new() { ["service"] = Json("\"A\""), ["Service"] = Json("\"A\"") }, "parameters.Service", "duplicated");
        Reject(new() { ["service"] = Json("\"a\"") }, "parameters.service", "choices");
        Reject(new() { ["service"] = Json("null") }, "parameters.service", "required");
        Reject(new() { ["service"] = Json("\"  \"") }, "parameters.service", "required");
        Reject(new() { ["service"] = JsonSerializer.SerializeToElement(new string('a', 201)) }, "parameters.service", "200");
        var cleared = new ReportState { Parameters = new() { ["SERVICE"] = Json("null") } };
        spec.Required = false;
        ReportParameters.Resolve(def, cleared, Now);
        Assert.Equal(JsonValueKind.Null, cleared.Parameters!["service"].ValueKind);
    }

    [Theory]
    [InlineData("thisMonth", "2024-12-01", "2024-12-31")]
    [InlineData("lastMonth", "2024-11-01", "2024-11-30")]
    [InlineData("lastQuarter", "2024-07-01", "2024-09-30")]
    public void Metadata_and_execution_resolve_relative_dates_in_report_zone(string token, string from, string to)
    {
        var def = Definition();
        def.Parameters!["p"] = Spec(ReportParameterType.Period, JsonSerializer.Serialize(token));
        def.Parameters["on"] = Spec(ReportParameterType.Date, "\"today\"");
        var (parameters, zone, today) = ReportParameters.Describe(def, Now);
        Assert.Equal(["p", "on"], parameters.Select(p => p.Name));
        Assert.Equal(("America/Edmonton", "2024-12-31"), (zone, today));
        var doc = new ReportState { AsOf = "2019-01-01T00:00:00.0000001Z" };
        ReportParameters.Resolve(def, doc, Now);
        var period = doc.Parameters!["p"];
        Assert.Equal((from, to), (period.GetProperty("from").GetString(), period.GetProperty("to").GetString()));
        Assert.Equal(period.GetRawText(), parameters[0].Default!.Value.GetRawText());
        Assert.Equal(today, doc.Parameters["on"].GetString());
        Assert.Equal("2019-01-01T00:00:00.0000001Z", doc.AsOf);
        Assert.Equal("2025-01-01", ReportParameters.Describe(def, Now.AddDays(1)).Today);
    }

    [Theory]
    // January to March: the last quarter is the previous year's fourth.
    [InlineData("2025-01-15T19:00:00Z", "lastQuarter", "2024-10-01", "2024-12-31")]
    [InlineData("2025-02-10T19:00:00Z", "lastQuarter", "2024-10-01", "2024-12-31")]
    [InlineData("2025-03-31T19:00:00Z", "lastQuarter", "2024-10-01", "2024-12-31")]
    [InlineData("2025-04-01T19:00:00Z", "lastQuarter", "2025-01-01", "2025-03-31")]
    [InlineData("2025-12-31T19:00:00Z", "lastQuarter", "2025-07-01", "2025-09-30")]
    [InlineData("2025-01-15T19:00:00Z", "lastMonth", "2024-12-01", "2024-12-31")]
    // A leap-year February ends on the 29th, the next year's on the 28th.
    [InlineData("2024-03-31T19:00:00Z", "lastMonth", "2024-02-01", "2024-02-29")]
    [InlineData("2025-03-31T19:00:00Z", "lastMonth", "2025-02-01", "2025-02-28")]
    [InlineData("2024-02-10T19:00:00Z", "thisMonth", "2024-02-01", "2024-02-29")]
    public void Relative_periods_cross_year_ends_and_leap_days(string now, string token, string from, string to)
    {
        var def = Definition();
        def.Parameters!["p"] = Spec(ReportParameterType.Period, JsonSerializer.Serialize(token));
        var doc = new ReportState();

        ReportParameters.Resolve(def, doc, DateTimeOffset.Parse(now, System.Globalization.CultureInfo.InvariantCulture));

        var period = doc.Parameters!["p"];
        Assert.Equal((from, to), (period.GetProperty("from").GetString(), period.GetProperty("to").GetString()));
    }

    [Theory]
    [InlineData("2025-02-29T00:00:00Z")]
    [InlineData("2024-01-01T00:00:00+00:00")]
    [InlineData("2024-01-01T00:00:00.Z")]
    [InlineData("2024-01-01T00:00:00.12345678Z")]
    public void Rejects_invalid_cutoff(string raw)
    {
        var error = Assert.Throws<ReportValidationException>(() => ReportParameters.Resolve(Definition(), new() { AsOf = raw }, Now));
        Assert.Equal("asOf", Assert.Single(error.Errors).Path);
    }

    [Theory]
    [InlineData("America/Santiago", "2024-09-08", "2024-09-08T04:00:00Z", "2024-09-09T03:00:00Z")]
    [InlineData("America/New_York", "2024-11-03", "2024-11-03T04:00:00Z", "2024-11-04T05:00:00Z")]
    [InlineData("Asia/Tokyo", "0001-01-01", "0001-01-01T00:00:00Z", null)]
    [InlineData("America/New_York", "9999-12-31", null, "2025-01-01T03:00:00Z")]
    public void Binds_zone_midnights_and_clips_end_to_cutoff(string zone, string day, string? start, string? end)
    {
        var def = Definition();
        def.TimeZone = zone;
        def.Sql = "SELECT :pStart, :pEnd, :pFrom, :pTo, :asOf";
        def.Parameters!["p"] = Spec(ReportParameterType.Period);
        var doc = new ReportState { Parameters = new() { ["p"] = JsonSerializer.SerializeToElement(new { from = day, to = day }) },
            AsOf = "2099-01-01T00:00:00Z" };
        var (_, binds) = ReportParameters.Bind(def, doc, Now, Context);
        object? Value(string name, DbType type)
        {
            var bound = Assert.IsType<ReportParameters.BoundValue>(binds[name]);
            Assert.Equal(type, bound.Type);
            return bound.Value;
        }
        Assert.Equal(Now, Value("asOf", DbType.DateTimeOffset));
        Assert.Equal("2025-01-01T03:00:00.000Z", doc.AsOf);
        Assert.Equal(DateTimeKind.Unspecified, Assert.IsType<DateTime>(Value("pFrom", DbType.Date)).Kind);
        Assert.Equal(Value("pFrom", DbType.Date), Value("pTo", DbType.Date));
        if (start is not null) Assert.Equal(DateTimeOffset.Parse(start), Value("pStart", DbType.DateTimeOffset));
        if (end is not null) Assert.Equal(DateTimeOffset.Parse(end), Value("pEnd", DbType.DateTimeOffset));
    }

    [Fact]
    public void Binds_seconds_as_null_without_a_period_and_caps_the_end_like_periodEnd()
    {
        var def = Definition();
        def.Sql = "SELECT :periodStart, :periodEnd, :periodStartSeconds, :periodEndSeconds, :periodEndMs, :asOf, :asOfSeconds";
        def.Parameters!["period"] = Spec(ReportParameterType.Period);
        var (_, empty) = ReportParameters.Bind(def, new(), Now, Context);
        Assert.Equal(new ReportParameters.BoundValue(DbType.Int64, null), empty["periodStartSeconds"]);
        Assert.Equal(new ReportParameters.BoundValue(DbType.Int64, null), empty["periodEndSeconds"]);
        Assert.Equal(new ReportParameters.BoundValue(DbType.Int64, 1735700400L), empty["asOfSeconds"]);

        def.TimeZone = "America/Edmonton";
        var doc = new ReportState { Parameters = new() { ["period"] = Json("""{"from":"2024-11-03","to":"2024-11-04"}""") },
            AsOf = "2024-11-04T06:59:59.999Z" };
        var (_, capped) = ReportParameters.Bind(def, doc, Now, Context);
        object? Value(string name) => Assert.IsType<ReportParameters.BoundValue>(capped[name]).Value;
        Assert.Equal(DateTimeOffset.Parse("2024-11-04T06:59:59.999Z"), Value("periodEnd"));
        Assert.Equal(1730613600L, Value("periodStartSeconds"));
        Assert.Equal(1730703599L, Value("periodEndSeconds"));
        Assert.Equal(((DateTimeOffset)Value("periodEnd")!).ToUnixTimeMilliseconds(), Value("periodEndMs"));
        Assert.Equal(1730703599L, Value("asOfSeconds"));
        Assert.Equal(((DateTimeOffset)Value("periodEnd")!).ToUnixTimeSeconds(), Value("periodEndSeconds"));
    }

    [Fact]
    public void A_parameterless_report_normalizes_only_an_explicit_cutoff()
    {
        var def = Definition();
        var doc = new ReportState();
        ReportParameters.Resolve(def, doc, Now);
        Assert.Null(doc.AsOf);
        Assert.Null(doc.Parameters);
        doc.AsOf = "2099-03-01T00:00:00Z";
        ReportParameters.Resolve(def, doc, Now);
        Assert.Equal("2025-01-01T03:00:00.000Z", doc.AsOf);
        Assert.Null(doc.Parameters);
    }

    [Fact]
    public void Bind_scans_only_executable_placeholders_and_keeps_trusted_values()
    {
        var def = Definition();
        def.Sql = """
            SELECT :p0, :P0, x::pEnd, @@pFrom, :pStart, ':pTo', q'[:pEnd]', $$:pFrom$$,
                   ":pTo", [@pFrom], :pStartOther, :tenant FROM example /* :pTo */ -- @asOf
            """;
        def.Parameters!["p0"] = Spec(ReportParameterType.Number, "7.5");
        def.Parameters["p"] = Spec(ReportParameterType.Period);
        var (bound, values) = ReportParameters.Bind(def, new(), Now, new Dictionary<string, object?> { ["tenant"] = "T" });
        Assert.Equal(["tenant", "ir_prm_0", "pStart"], values.Keys);
        Assert.Equal("T", values["tenant"]);
        Assert.Equal(new ReportParameters.BoundValue(DbType.Decimal, 7.5m), values["ir_prm_0"]);
        Assert.Equal(new ReportParameters.BoundValue(DbType.DateTimeOffset, null), values["pStart"]);
        Assert.Contains(":ir_prm_0, :ir_prm_0", bound.Sql);
        Assert.EndsWith("-- @asOf", bound.Sql, StringComparison.Ordinal);
        Assert.Contains(":p0, :P0", def.Sql);
    }

    [Fact]
    public void Postgres_binds_parameters_in_array_constructors_and_subscripts()
    {
        var def = Definition();
        def.Dialect = ReportDialect.Postgres;
        def.Sql = "SELECT (ARRAY[@p0, '@literal'])[@slot::integer] AS item";
        def.Parameters!["p0"] = Spec(ReportParameterType.Text, "\"first\"");
        def.Parameters["literal"] = Spec(ReportParameterType.Text);
        def.Parameters["slot"] = Spec(ReportParameterType.Number, "1");

        var (bound, binds) = ReportParameters.Bind(def, new(), Now, Context);

        Assert.Equal("SELECT (ARRAY[@ir_prm_0, '@literal'])[@slot::integer] AS item", bound.Sql);
        Assert.Equal(["ir_prm_0", "slot"], binds.Keys);
    }

    [Fact]
    public void Reader_names_do_not_capture_a_generated_row_restriction_binding()
    {
        var def = Definition();
        def.Sql = "SELECT ORDER_ID FROM ORDERS WHERE {{RowRestriction}}";
        def.Parameters!["ir_row_0"] = Spec(ReportParameterType.Number, "13");
        var restricted = ReportSqlTemplate.Bind(def, "ORDER_ID = ?", [4], Context);
        var (bound, binds) = ReportParameters.Bind(restricted.Definition, new(), Now, restricted.Parameters);
        Assert.Equal(4, Assert.Single(binds).Value);
        Assert.Contains("ORDER_ID = @ir_row_1", bound.Sql);
        Assert.True(bound.RestrictsRowsPerCaller);
    }

    [Theory]
    [InlineData(ReportDialect.Oracle)]
    [InlineData(ReportDialect.Oracle11g)]
    public void Oracle_uses_short_bind_names_for_keywords_and_long_expanded_period_names(ReportDialect dialect)
    {
        var def = Definition();
        def.Dialect = dialect;
        var name = new string('a', 30);
        def.Parameters!["select"] = Spec(ReportParameterType.Date);
        def.Parameters[name] = Spec(ReportParameterType.Period);
        def.Sql = $"SELECT :select, :{name}Start, :SELECT FROM DUAL";
        var (bound, binds) = ReportParameters.Bind(def, new(), Now, Context);
        Assert.Equal("SELECT :ir_prm_0, :ir_prm_1, :ir_prm_0 FROM DUAL", bound.Sql);
        Assert.Equal(["ir_prm_0", "ir_prm_1"], binds.Keys);
    }

    [Fact]
    public async Task Sqlite_binds_large_integer_parameters_without_rounding_to_a_different_row()
    {
        var def = Definition();
        def.Sql = """
            SELECT id, typeof(@small) AS small_type, typeof(@fraction) AS fraction_type FROM (
                SELECT 9007199254740992 AS id UNION ALL SELECT 9007199254740993
            ) AS candidates WHERE id = @chosen
            """;
        def.Parameters!["chosen"] = Spec(ReportParameterType.Number);
        def.Parameters["small"] = Spec(ReportParameterType.Number, "1.0");
        def.Parameters["fraction"] = Spec(ReportParameterType.Number, "1.5");
        var state = new ReportState { Parameters = new() { ["chosen"] = Json("9007199254740993") } };
        var executor = new ReportExecutor(database, new SchemaCache(), timeProvider: new FrozenClock(Now));

        var result = await executor.Query(def, state, Context, TestContext.Current.CancellationToken);

        var row = Assert.Single(result.Rows);
        Assert.Equal(9007199254740993L, row["id"]);
        Assert.Equal("integer", row["small_type"]);
        Assert.Equal("real", row["fraction_type"]);
    }

    [Fact]
    public async Task Sqlite_selects_period_bounds_and_cutoff_as_integer_seconds()
    {
        var def = Definition();
        def.Sql = """
            SELECT @periodFrom AS from_day, @periodStartSeconds AS start_seconds, @periodEndSeconds AS end_seconds, @asOfSeconds AS as_of_seconds,
                typeof(@asOfSeconds) AS storage, (@periodEndSeconds - @periodStartSeconds) / 3600 AS hours
            """;
        def.Parameters!["period"] = Spec(ReportParameterType.Period);
        var state = new ReportState { Parameters = new() { ["period"] = Json("""{"from":"2024-11-03","to":"2024-11-03"}""") },
            AsOf = "2024-11-05T00:00:00Z" };
        var executor = new ReportExecutor(database, new SchemaCache(), timeProvider: new FrozenClock(Now));

        var result = await executor.Query(def, state, Context, TestContext.Current.CancellationToken);

        var row = Assert.Single(result.Rows);
        Assert.Equal("2024-11-03", row["from_day"]);
        Assert.Equal(1730613600L, row["start_seconds"]);
        Assert.Equal(1730703600L, row["end_seconds"]);
        Assert.Equal(1730764800L, row["as_of_seconds"]);
        Assert.Equal("integer", row["storage"]);
        Assert.Equal(25L, row["hours"]);
    }

    [Fact]
    public async Task Sqlite_checks_stored_instants_with_independent_discovery_and_composer_bindings()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var connection = database.CreateConnection("sqlite");
        await connection.OpenAsync(ct);
        await using var cmd = connection.CreateCommand();
        cmd.CommandText = "CREATE TABLE parameter_history (id INTEGER, occurred DATETIME)";
        await cmd.ExecuteNonQueryAsync(ct);
        cmd.CommandText = "INSERT INTO parameter_history VALUES (@id, @occurred)";
        var id = cmd.CreateParameter();
        id.ParameterName = "id";
        cmd.Parameters.Add(id);
        var occurred = cmd.CreateParameter();
        occurred.ParameterName = "occurred";
        cmd.Parameters.Add(occurred);
        var cutoff = new DateTime(2024, 11, 3, 8, 0, 0, DateTimeKind.Utc);
        foreach (var (n, instant) in new[] { (3, cutoff.AddTicks(-1)), (4, cutoff), (5, cutoff.AddTicks(1)) })
        {
            id.Value = n;
            occurred.Value = instant;
            await cmd.ExecuteNonQueryAsync(ct);
        }

        var def = Definition();
        def.TimeZone = "America/New_York";
        def.Sql = "SELECT id, occurred FROM parameter_history WHERE occurred >= @pStart AND occurred < @pEnd AND id >= @P0 AND id >= @p0";
        def.Parameters!["p"] = Spec(ReportParameterType.Period);
        def.Parameters["p0"] = new() { Type = ReportParameterType.Number, Required = true, Label = "Minimum" };
        var state = new ReportState
        {
            AsOf = "2024-11-03T08:00:00Z",
            Parameters = new() { ["p"] = Json("""{"from":"2024-11-03","to":"2024-11-03"}"""), ["p0"] = Json("2") },
            ActiveTable = "base",
            Tables = new() { ["base"] = new() { From = "definition", Composables =
                [new() { Kind = "filter", Filters = [new() { Expr = "id < 5" }] }] } },
        };
        var executor = new ReportExecutor(database, new SchemaCache(), timeProvider: new FrozenClock(Now));
        var schema = await executor.GetSchema(def, Context, ct);
        Assert.Equal(["id", "occurred"], schema.Columns.Select(column => column.Name));
        var result = await executor.Query(def, state, Context, ct);
        Assert.Equal(3L, Assert.Single(result.Rows)["id"]);
        Assert.Equal("2024-11-03T08:00:00.000Z", result.Document!.AsOf);
        Assert.Equal(-300, result.AsOfOffsetMinutes);
        Assert.Equal("2024-11-03T08:00:00Z", state.AsOf);
        var lov = await executor.Lov(def, new() { Document = state, Table = "base", Column = "id" }, Context, ct);
        Assert.Equal(3L, Assert.Single(lov.Items));
        var saved = await executor.PrepareSavedState(def, state, Context, ct);
        Assert.Null(saved.AsOf);
        Assert.Equal("2", saved.Parameters!["p0"].GetRawText());
        Assert.Equal(3L, Assert.Single((await executor.Query(def, state, Context, ReportDelivery.Download, ct)).Rows)["id"]);
        Assert.Same(schema, await executor.GetSchema(def, Context, ct, Now.AddDays(2)));
        def.Parameters["p0"].Type = ReportParameterType.Text;
        Assert.NotSame(schema, await executor.GetSchema(def, Context, ct));
    }

    [Theory]
    [InlineData("Factory")]
    [InlineData("posixrules")]
    [InlineData("localtime")]
    [InlineData("right/America/Edmonton")]
    [InlineData("Mountain Standard Time")]
    public void Refuses_non_iana_configuration(string zone)
    {
        var def = Definition();
        def.TimeZone = zone;
        var error = Assert.Throws<InvalidOperationException>(() => ReportParameters.ValidateDefinition(def));
        Assert.Contains("timeZone must be a recognized IANA zone", error.Message);
    }

    [Theory]
    [InlineData("Mountain Standard Time", "CA", "America/Edmonton")]
    [InlineData("Mountain Standard Time", "US", "America/Denver")]
    [InlineData("America/Edmonton", "US", "America/Edmonton")]
    [InlineData("UTC", "CA", "UTC")]
    public void Names_a_server_zone_by_its_iana_id(string id, string region, string expected) =>
        Assert.Equal(expected, ReportTimeZones.DisplayId(TimeZoneInfo.FindSystemTimeZoneById(id), region));

    [Fact]
    public void Keeps_the_server_label_when_dotnet_has_no_iana_mapping()
    {
        var zone = TimeZoneInfo.CreateCustomTimeZone("Office Time", TimeSpan.FromHours(5.75), "Office", "Office");
        Assert.Equal(zone.Id, ReportTimeZones.DisplayId(zone));
    }

    [Theory]
    [InlineData("America/Edmonton", "2025-12-15T00:00:00.000Z", -420)]
    [InlineData("America/Edmonton", "2026-07-01T00:00:00Z", -360)]
    [InlineData("Etc/GMT+6", "2026-12-01T06:30:00Z", -360)]
    [InlineData("America/Denver", "2026-12-01T06:30:00Z", -420)]
    [InlineData("Asia/Kathmandu", "2026-07-01T00:00:00Z", 345)]
    [InlineData("UTC", "2026-07-01T00:00:00Z", 0)]
    [InlineData("America/Edmonton", null, null)]
    public void Gives_the_zone_offset_at_the_cutoff(string zone, string? asOf, int? minutes)
    {
        var def = Definition();
        def.TimeZone = zone;
        Assert.Equal(minutes, ReportParameters.CutoffOffsetMinutes(def, new ReportState { AsOf = asOf }));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("America/Edmonton")]
    public void Defaults_cutoff_and_boundaries_follow_dotnet_for_the_local_or_configured_zone(string? id)
    {
        var def = Definition();
        def.TimeZone = id;
        var zone = id is null ? TimeZoneInfo.Local : TimeZoneInfo.FindSystemTimeZoneById(id);
        def.Sql = "SELECT :periodStart, :periodEnd";
        def.Parameters!["period"] = Spec(ReportParameterType.Period, "\"thisMonth\"");
        var start = new DateTimeOffset(TimeZoneInfo.ConvertTimeToUtc(new DateTime(2026, 12, 1), zone));
        var now = start.AddMinutes(30);
        var (parameters, _, today) = ReportParameters.Describe(def, now);
        Assert.Equal("2026-11-30", ReportParameters.Describe(def, start.AddTicks(-1)).Today);
        Assert.Equal("2026-12-01", today);
        Assert.Equal(today, parameters.Single().Default!.Value.GetProperty("from").GetString());

        var doc = new ReportState();
        var (_, current) = ReportParameters.Bind(def, doc, now, Context);
        Assert.Equal((int)zone.GetUtcOffset(now).TotalMinutes, ReportParameters.CutoffOffsetMinutes(def, doc));
        Assert.Equal(start, Assert.IsType<ReportParameters.BoundValue>(current["periodStart"]).Value);
        Assert.Equal(now, Assert.IsType<ReportParameters.BoundValue>(current["periodEnd"]).Value);

        // Each endpoint uses the offset in force on its own date.
        var span = new ReportState { Parameters = new() { ["period"] = Json("""{"from":"2025-12-01","to":"2026-11-30"}""") } };
        var (_, dates) = ReportParameters.Bind(def, span, now, Context);
        var earlier = new DateTimeOffset(TimeZoneInfo.ConvertTimeToUtc(new DateTime(2025, 12, 1), zone));
        Assert.Equal(earlier, Assert.IsType<ReportParameters.BoundValue>(dates["periodStart"]).Value);
        Assert.Equal(current["periodStart"], dates["periodEnd"]);
    }

    private sealed class FrozenClock(DateTimeOffset now) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => now;
    }
}
