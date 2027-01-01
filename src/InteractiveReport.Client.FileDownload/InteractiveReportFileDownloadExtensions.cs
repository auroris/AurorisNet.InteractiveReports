using System.Globalization;
using System.Text.Json;
using System.Text;
using InteractiveReport.AspNetCore;
using InteractiveReport.Core.Model;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Routing;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;

namespace InteractiveReport.Client.FileDownload;

/// <summary>
/// A download the server is ready to produce. The content is a callback rather than a buffer: an
/// export is unpaged, so materializing it would hold the whole rendered document in memory — and on
/// the large object heap — before a single byte reached the client.
/// </summary>
/// <param name="WriteContent">Writes the complete file to the response body.</param>
/// <param name="FileName">The name offered to the client.</param>
/// <param name="ContentType">The content type, including charset where it applies.</param>
public sealed record InteractiveReportDownloadFile(
    Func<Stream, CancellationToken, Task> WriteContent,
    string FileName,
    string ContentType);

/// <summary>Turns an ordinary unpaged query result into a downloadable representation.</summary>
public interface IInteractiveReportDownloadWriter
{
    IReadOnlyCollection<string> SupportedFormats { get; }

    InteractiveReportDownloadFile Write(
        string reportName,
        string format,
        ReportResult result);

    /// <summary>
    /// Writes the file with the definition's own display title, or null when it has none. The title, or else the report name, names the
    /// file, followed by the dates of each period parameter the result's document holds.
    /// </summary>
    InteractiveReportDownloadFile Write(string reportName, string format, ReportResult result, string? title)
        => Write(reportName, format, result);

    /// <summary>
    /// Creates the file in the language of the page that requests it. A writer that does not override this
    /// member writes the same file for every language.
    /// </summary>
    /// <param name="reportName">The canonical report name.</param>
    /// <param name="format">One of <see cref="SupportedFormats"/>.</param>
    /// <param name="result">The complete query result.</param>
    /// <param name="title">The report's configured title, or <see langword="null"/>.</param>
    /// <param name="culture">The page's language, or <see langword="null"/> for English.</param>
    /// <returns>The file to send.</returns>
    InteractiveReportDownloadFile Write(string reportName, string format, ReportResult result, string? title, CultureInfo? culture)
        => Write(reportName, format, result, title);
}

internal sealed class InteractiveReportDownloadWriter : IInteractiveReportDownloadWriter
{
    private static readonly IReadOnlyCollection<string> Formats = Array.AsReadOnly(["csv", "xlsx", "html"]);

    public IReadOnlyCollection<string> SupportedFormats => Formats;

    public InteractiveReportDownloadFile Write(
        string reportName,
        string format,
        ReportResult result)
        => Write(reportName, format, result, null);

    public InteractiveReportDownloadFile Write(string reportName, string format, ReportResult result, string? title)
        => Write(reportName, format, result, title, null);

    public InteractiveReportDownloadFile Write(string reportName, string format, ReportResult result, string? title, CultureInfo? culture)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(reportName);
        ArgumentException.ThrowIfNullOrWhiteSpace(format);
        ArgumentNullException.ThrowIfNull(result);
        if (!Formats.Contains(format, StringComparer.OrdinalIgnoreCase))
            throw new NotSupportedException($"Download format '{format}' is not supported.");

        title = string.IsNullOrWhiteSpace(title) ? null : title.Trim();
        if (format.Equals("html", StringComparison.OrdinalIgnoreCase))
        {
            var html = HtmlReportPresentation.Render(
                title ?? ColumnModel.Prettify(reportName), result, "all", "A4", landscape: false, metadata: null, culture);
            return new(async (stream, token) => {
                await using var writer = new StreamWriter(stream, new UTF8Encoding(false), 4096, leaveOpen: true);
                await writer.WriteAsync(html.AsMemory(), token);
                await writer.FlushAsync(token);
            }, FileName(title ?? reportName, result, ".html"), "text/html; charset=utf-8");
        }

        if (format.Equals("xlsx", StringComparison.OrdinalIgnoreCase))
        {
            // The answer starts with the first byte of the file, so a report that is too large is refused here.
            XlsxReportPresentation.EnsureFits(result);
            return new(
                (stream, token) => XlsxReportPresentation.WriteToAsync(
                    stream, title ?? ColumnModel.Prettify(reportName), result, culture, token),
                FileName(title ?? reportName, result, ".xlsx"),
                XlsxReportPresentation.ContentType);
        }

        var table = CsvReportPresentation.Render(result, culture);
        return new(
            (stream, token) => CsvWriter.WriteToAsync(
                stream, table.Columns, table.Rows, CsvCellPolicy.SafeText, token),
            FileName(title ?? reportName, result, ".csv"),
            "text/csv; charset=utf-8");
    }

    /// <summary>
    /// The file's name: its title, then the first and last date of each period parameter in the document the query resolved,
    /// such as <c>Cases-2026-10-01-2026-10-31.csv</c>, made safe for a file system.
    /// </summary>
    internal static string FileName(string title, ReportResult result, string extension)
    {
        var name = new StringBuilder(title);
        foreach (var value in result.Document?.Parameters?.Values ?? Enumerable.Empty<JsonElement>())
            if (value.ValueKind == JsonValueKind.Object
                && value.TryGetProperty("from", out var from) && from.ValueKind == JsonValueKind.String
                && value.TryGetProperty("to", out var to) && to.ValueKind == JsonValueKind.String)
                name.Append('-').Append(from.GetString()).Append('-').Append(to.GetString());
        return InteractiveReportHttpRequest.SafeFileName(name.ToString(), extension);
    }
}

/// <summary>Registers and maps the Interactive Reports file-download client.</summary>
public static class InteractiveReportFileDownloadExtensions
{
    /// <summary>Registers the built-in CSV and self-contained HTML download writer.</summary>
    public static IServiceCollection AddInteractiveReportFileDownload(this IServiceCollection services)
    {
        ArgumentNullException.ThrowIfNull(services);
        services.TryAddSingleton<IInteractiveReportDownloadWriter, InteractiveReportDownloadWriter>();
        return services;
    }

    /// <summary>
    /// Maps <c>POST {prefix}/{name}/{format}</c>. The posted report document is detached,
    /// changed to request every row, submitted through the server query boundary, and rendered.
    /// </summary>
    public static RouteGroupBuilder MapInteractiveReportFileDownload(
        this IEndpointRouteBuilder endpoints,
        string prefix = "/api/download")
    {
        ArgumentNullException.ThrowIfNull(endpoints);
        var group = endpoints.MapGroup(prefix);
        group.AddEndpointFilter(InteractiveReportLogging.LogRequest);
        group.AddEndpointFilter(static async (invocation, next) =>
        {
            invocation.HttpContext.Response.Headers.CacheControl = "no-store";
            return await next(invocation);
        });
        group.AddEndpointFilter(InteractiveReportHttpRequest.RequireJsonBody);
        group.MapPost("/{name}/{format}", Download)
            .WithTags("Interactive Reports - File Downloads")
            .WithSummary("Download a report file")
            .WithDescription(
                "Executes the posted report document without paging and returns it in the requested format.")
            .Accepts<ReportState>("application/json")
            .Produces(StatusCodes.Status200OK, contentType: "text/csv")
            .Produces(StatusCodes.Status200OK, contentType: XlsxReportPresentation.ContentType)
            .Produces(StatusCodes.Status200OK, contentType: "text/html")
            .Produces<InteractiveReportError>(StatusCodes.Status400BadRequest)
            .Produces<InteractiveReportError>(StatusCodes.Status401Unauthorized)
            .Produces<InteractiveReportError>(StatusCodes.Status403Forbidden)
            .Produces<InteractiveReportError>(StatusCodes.Status404NotFound)
            .Produces<InteractiveReportError>(StatusCodes.Status422UnprocessableEntity)
            .Produces<InteractiveReportError>(StatusCodes.Status500InternalServerError);
        return group;
    }

    private static async Task<IResult> Download(
        string name,
        string format,
        HttpContext http,
        [FromServices] IInteractiveReportServer server,
        [FromServices] IInteractiveReportDownloadWriter writer,
        CancellationToken ct)
    {
        format = format.Trim();
        if (!writer.SupportedFormats.Contains(format, StringComparer.OrdinalIgnoreCase))
            return InteractiveReportHttpResult.Error(
                InteractiveReportErrorCodes.UnsupportedExportFormat,
                StatusCodes.Status400BadRequest,
                $"format '{format}' is not supported; supported formats: "
                + string.Join(", ", writer.SupportedFormats));

        InteractiveReportServerResult<ReportResult> queried;
        try
        {
            queried = await server.QueryPosted(name, async token =>
            {
                var posted = await InteractiveReportHttpRequest.ReadDocument<ReportState>(http, token);
                posted.Page = new PageRequest { Index = 1, Size = 0 };
                return posted;
            }, InteractiveReportHttpRequest.Context(http), download: true, ct);
        }
        catch (BadHttpRequestException ex) when (ex.StatusCode == StatusCodes.Status413PayloadTooLarge)
        {
            return InteractiveReportHttpResult.Error(InteractiveReportErrorCodes.ReportDocumentTooLarge, ex.StatusCode);
        }
        catch (JsonException ex) when (IrJson.ParameterShapeError(ex, "$") is { } validation)
        {
            return Failure(InteractiveReportFailure.FromValidation(validation), http);
        }
        catch (JsonException ex)
        {
            return InteractiveReportHttpResult.Error(
                InteractiveReportErrorCodes.MalformedReportState,
                StatusCodes.Status400BadRequest,
                ex.Message);
        }

        if (queried.Failure is not null)
            return Failure(queried.Failure, http);

        if (format.Equals("html", StringComparison.OrdinalIgnoreCase) && queried.Truncated)
            return InteractiveReportHttpResult.Error(
                InteractiveReportErrorCodes.ExportLimitExceeded, StatusCodes.Status422UnprocessableEntity,
                "This report exceeds the export row limit. Narrow the filters and try again.");
        InteractiveReportDownloadFile file;
        try { file = writer.Write(name, format, queried.Value!, queried.Title, InteractiveReportHttpRequest.Culture(http)); }
        catch (Exception ex) when (ex is HtmlReportSizeLimitException or XlsxReportLimitException)
        {
            return InteractiveReportHttpResult.Error(InteractiveReportErrorCodes.ExportLimitExceeded,
                StatusCodes.Status422UnprocessableEntity, ex.Message);
        }
        http.Response.Headers["X-IR-Truncated"] = queried.Truncated ? "true" : "false";
        // Streamed rather than buffered, so the response carries no Content-Length: an unpaged
        // export is exactly the case where holding the whole body to announce its size is the
        // cost worth avoiding.
        return Results.Stream(
            stream => file.WriteContent(stream, ct),
            file.ContentType,
            file.FileName);
    }

    private static IResult Failure(InteractiveReportFailure failure, HttpContext http)
        => InteractiveReportHttpResult.Failure(failure, http);
}
