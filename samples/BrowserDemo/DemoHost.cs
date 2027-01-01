using System.Data.Common;
using System.Runtime.InteropServices.JavaScript;
using System.Text;
using System.Text.Json;
using InteractiveReport.AspNetCore;
using InteractiveReport.Client.FileDownload;
using InteractiveReport.Core.Execution;
using InteractiveReport.Core.Model;
using InteractiveReport.Core.Schema;
using Microsoft.Data.Sqlite;

[assembly: System.Runtime.Versioning.SupportedOSPlatform("browser")]

namespace InteractiveReport.BrowserDemo;

public static partial class DemoHost
{
    // Every executor request opens its own connection. The anchor keeps this tab's named
    // in-memory database alive across requests and the host application's order edits.
    private const string ConnectionString = "Data Source=demo;Mode=Memory;Cache=Shared;Pooling=False";
    private static readonly SqliteConnection Anchor = new(ConnectionString);
    private static readonly ReportExecutor Executor = new(new Connections(), new SchemaCache());
    private static readonly Dictionary<string, ReportDefinition> Definitions = new(StringComparer.OrdinalIgnoreCase);
    private static readonly Dictionary<string, object?> Context = new();

    public static void Main() { }

    [JSExport]
    public static void Initialize(string orders)
    {
        Anchor.Open();
        using var create = Anchor.CreateCommand();
        create.CommandText = """
            CREATE TABLE ORDERS (ORDER_ID INTEGER PRIMARY KEY AUTOINCREMENT, CUSTOMER TEXT NOT NULL,
                REGION TEXT NOT NULL, STATUS TEXT NOT NULL, AMOUNT REAL NOT NULL, ORDER_DATE DATE NOT NULL, NOTES TEXT)
            """;
        create.ExecuteNonQuery();
        using var transaction = Anchor.BeginTransaction();
        foreach (var order in Read<Order[]>(orders)) WriteOrder(order, null, transaction);
        transaction.Commit();
    }

    [JSExport]
    public static void Register(string json)
    {
        var definition = Read<ReportDefinition>(json);
        definition.Dialect = ReportDialect.Sqlite;
        definition.Connection = "demo";
        ReportParameters.ValidateDefinition(definition);
        Definitions.Add(definition.Name, definition);
    }

    [JSExport]
    public static async Task<string> Execute(string name, string operation, string json)
    {
        var definition = Definitions[name];
        try
        {
            object value;
            switch (operation)
            {
                case "schema":
                    var now = DateTimeOffset.UtcNow;
                    var columns = await Executor.GetSchema(definition, Context, now: now);
                    value = InteractiveReportSchemaFactory.Create(definition, columns,
                        ReportDocumentDefaults.Create(definition), now, mayRequestAdministration: true);
                    break;
                case "query":
                    value = await Executor.Query(definition, Read<ReportState>(json), Context);
                    break;
                case "lov":
                    value = await Executor.Lov(definition, Read<ReportLovRequest>(json), Context);
                    break;
                case "prepare":
                    value = await Executor.PrepareSavedState(definition, Read<ReportState>(json), Context, default);
                    break;
                case "html":
                case "xlsx":
                case "csv":
                    var state = Read<ReportState>(json);
                    state.Page = new PageRequest { Index = 1, Size = 0 };
                    var result = await Executor.Query(definition, state, Context, ReportDelivery.Download, default);
                    var truncated = result.TotalRows > result.Rows.Count;
                    if (operation == "html")
                    {
                        if (truncated) throw new HtmlReportSizeLimitException();
                        value = HtmlReportPresentation.Render(definition.Title ?? name, result);
                    }
                    else if (operation == "xlsx")
                    {
                        using var output = new MemoryStream();
                        await XlsxReportPresentation.WriteToAsync(output, definition.Title ?? name, result);
                        value = new { content = Convert.ToBase64String(output.ToArray()), truncated };
                    }
                    else
                    {
                        var table = CsvReportPresentation.Render(result);
                        using var output = new MemoryStream();
                        await CsvWriter.WriteToAsync(output, table.Columns, table.Rows);
                        value = new { content = Encoding.UTF8.GetString(output.ToArray()), truncated };
                    }
                    break;
                default:
                    throw new ArgumentOutOfRangeException(nameof(operation));
            }
            return Serialize(new { value });
        }
        catch (ReportValidationException ex)
        {
            var validation = ex.Errors.GroupBy(error => error.Path)
                .ToDictionary(group => group.Key, group => group.Select(error => error.Message).ToArray());
            return Serialize(new { error = new { code = "IR-1201", details = ex.Message, validation } });
        }
        catch (Exception ex) when (ex is HtmlReportSizeLimitException or XlsxReportLimitException)
        {
            return Serialize(new { error = new { code = "IR-1102", details = ex.Message } });
        }
        catch (JsonException ex)
        {
            return Serialize(new { error = new { code = "IR-1201", details = ex.Message } });
        }
    }

    private sealed record Order(string Customer, string Region, string Status, double Amount, string OrderDate, string? Notes);

    [JSExport]
    public static string FindOrder(int id)
    {
        using var command = Anchor.CreateCommand();
        command.CommandText = "SELECT * FROM ORDERS WHERE ORDER_ID = @id";
        command.Parameters.AddWithValue("@id", id);
        using var reader = command.ExecuteReader();
        if (!reader.Read()) return "null";
        var row = Enumerable.Range(0, reader.FieldCount).ToDictionary(reader.GetName,
            index => reader.IsDBNull(index) ? null : reader.GetValue(index));
        return Serialize(row);
    }

    [JSExport]
    public static int SaveOrder(string json, int id) => WriteOrder(Read<Order>(json), id == 0 ? null : id);

    private static int WriteOrder(Order order, int? id, SqliteTransaction? transaction = null)
    {
        using var command = Anchor.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = id.HasValue
            ? "UPDATE ORDERS SET CUSTOMER=@customer, REGION=@region, STATUS=@status, AMOUNT=@amount, ORDER_DATE=@date, NOTES=@notes WHERE ORDER_ID=@id RETURNING ORDER_ID"
            : "INSERT INTO ORDERS (CUSTOMER, REGION, STATUS, AMOUNT, ORDER_DATE, NOTES) VALUES (@customer,@region,@status,@amount,@date,@notes) RETURNING ORDER_ID";
        if (id.HasValue) command.Parameters.AddWithValue("@id", id.Value);
        command.Parameters.AddWithValue("@customer", order.Customer);
        command.Parameters.AddWithValue("@region", order.Region);
        command.Parameters.AddWithValue("@status", order.Status);
        command.Parameters.AddWithValue("@amount", order.Amount);
        command.Parameters.AddWithValue("@date", order.OrderDate);
        command.Parameters.AddWithValue("@notes", (object?)order.Notes ?? DBNull.Value);
        return Convert.ToInt32(command.ExecuteScalar());
    }

    [JSExport]
    public static void DeleteOrder(int id)
    {
        using var command = Anchor.CreateCommand();
        command.CommandText = "DELETE FROM ORDERS WHERE ORDER_ID = @id";
        command.Parameters.AddWithValue("@id", id);
        command.ExecuteNonQuery();
    }

    private static T Read<T>(string json) => JsonSerializer.Deserialize<T>(json, IrJson.Options)
        ?? throw new JsonException("A value is required.");

    private static string Serialize(object value) => JsonSerializer.Serialize(value, IrJson.Options);

    private sealed class Connections : IReportConnectionFactory
    {
        public DbConnection CreateConnection(string name) => new SqliteConnection(ConnectionString);
    }
}
