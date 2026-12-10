using System.Text;
using System.Text.Json;
using InteractiveReport.Core.Model;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Options;

namespace InteractiveReport.AspNetCore.Tests;

public sealed class ReportParameterConfigurationTests
{
    [Theory]
    [InlineData("""{"x":{"type":"number","label":"X","default":"1.5"}}""", "parameters.x.default")]
    [InlineData("""{"x":{"type":"text","label":"X","default":1.5}}""", "parameters.x.default")]
    [InlineData("""{"x":{"type":"date","label":"X","default":null}}""", "parameters.x.default")]
    [InlineData("""{"x":{"type":"number","label":"X","default":true}}""", "parameters.x.default")]
    [InlineData("""{"x":{"type":"number","label":"X","default":[]}}""", "parameters.x.default")]
    [InlineData("""{"x":{"type":"text","label":12}}""", "parameters.x.label")]
    [InlineData("""{"x":{"type":"text","label":"X","required":"true"}}""", "parameters.x.required")]
    [InlineData("""{"x":{"type":"text","label":"X","choices":[]}}""", "parameters.x.choices")]
    [InlineData("""{"x":{"type":"text","label":"X","choices":[{"value":true,"label":"Yes"}]}}""", "parameters.x.choices[0].value")]
    [InlineData("""{"x":{"type":"NUMBER","label":"X"}}""", "parameters.x.type")]
    [InlineData("""{"x":{"type":"unknown","label":"X"}}""", "parameters.x.type")]
    [InlineData("""{"x":{"type":"number","label":"X","required":"x"}}""", "parameters.x.required")]
    [InlineData("""{"x":null}""", "parameters.x")]
    [InlineData("[]", "parameters")]
    [InlineData("false", "parameters")]
    public void Ordinary_json_setting_types_survive_configuration_binding(string parameters, string path)
    {
        var error = Assert.Throws<InvalidOperationException>(() => Read(parameters));
        Assert.StartsWith($"Report 'orders': {path}:", error.Message);
    }

    [Fact]
    public void Later_JSON_and_string_providers_override_values_without_reordering_existing_declarations()
    {
        var declared = """{"z":{"type":"number","label":"Z","default":1},"a":{"type":"text","label":"A","default":"1"}}""";
        var extra = """{"z":{"label":"Revised"},"middle":{"type":"number","label":"New","default":3}}""";
        using var first = Json(declared);
        using var second = Json(extra);
        var builder = new ConfigurationBuilder().AddJsonStream(first).AddJsonStream(second)
            .AddInMemoryCollection(new Dictionary<string, string?> { ["InteractiveReport:Reports:orders:parameters:z:default"] = "2.25" });
        var report = Read(builder);
        Assert.Equal(["z", "a", "middle"], report.Parameters!.Keys);
        Assert.Equal("Revised", report.Parameters["z"].Label);
        Assert.Equal(2.25m, report.Parameters["z"].Default!.Value.GetDecimal());
        Assert.Equal(JsonValueKind.String, report.Parameters["a"].Default!.Value.ValueKind);
        Assert.Equal(3, report.Parameters["middle"].Default!.Value.GetInt32());
    }

    private static ReportDefinition Read(string parameters)
    {
        using var stream = Json(parameters);
        return Read(new ConfigurationBuilder().AddJsonStream(stream));
    }

    [Theory]
    [InlineData("9007199254740993.12345678901234567890")]
    [InlineData("0.000000000000000000000000000001")]
    public void Flattened_numeric_override_retains_its_exact_wire_value(string token)
    {
        using var stream = Json("""{"amount":{"type":"number","label":"Amount","default":1}}""");
        var definition = Read(new ConfigurationBuilder().AddJsonStream(stream).AddInMemoryCollection(
            new Dictionary<string, string?> { ["InteractiveReport:Reports:orders:parameters:amount:default"] = token }));
        Assert.Equal(token, definition.Parameters!["amount"].Default!.Value.GetRawText());
    }

    [Fact]
    public void Flattened_default_state_matches_numeric_parameter_names_case_insensitively()
    {
        using var stream = Json("""{"minAmount":{"type":"number","label":"Minimum amount"}}""");
        var definition = Read(new ConfigurationBuilder().AddJsonStream(stream).AddInMemoryCollection(
            new Dictionary<string, string?> { ["InteractiveReport:Reports:orders:defaultState:parameters:MINAMOUNT"] = "24.75" }));
        Assert.Equal(24.75m, definition.DefaultState!.Parameters!["MINAMOUNT"].GetDecimal());
    }

    [Fact]
    public void JSON_parameter_names_differing_only_by_case_cannot_merge_their_fields()
    {
        var error = Assert.Throws<InvalidOperationException>(() => Read("""{"Unit":{"type":"text"},"unit":{"label":"Unit"}}"""));
        Assert.Contains("parameter name conflicts with another binding", error.Message);
    }

    private static MemoryStream Json(string parameters) => new(Encoding.UTF8.GetBytes(
        """{"InteractiveReport":{"Reports":{"orders":{"connection":"db","dialect":"Sqlite","sql":"SELECT 1","parameters":""" + parameters + "}}}}"));

    private static ReportDefinition Read(IConfigurationBuilder builder)
    {
        var config = builder.Build();
        var services = new ServiceCollection();
        services.AddInteractiveReports(config);
        using var provider = services.BuildServiceProvider();
        var options = provider.GetRequiredService<IOptions<InteractiveReportOptions>>().Value;
        var snapshot = ConfigurationReportDefinitionStore.Snapshot("orders", options.Reports["orders"]);
        ConfigurationReportDefinitionStore.Validate(snapshot);
        return snapshot;
    }
}
