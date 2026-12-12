namespace InteractiveReport.Core.Model;

/// <summary>Database setup for report stores managed by the host. A site-managed store can omit it.</summary>
public interface IReportStoreSetup<TConfiguration>
{
    /// <summary>The validated configuration used by the store.</summary>
    TConfiguration Configuration { get; }

    /// <summary>Generates the same schema the store creates for this configuration.</summary>
    IReadOnlyList<string> SchemaStatements(TConfiguration configuration);

    /// <summary>Opens the store and initializes its table if automatic creation is enabled.</summary>
    Task InitializeAsync(CancellationToken ct);
}
