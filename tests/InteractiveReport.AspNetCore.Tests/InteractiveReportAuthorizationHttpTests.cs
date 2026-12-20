using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text;
using System.Text.Json;
using InteractiveReport.AspNetCore.Definitions;
using InteractiveReport.Core.Model;
using InteractiveReport.Core.SavedReports;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.Data.Sqlite;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;

namespace InteractiveReport.AspNetCore.Tests;

public sealed class InteractiveReportAuthorizationHttpTests
{
    [Fact]
    public async Task Embedded_default_page_size_is_validated_clamped_and_request_local()
    {
        var sources = new ConcurrentQueue<string?>();
        await using var host = await Start((reports, services) => {
            services.PostConfigure<InteractiveReportOptions>(options => {
                options.Reports["orders"].SourceName = "orders-source";
                options.Reports["orders"].MaxPageSize = 2;
                options.Reports["orders"].DefaultPageSize = 2;
            });
            reports.UseAuthorization((request, _) => { sources.Enqueue(request.Resource.SourceReportName); return ValueTask.FromResult(true); });
        });
        foreach (var value in new[] { "0", "-1", "bad", "1&pageSize=2" }) {
            using var invalid = await host.Client.SendAsync(Request(HttpMethod.Get, "/api/reports/orders/default?pageSize=" + value, "alice"), TestContext.Current.CancellationToken);
            Assert.Equal(HttpStatusCode.BadRequest, invalid.StatusCode);
        }
        using var small = await host.Client.SendAsync(Request(HttpMethod.Get, "/api/reports/orders/default?pageSize=1", "alice"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, small.StatusCode);
        Assert.Equal(1, (await ReadJson(small)).GetProperty("result").GetProperty("document").GetProperty("page").GetProperty("size").GetInt32());
        using var large = await host.Client.SendAsync(Request(HttpMethod.Get, "/api/reports/orders/default?pageSize=100", "alice"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, large.StatusCode);
        Assert.Equal(2, (await ReadJson(large)).GetProperty("result").GetProperty("page").GetProperty("size").GetInt32());
        using var unchanged = await host.Client.SendAsync(Request(HttpMethod.Get, "/api/reports/orders/default", "alice"), TestContext.Current.CancellationToken);
        Assert.Equal(2, (await ReadJson(unchanged)).GetProperty("result").GetProperty("document").GetProperty("page").GetProperty("size").GetInt32());
        Assert.Contains("orders-source", sources);
    }

    [Theory]
    [InlineData("/api/reports/orders/query")]
    [InlineData("/api/reports/orders/lov")]
    [InlineData("/api/download/orders/csv")]
    public async Task Posted_documents_check_access_before_body_size(string path)
    {
        await using var host = await Start((reports, _) =>
            reports.UseAuthorization((access, _) => ValueTask.FromResult(access.User.HasClaim(ClaimTypes.NameIdentifier, "alice"))));
        foreach (var user in new[] { "bob", "alice" })
        {
            using var request = Request(HttpMethod.Post, path, user);
            request.Content = new StringContent(new string(' ', 1024 * 1024 + 1), Encoding.UTF8, "application/json");
            using var response = await host.Client.SendAsync(request, TestContext.Current.CancellationToken);
            Assert.Equal(user == "alice" ? HttpStatusCode.RequestEntityTooLarge : HttpStatusCode.Forbidden, response.StatusCode);
            Assert.Equal(
                user == "alice" ? InteractiveReportErrorCodes.ReportDocumentTooLarge : InteractiveReportErrorCodes.AuthorizationDenied,
                (await ReadJson(response)).GetProperty("code").GetString());
        }
    }

    [Theory]
    [InlineData("POST", "/api/reports/orders/saved", "IR-1300")]
    [InlineData("PUT", "/api/reports/{id}", "IR-1303")]
    [InlineData("POST", "/api/reports/admin/orders/documents", "IR-1305")]
    public async Task Save_update_and_import_answer_an_oversized_body_with_the_document_size_code(
        string method, string path, string malformedCode)
    {
        var ct = TestContext.Current.CancellationToken;
        await using var host = await Start(administrators: ["admin"]);
        using var save = await host.Client.SendAsync(
            Request(HttpMethod.Post, "/api/reports/orders/saved", "admin", new { title = "Target", state = new { } }), ct);
        Assert.Equal(HttpStatusCode.Created, save.StatusCode);
        path = path.Replace("{id}", (await ReadJson(save)).GetProperty("id").GetInt64().ToString());
        async Task<(HttpStatusCode Status, string? Code, string? Title)> Send(int bytes, bool declareLength)
        {
            using var request = Request(new HttpMethod(method), path, "admin");
            var body = new byte[bytes];
            Array.Fill(body, (byte)' ');
            // A stream of unknown length is sent chunked, so the limit is met while reading.
            request.Content = declareLength ? new ByteArrayContent(body) : new StreamContent(new UnknownLengthStream(body));
            request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/json");
            using var response = await host.Client.SendAsync(request, ct);
            var error = await ReadJson(response);
            return (response.StatusCode, error.GetProperty("code").GetString(), error.GetProperty("title").GetString());
        }

        const int limit = 1024 * 1024;
        Assert.Equal(
            (HttpStatusCode.RequestEntityTooLarge, "IR-1104", "Report document too large"),
            await Send(limit + 1, declareLength: true));
        Assert.Equal(
            (HttpStatusCode.RequestEntityTooLarge, "IR-1104", "Report document too large"),
            await Send(limit + 1, declareLength: false));
        // Exactly 1 MiB is read; being blank, it is the route's malformed request.
        var atLimit = await Send(limit, declareLength: true);
        Assert.Equal((HttpStatusCode.BadRequest, malformedCode), (atLimit.Status, atLimit.Code));
    }

    [Fact]
    public async Task The_identity_diagnostic_is_not_found_unless_the_host_turns_it_on()
    {
        await using var host = await Start(settings: new Dictionary<string, string?>
        {
            ["InteractiveReport:WhoamiEnabled"] = "false",
        });

        foreach (var identity in new[] { "alice", null })
        {
            using var response = await host.Client.SendAsync(
                Request(HttpMethod.Get, "/api/reports/whoami", identity), TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
            var body = await ReadJson(response);
            Assert.Equal(InteractiveReportErrorCodes.EndpointNotFound, body.GetProperty("code").GetString());
            Assert.False(body.TryGetProperty("identity", out _));
            Assert.False(body.TryGetProperty("details", out _));
        }
    }

    [Fact]
    public async Task Every_protected_endpoint_family_has_an_explicit_action()
    {
        var seen = new ConcurrentQueue<InteractiveReportAction>();
        await using var host = await Start((reports, _) =>
        {
            reports.UseAdministrators((_, _) => ValueTask.FromResult(true));
            reports.UseAuthorization((request, _) =>
            {
                seen.Enqueue(request.Action);
                return ValueTask.FromResult(true);
            });
        });

        using var schemaResponse = await host.Client.SendAsync(Request(
            HttpMethod.Get, "/api/reports/orders/schema", "action-admin"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, schemaResponse.StatusCode);
        var state = (await ReadJson(schemaResponse)).GetProperty("defaultState");

        using var query = await host.Client.SendAsync(Request(
            HttpMethod.Post, "/api/reports/orders/query", "action-admin", state), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, query.StatusCode);
        using var export = await host.Client.SendAsync(Request(
            HttpMethod.Post, "/api/download/orders/csv", "action-admin", state), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, export.StatusCode);
        using var list = await host.Client.SendAsync(Request(
            HttpMethod.Get, "/api/reports/orders", "action-admin"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, list.StatusCode);

        using var save = await host.Client.SendAsync(Request(
            HttpMethod.Post,
            $"/api/reports/orders/saved",
            "action-admin",
            new { title = "Lifecycle", isGlobal = true, state }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Created, save.StatusCode);
        var id = (await ReadJson(save)).GetProperty("id").GetInt64();

        using var makeDefault = await host.Client.SendAsync(Request(
            HttpMethod.Put,
            $"/api/reports/{id}",
            "action-admin",
            new { isDefault = true }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, makeDefault.StatusCode);

        using var load = await host.Client.SendAsync(Request(
            HttpMethod.Get, $"/api/reports/orders/{id}", "action-admin"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, load.StatusCode);
        using var update = await host.Client.SendAsync(Request(
            HttpMethod.Put,
            $"/api/reports/{id}",
            "action-admin",
            new
            {
                title = "Lifecycle Updated",
                owner = "next-owner",
                state,
            }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, update.StatusCode);
        using var download = await host.Client.SendAsync(Request(
            HttpMethod.Get,
            $"/api/reports/admin/saved/{id}/document",
            "action-admin"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, download.StatusCode);
        using var upload = await host.Client.SendAsync(Request(
            HttpMethod.Post,
            $"/api/reports/admin/orders/documents",
            "action-admin",
            new { title = "Uploaded", state }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Created, upload.StatusCode);
        using var delete = await host.Client.SendAsync(Request(
            HttpMethod.Delete, $"/api/reports/{id}", "action-admin"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.NoContent, delete.StatusCode);
        using var all = await host.Client.SendAsync(Request(
            HttpMethod.Get,
            $"/api/reports/{SavedReportsListingDefinition.Name}/schema",
            "action-admin"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, all.StatusCode);
        using var users = await host.Client.SendAsync(Request(
            HttpMethod.Get, "/api/reports/admin/users", "action-admin"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, users.StatusCode);
        using var listAdministrators = await host.Client.SendAsync(Request(
            HttpMethod.Get, "/api/reports/admin/administrators", "action-admin"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, listAdministrators.StatusCode);
        using var setAdministrators = await host.Client.SendAsync(Request(
            HttpMethod.Put,
            "/api/reports/admin/administrators",
            "action-admin",
            new { identities = new[] { "second-admin" } }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.NoContent, setAdministrators.StatusCode);

        Assert.Equal(
            Enum.GetValues<InteractiveReportAction>().Order(),
            seen.Distinct().Order());
        Assert.Equal(2, seen.Count(action => action == InteractiveReportAction.ManageAdministrators));
    }

    [Fact]
    public async Task Operation_authorizers_cannot_grant_administration_but_the_administrator_callback_can()
    {
        // An affirmative operation authorizer alone never makes anyone an administrator.
        await using (var narrowingOnly = await Start((reports, _) =>
            reports.UseAuthorization((_, _) => ValueTask.FromResult(true))))
        {
            using var save = await narrowingOnly.Client.SendAsync(Request(
                HttpMethod.Post,
                $"/api/reports/orders/saved",
                "callback-admin",
                new { title = "Published", isGlobal = true, state = new { } }), TestContext.Current.CancellationToken);
            Assert.Equal(HttpStatusCode.Forbidden, save.StatusCode);
            using var listing = await narrowingOnly.Client.SendAsync(Request(
                HttpMethod.Get,
                $"/api/reports/{SavedReportsListingDefinition.Name}/schema",
                "callback-admin"), TestContext.Current.CancellationToken);
            Assert.Equal(HttpStatusCode.NotFound, listing.StatusCode);
        }

        var seen = new ConcurrentQueue<InteractiveReportAuthorizationRequest>();
        await using var host = await Start((reports, _) =>
        {
            reports.UseAdministrators((request, _) => ValueTask.FromResult(
                request.User.FindFirstValue(ClaimTypes.NameIdentifier) == "callback-admin"));
            reports.UseAuthorization((request, _) =>
            {
                seen.Enqueue(request);
                return ValueTask.FromResult(true);
            });
        });

        using var published = await host.Client.SendAsync(Request(
            HttpMethod.Post,
            $"/api/reports/orders/saved",
            "callback-admin",
            new { title = "Published", isGlobal = true, state = new { } }), TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.Created, published.StatusCode);
        var calls = seen.ToArray();
        Assert.Equal(
            [
                InteractiveReportAction.CreateSavedReport,
                InteractiveReportAction.PublishGlobalReport,
            ],
            calls.Select(call => call.Action).ToArray());
        Assert.All(calls, call =>
        {
            Assert.Equal("callback-admin", call.User.FindFirstValue(ClaimTypes.NameIdentifier));
            Assert.Equal("orders", call.Resource.ReportName);
            Assert.Equal("Published", call.Resource.Candidate!.Title);
            Assert.True(call.Resource.Candidate.Public);
            Assert.True(call.Resource.Candidate.StateChanged);
            Assert.NotNull(call.Resource.Candidate.State);
        });

        using var adminListing = await host.Client.SendAsync(Request(
            HttpMethod.Get,
            $"/api/reports/{SavedReportsListingDefinition.Name}/schema",
            "callback-admin"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, adminListing.StatusCode);
        Assert.Contains(seen, call => call.Action == InteractiveReportAction.ListAllSavedReports);
        using var outsiderListing = await host.Client.SendAsync(Request(
            HttpMethod.Get,
            $"/api/reports/{SavedReportsListingDefinition.Name}/schema",
            "someone-else"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.NotFound, outsiderListing.StatusCode);
    }

    [Fact]
    public async Task The_administrator_callback_is_the_authority_and_the_fallback_lists_are_inert()
    {
        var asked = new ConcurrentQueue<string?>();
        await using var host = await Start(
            (reports, _) => reports.UseAdministrators((request, _) =>
            {
                asked.Enqueue(request.User.FindFirstValue(ClaimTypes.NameIdentifier));
                return ValueTask.FromResult(request.User.IsInRole("admins"));
            }),
            administrators: ["configured-admin"]);

        // The configured administrator is not one while the application answers the question.
        using var configured = await host.Client.SendAsync(Request(
            HttpMethod.Get, $"/api/reports/{SavedReportsListingDefinition.Name}/schema", "configured-admin"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.NotFound, configured.StatusCode);
        using var configuredWhoami = await host.Client.SendAsync(Request(
            HttpMethod.Get, "/api/reports/whoami", "configured-admin"), TestContext.Current.CancellationToken);
        var configuredIdentity = await ReadJson(configuredWhoami);
        Assert.False(configuredIdentity.GetProperty("isAdministrator").GetBoolean());
        Assert.Equal("none", configuredIdentity.GetProperty("administratorSource").GetString());
        Assert.True(configuredIdentity.GetProperty("administratorsManagedByApplication").GetBoolean());

        using var hooked = await host.Client.SendAsync(Request(
            HttpMethod.Get, $"/api/reports/{SavedReportsListingDefinition.Name}/schema", "hooked-admin", roles: ["admins"]), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, hooked.StatusCode);
        using var hookedWhoami = await host.Client.SendAsync(Request(
            HttpMethod.Get, "/api/reports/whoami", "hooked-admin", roles: ["admins"]), TestContext.Current.CancellationToken);
        Assert.Equal("application", (await ReadJson(hookedWhoami)).GetProperty("administratorSource").GetString());
        using var lists = await host.Client.SendAsync(Request(
            HttpMethod.Get, "/api/reports/admin/administrators", "hooked-admin", roles: ["admins"]), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, lists.StatusCode);
        Assert.True((await ReadJson(lists)).GetProperty("managedByApplication").GetBoolean());

        // Unauthenticated callers are never put to the application.
        using var anonymous = await host.Client.SendAsync(Request(
            HttpMethod.Get, $"/api/reports/{SavedReportsListingDefinition.Name}/schema", null), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
        Assert.DoesNotContain(null, asked);
        Assert.Contains("configured-admin", asked);
        Assert.Contains("hooked-admin", asked);
    }

    [Fact]
    public async Task The_administrator_policy_answers_when_no_callback_is_registered()
    {
        await using var host = await Start(
            (_, services) => services.AddAuthorization(options =>
                options.AddPolicy("IrAdmins", policy => policy.RequireRole("admins"))),
            administrators: ["configured-admin"],
            settings: new Dictionary<string, string?> { ["InteractiveReport:AdministratorPolicy"] = "IrAdmins" });

        using var configured = await host.Client.SendAsync(Request(
            HttpMethod.Get, $"/api/reports/{SavedReportsListingDefinition.Name}/schema", "configured-admin"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.NotFound, configured.StatusCode);

        using var policyAdmin = await host.Client.SendAsync(Request(
            HttpMethod.Get, $"/api/reports/{SavedReportsListingDefinition.Name}/schema", "policy-admin", roles: ["admins"]), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, policyAdmin.StatusCode);
        using var whoami = await host.Client.SendAsync(Request(
            HttpMethod.Get, "/api/reports/whoami", "policy-admin", roles: ["admins"]), TestContext.Current.CancellationToken);
        var identity = await ReadJson(whoami);
        Assert.Equal("policy", identity.GetProperty("administratorSource").GetString());
        Assert.True(identity.GetProperty("administratorsManagedByApplication").GetBoolean());
    }

    [Fact]
    public async Task An_administrator_callback_failure_is_an_infrastructure_error()
    {
        await using var host = await Start((reports, _) =>
            reports.UseAdministrators((_, _) => throw new InvalidOperationException("directory offline")));

        using var response = await host.Client.SendAsync(Request(
            HttpMethod.Get, $"/api/reports/{SavedReportsListingDefinition.Name}/schema", "anyone"), TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
        var problem = await ReadJson(response);
        Assert.Equal("IR-1005", problem.GetProperty("code").GetString());
        Assert.DoesNotContain("directory offline", problem.ToString());
    }

    [Fact]
    public async Task Administrator_list_is_set_as_a_whole_and_configured_entries_are_untouched()
    {
        const string administrators = "/api/reports/admin/administrators";
        await using var host = await Start(administrators: ["configured-admin"]);
        using var grant = await host.Client.SendAsync(Request(
            HttpMethod.Put, administrators, "configured-admin", new { identities = new[] { "old-admin" } }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.NoContent, grant.StatusCode);

        using var replaced = await host.Client.SendAsync(Request(
            HttpMethod.Put,
            administrators,
            "configured-admin",
            new { identities = new[] { " kept-admin ", "kept-admin", "new-admin" } }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.NoContent, replaced.StatusCode);

        using var listed = await host.Client.SendAsync(Request(HttpMethod.Get, administrators, "configured-admin"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, listed.StatusCode);
        var lists = await ReadJson(listed);
        Assert.False(lists.GetProperty("managedByApplication").GetBoolean());
        Assert.Equal(["configured-admin"], Strings(lists.GetProperty("configured")));
        Assert.Equal(["kept-admin", "new-admin"], Strings(lists.GetProperty("database")));

        // The grants take effect immediately: a listed identity administers, a dropped one is hidden.
        using var newAdmin = await host.Client.SendAsync(Request(HttpMethod.Get, administrators, "new-admin"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, newAdmin.StatusCode);
        using var oldAdmin = await host.Client.SendAsync(Request(HttpMethod.Get, administrators, "old-admin"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.NotFound, oldAdmin.StatusCode);

        // A malformed list changes nothing.
        using var missing = await host.Client.SendAsync(Request(
            HttpMethod.Put, administrators, "configured-admin", new { }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.BadRequest, missing.StatusCode);
        Assert.Equal("IR-1406", (await ReadJson(missing)).GetProperty("code").GetString());
        using var blank = await host.Client.SendAsync(Request(
            HttpMethod.Put, administrators, "configured-admin", new { identities = new[] { "fine", " " } }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.BadRequest, blank.StatusCode);
        Assert.Equal("IR-1402", (await ReadJson(blank)).GetProperty("code").GetString());
        using var unchanged = await host.Client.SendAsync(Request(HttpMethod.Get, administrators, "configured-admin"), TestContext.Current.CancellationToken);
        Assert.Equal(["kept-admin", "new-admin"], Strings((await ReadJson(unchanged)).GetProperty("database")));

        // Emptying the database list is allowed; configuration still names an administrator.
        using var cleared = await host.Client.SendAsync(Request(
            HttpMethod.Put, administrators, "configured-admin", new { identities = Array.Empty<string>() }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.NoContent, cleared.StatusCode);
        using var afterClear = await host.Client.SendAsync(Request(HttpMethod.Get, administrators, "configured-admin"), TestContext.Current.CancellationToken);
        Assert.Empty(Strings((await ReadJson(afterClear)).GetProperty("database")));
    }

    private static string[] Strings(JsonElement array)
        => array.EnumerateArray().Select(element => element.GetString()!).ToArray();

    [Fact]
    public async Task Selecting_a_default_emits_update_global_and_default_actions()
    {
        var seen = new ConcurrentQueue<InteractiveReportAuthorizationRequest>();
        await using var host = await Start((reports, _) =>
        {
            reports.UseAdministrators((_, _) => ValueTask.FromResult(true));
            reports.UseAuthorization((request, _) =>
            {
                seen.Enqueue(request);
                return ValueTask.FromResult(true);
            });
        });
        using var save = await host.Client.SendAsync(Request(
            HttpMethod.Post,
            $"/api/reports/orders/saved",
            "callback-admin",
            new { title = "Candidate", state = new { v = 3 } }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Created, save.StatusCode);
        var id = (await ReadJson(save)).GetProperty("id").GetInt64();
        while (seen.TryDequeue(out _)) { }

        using var select = await host.Client.SendAsync(Request(
            HttpMethod.Put,
            $"/api/reports/{id}",
            "callback-admin",
            new { isDefault = true }), TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, select.StatusCode);
        Assert.Equal(
            [
                InteractiveReportAction.UpdateSavedReport,
                InteractiveReportAction.PublishGlobalReport,
                InteractiveReportAction.SelectDefaultReport,
            ],
            seen.Select(call => call.Action).ToArray());
        Assert.All(seen, call =>
        {
            Assert.True(call.Resource.Candidate!.Public);
            Assert.True(call.Resource.Candidate.Default);
        });
    }

    [Fact]
    public async Task Callback_receives_typed_definition_and_can_narrow_it_before_admin_actions()
    {
        var seen = new ConcurrentQueue<InteractiveReportAction>();
        await using var host = await Start(
            (reports, _) => reports.UseAuthorization((request, _) =>
            {
                seen.Enqueue(request.Action);
                if (request.Action == InteractiveReportAction.CreateSavedReport)
                {
                    var definition = Assert.IsType<SavedReportCandidate>(
                        request.Resource.Candidate);
                    Assert.Equal("orders", definition.ReportName);
                    Assert.True(definition.Public);
                    Assert.True(definition.StateChanged);
                    var table = Assert.Single(definition.State!.Tables!).Value;
                    var filter = Assert.Single(table.Composables!, c => c.Kind == "filter");
                    Assert.IsType<FilterRule>(Assert.Single(filter.Filters!));

                    definition.Public = false;
                    definition.Title = "Server approved";
                    definition.State.Search = "server-normalized";
                }

                return ValueTask.FromResult(true);
            }),
            administrators: ["configured-admin"]);

        using var save = await host.Client.SendAsync(Request(
            HttpMethod.Post,
            $"/api/reports/orders/saved",
            "ordinary-user",
            new
            {
                title = "Client proposal",
                isGlobal = true,
                state = new
                {
                    v = 3,
                    unknownClientMember = "not persisted",
                    activeTable = "orders",
                    tables = new
                    {
                        orders = new
                        {
                            from = "definition",
                            composables = new[]
                            {
                                new
                                {
                                    kind = "filter",
                                    filters = new[] { new { expr = "ID = 1" } },
                                },
                            },
                        },
                    },
                },
            }), TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.Created, save.StatusCode);
        var saved = await ReadJson(save);
        Assert.Equal("Server approved", saved.GetProperty("title").GetString());
        Assert.False(saved.GetProperty("isGlobal").GetBoolean());
        Assert.Equal(
            [InteractiveReportAction.CreateSavedReport],
            seen.ToArray());

        using var load = await host.Client.SendAsync(Request(
            HttpMethod.Get,
            $"/api/reports/orders/{saved.GetProperty("id").GetInt64()}",
            "ordinary-user"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, load.StatusCode);
        var loadedState = (await ReadJson(load)).GetProperty("result").GetProperty("document");
        Assert.Equal(
            "server-normalized",
            loadedState.GetProperty("search").GetString());
        Assert.False(loadedState.TryGetProperty("unknownClientMember", out _));
    }

    [Fact]
    public async Task Save_refuses_a_malformed_body_a_bad_title_and_a_missing_state_with_their_own_codes()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var host = await Start();
        async Task<(HttpStatusCode Status, string? Code)> Save(object body)
        {
            using var response = await host.Client.SendAsync(
                Request(HttpMethod.Post, "/api/reports/orders/saved", "alice", body), ct);
            return (response.StatusCode, response.IsSuccessStatusCode
                ? null
                : (await ReadJson(response)).GetProperty("code").GetString());
        }

        using var malformed = Request(HttpMethod.Post, "/api/reports/orders/saved", "alice");
        malformed.Content = new StringContent("{\"title\":", Encoding.UTF8, "application/json");
        using var rejected = await host.Client.SendAsync(malformed, ct);
        Assert.Equal(HttpStatusCode.BadRequest, rejected.StatusCode);
        Assert.Equal("IR-1300", (await ReadJson(rejected)).GetProperty("code").GetString());

        Assert.Equal((HttpStatusCode.BadRequest, "IR-1301"), await Save(new { state = new { } }));
        Assert.Equal((HttpStatusCode.BadRequest, "IR-1301"), await Save(new { title = "   ", state = new { } }));
        Assert.Equal((HttpStatusCode.BadRequest, "IR-1301"), await Save(new { title = new string('t', 201), state = new { } }));
        Assert.Equal((HttpStatusCode.BadRequest, "IR-1302"), await Save(new { title = "No state" }));
        // The title limit is 200 characters after trimming, and that title is saved.
        Assert.Equal((HttpStatusCode.Created, (string?)null), await Save(new { title = " " + new string('t', 200) + " ", state = new { } }));
    }

    [Fact]
    public async Task Update_and_import_refuse_malformed_and_incomplete_requests_with_their_own_codes()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var host = await Start(administrators: ["admin"]);
        async Task<string?> Code(HttpMethod method, string path, object? body, string? raw = null)
        {
            using var request = Request(method, path, "admin", body);
            if (raw is not null) request.Content = new StringContent(raw, Encoding.UTF8, "application/json");
            using var response = await host.Client.SendAsync(request, ct);
            if (response.IsSuccessStatusCode) return null;
            Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
            return (await ReadJson(response)).GetProperty("code").GetString();
        }

        using var save = await host.Client.SendAsync(
            Request(HttpMethod.Post, "/api/reports/orders/saved", "admin", new { title = "Mine", state = new { } }), ct);
        Assert.Equal(HttpStatusCode.Created, save.StatusCode);
        var update = $"/api/reports/{(await ReadJson(save)).GetProperty("id").GetInt64()}";

        Assert.Equal("IR-1303", await Code(HttpMethod.Put, update, null, "{\"title\":"));
        Assert.Equal("IR-1303", await Code(HttpMethod.Put, update, null, "null"));
        Assert.Equal("IR-1301", await Code(HttpMethod.Put, update, new { title = "  " }));
        Assert.Equal("IR-1301", await Code(HttpMethod.Put, update, new { title = new string('t', 201) }));
        Assert.Null(await Code(HttpMethod.Put, update, new { title = new string('t', 200) }));

        const string import = "/api/reports/admin/orders/documents";
        Assert.Equal("IR-1305", await Code(HttpMethod.Post, import, null, "{\"title\":"));
        Assert.Equal("IR-1306", await Code(HttpMethod.Post, import, new { state = new { } }));
        Assert.Equal("IR-1306", await Code(HttpMethod.Post, import, new { title = new string('t', 201), state = new { } }));
        Assert.Equal("IR-1307", await Code(HttpMethod.Post, import, new { title = "No state" }));
        Assert.Null(await Code(HttpMethod.Post, import, new { title = "Imported", state = new { } }));
    }

    [Fact]
    public async Task An_owner_longer_than_the_stored_column_is_a_validation_failure_not_a_storage_error()
    {
        var ct = TestContext.Current.CancellationToken;
        var owner = new string('o', 401);
        await using var host = await Start((reports, _) =>
            reports.UseAuthorization((request, _) =>
            {
                if (request.Action == InteractiveReportAction.CreateSavedReport)
                    request.Resource.Candidate!.Owner = owner;
                return ValueTask.FromResult(true);
            }),
            administrators: ["admin"]);
        async Task<HttpResponseMessage> Save(string title)
            => await host.Client.SendAsync(
                Request(HttpMethod.Post, "/api/reports/orders/saved", "admin", new { title, state = new { } }), ct);

        using var tooLong = await Save("Reassigned too far");
        Assert.Equal(HttpStatusCode.BadRequest, tooLong.StatusCode);
        Assert.Equal("IR-1304", (await ReadJson(tooLong)).GetProperty("code").GetString());

        owner = "   ";
        using var blank = await Save("Reassigned to nobody");
        Assert.Equal(HttpStatusCode.BadRequest, blank.StatusCode);
        Assert.Equal("IR-1304", (await ReadJson(blank)).GetProperty("code").GetString());

        // 400 characters is what the OWNER column holds on every dialect.
        owner = new string('o', 400);
        using var fits = await Save("Reassigned");
        Assert.Equal(HttpStatusCode.Created, fits.StatusCode);
    }

    [Fact]
    public async Task A_state_that_an_authorizer_removes_is_refused_with_the_routes_own_state_code()
    {
        var ct = TestContext.Current.CancellationToken;
        var remove = false;
        await using var host = await Start((reports, _) =>
            reports.UseAuthorization((request, _) =>
            {
                if (remove && request.Resource.Candidate is { } candidate) candidate.State = null;
                return ValueTask.FromResult(true);
            }),
            administrators: ["admin"]);
        async Task<(HttpStatusCode Status, string? Code)> Send(HttpMethod method, string path, object body)
        {
            using var response = await host.Client.SendAsync(Request(method, path, "admin", body), ct);
            return (response.StatusCode, response.IsSuccessStatusCode
                ? null
                : (await ReadJson(response)).GetProperty("code").GetString());
        }

        using var save = await host.Client.SendAsync(
            Request(HttpMethod.Post, "/api/reports/orders/saved", "admin", new { title = "Kept", state = new { search = "kept" } }), ct);
        Assert.Equal(HttpStatusCode.Created, save.StatusCode);
        var id = (await ReadJson(save)).GetProperty("id").GetInt64();

        // The request carried state each time; the authorizer left the candidate without one.
        // Each route answers with its own code, and none answers IR-1308.
        remove = true;
        Assert.Equal(
            (HttpStatusCode.BadRequest, "IR-1302"),
            await Send(HttpMethod.Post, "/api/reports/orders/saved", new { title = "Emptied", state = new { } }));
        Assert.Equal(
            (HttpStatusCode.BadRequest, "IR-1302"),
            await Send(HttpMethod.Put, $"/api/reports/{id}", new { title = "Renamed", state = new { } }));
        Assert.Equal(
            (HttpStatusCode.BadRequest, "IR-1302"),
            await Send(HttpMethod.Put, $"/api/reports/{id}", new { title = "Renamed" }));
        Assert.Equal(
            (HttpStatusCode.BadRequest, "IR-1307"),
            await Send(HttpMethod.Post, "/api/reports/admin/orders/documents", new { title = "Imported", state = new { } }));

        // Nothing was stored or changed by the refused requests.
        remove = false;
        using var load = await host.Client.SendAsync(Request(HttpMethod.Get, $"/api/reports/orders/{id}", "admin"), ct);
        Assert.Equal(HttpStatusCode.OK, load.StatusCode);
        var loaded = (await ReadJson(load)).GetProperty("result");
        Assert.Equal("kept", loaded.GetProperty("document").GetProperty("search").GetString());
        using var list = await host.Client.SendAsync(Request(HttpMethod.Get, "/api/reports/orders", "admin"), ct);
        var titles = (await ReadJson(list)).EnumerateArray().Select(item => item.GetProperty("title").GetString()).ToList();
        Assert.Contains("Kept", titles);
        Assert.DoesNotContain(titles, title => title is "Emptied" or "Renamed" or "Imported");
    }

    [Fact]
    public async Task Authorization_mutation_is_validated_before_any_definition_is_stored()
    {
        long? proposedId = null;
        await using var host = await Start((reports, _) =>
            reports.UseAuthorization((request, _) =>
            {
                if (request.Action == InteractiveReportAction.CreateSavedReport)
                {
                    proposedId = request.Resource.Candidate!.Id;
                    request.Resource.Candidate.State = new ReportState
                    {
                        ActiveTable = "broken",
                        Tables = new()
                        {
                            ["broken"] = new ReportTable
                            {
                                Composables =
                                [
                                    new TableComposable { Kind = "group", By = ["ORDER_ID"] },
                                ],
                            },
                        },
                    };
                }
                return ValueTask.FromResult(true);
            }));

        using var save = await host.Client.SendAsync(Request(
            HttpMethod.Post,
            $"/api/reports/orders/saved",
            "ordinary-user",
            new { title = "Invalid after authorization", state = new { } }), TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, save.StatusCode);
        Assert.NotNull(proposedId);
        using var load = await host.Client.SendAsync(Request(
            HttpMethod.Get,
            $"/api/reports/orders/{proposedId}",
            "ordinary-user"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.NotFound, load.StatusCode);
    }

    [Fact]
    public async Task Update_definition_has_effective_metadata_but_only_client_authored_state()
    {
        var updateInspected = false;
        await using var host = await Start((reports, _) =>
            reports.UseAuthorization((request, _) =>
            {
                if (request.Action == InteractiveReportAction.UpdateSavedReport)
                {
                    var definition = request.Resource.Candidate!;
                    Assert.Equal(request.Resource.SavedReport!.Id, definition.Id);
                    Assert.Equal("Client update", definition.Title);
                    Assert.False(definition.Public);
                    Assert.False(definition.Default);
                    Assert.Equal("ordinary-user", definition.Owner);
                    Assert.False(definition.StateChanged);
                    Assert.Null(definition.State);

                    definition.Title = "Server update";
                    updateInspected = true;
                }
                return ValueTask.FromResult(true);
            }));

        using var save = await host.Client.SendAsync(Request(
            HttpMethod.Post,
            $"/api/reports/orders/saved",
            "ordinary-user",
            new { title = "Original", state = new { v = 3, search = "untouched" } }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Created, save.StatusCode);
        var id = (await ReadJson(save)).GetProperty("id").GetInt64();
        var store = host.Services.GetRequiredService<ISavedReportStore>();
        var stateBefore = (await store.Get(id, TestContext.Current.CancellationToken))!.StateJson;

        using var update = await host.Client.SendAsync(Request(
            HttpMethod.Put,
            $"/api/reports/{id}",
            "ordinary-user",
            new { title = "Client update" }), TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, update.StatusCode);
        Assert.True(updateInspected);
        Assert.Equal("Server update", (await ReadJson(update)).GetProperty("title").GetString());
        Assert.Equal(stateBefore, (await store.Get(id, TestContext.Current.CancellationToken))!.StateJson);
    }

    [Fact]
    public async Task Privilege_added_during_authorization_emits_its_own_action()
    {
        var seen = new ConcurrentQueue<InteractiveReportAction>();
        await using var host = await Start((reports, _) =>
        {
            reports.UseAdministrators((_, _) => ValueTask.FromResult(true));
            reports.UseAuthorization((request, _) =>
            {
                seen.Enqueue(request.Action);
                if (request.Action == InteractiveReportAction.CreateSavedReport)
                    request.Resource.Candidate!.Public = true;
                return ValueTask.FromResult(true);
            });
        });

        using var save = await host.Client.SendAsync(Request(
            HttpMethod.Post,
            $"/api/reports/orders/saved",
            "ordinary-user",
            new { title = "Escalated in stages", state = new { v = 3 } }), TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.Created, save.StatusCode);
        Assert.Equal(
            [
                InteractiveReportAction.CreateSavedReport,
                InteractiveReportAction.PublishGlobalReport,
            ],
            seen.ToArray());
        var result = await ReadJson(save);
        Assert.True(result.GetProperty("isGlobal").GetBoolean());
    }

    [Fact]
    public async Task Stored_state_is_served_through_the_current_state_model()
    {
        // One model serves every document: a stored row is bound and re-serialized on read, so
        // members outside the current state model are not echoed back. Documents are not kept
        // readable across state-model changes.
        await using var host = await Start();
        var report = new SavedReport
        {
            Id = 0,
            ReportName = "orders",
            Title = "Historical",
            Owner = "ordinary-user",
            StateJson = "{\"search\":\"kept\",\"foreignShape\":{\"dropped\":true}}",
        };
        await host.Services.GetRequiredService<ISavedReportStore>().Create(report, TestContext.Current.CancellationToken);

        using var load = await host.Client.SendAsync(Request(
            HttpMethod.Get,
            $"/api/reports/orders/{report.Id}",
            "ordinary-user"), TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, load.StatusCode);
        var state = (await ReadJson(load)).GetProperty("result").GetProperty("document");
        Assert.Equal("kept", state.GetProperty("search").GetString());
        Assert.False(state.TryGetProperty("foreignShape", out _));
    }

    [Fact]
    public async Task Missing_authorizer_fails_closed_only_for_administrator_required_actions()
    {
        await using var host = await Start();

        using var privateSave = await host.Client.SendAsync(Request(
            HttpMethod.Post,
            $"/api/reports/orders/saved",
            "ordinary-user",
            new { title = "Mine", state = new { v = 3 } }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Created, privateSave.StatusCode);

        using var globalSave = await host.Client.SendAsync(Request(
            HttpMethod.Post,
            $"/api/reports/orders/saved",
            "ordinary-user",
            new { title = "Global", isGlobal = true, state = new { v = 3 } }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Forbidden, globalSave.StatusCode);

        using var listing = await host.Client.SendAsync(Request(
            HttpMethod.Get,
            $"/api/reports/{SavedReportsListingDefinition.Name}/schema",
            "ordinary-user"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.NotFound, listing.StatusCode);
    }

    [Fact]
    public async Task The_fallback_administrator_list_grants_and_operation_authorizers_still_narrow()
    {
        await using var host = await Start(
            (reports, _) => reports.UseAuthorization((request, _) =>
                ValueTask.FromResult(request.User.IsInRole("release"))),
            administrators: ["configured-admin"]);

        using var nonListed = await host.Client.SendAsync(Request(
            HttpMethod.Post,
            $"/api/reports/orders/saved",
            "not-listed",
            new { title = "Rejected", isGlobal = true, state = new { v = 3 } },
            roles: ["release"]), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Forbidden, nonListed.StatusCode);

        using var restrictedAdmin = await host.Client.SendAsync(Request(
            HttpMethod.Post,
            $"/api/reports/orders/saved",
            "configured-admin",
            new { title = "Restricted", isGlobal = true, state = new { v = 3 } }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Forbidden, restrictedAdmin.StatusCode);

        using var allowedAdmin = await host.Client.SendAsync(Request(
            HttpMethod.Post,
            $"/api/reports/orders/saved",
            "configured-admin",
            new { title = "Allowed", isGlobal = true, state = new { v = 3 } },
            roles: ["release"]), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Created, allowedAdmin.StatusCode);
    }

    [Fact]
    public async Task Native_AspNetCore_resource_handler_can_grant_actions()
    {
        var handler = new RecordingHandler(
            InteractiveReportAction.ReadSavedReport,
            InteractiveReportAction.CreateSavedReport,
            InteractiveReportAction.PublishGlobalReport);
        await using var host = await Start((reports, services) =>
        {
            reports.UseAdministrators((_, _) => ValueTask.FromResult(true));
            reports.UseAspNetCoreAuthorization();
            services.AddSingleton<IAuthorizationHandler>(handler);
        });

        using var response = await host.Client.SendAsync(Request(
            HttpMethod.Post,
            $"/api/reports/orders/saved",
            "native-admin",
            new { title = "Native", isGlobal = true, state = new { v = 3 } }), TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.Created, response.StatusCode);
        Assert.Equal(
            [
                InteractiveReportAction.CreateSavedReport,
                InteractiveReportAction.PublishGlobalReport,
            ],
            handler.Seen.Select(item => item.Action).ToArray());
        Assert.All(handler.Seen, item => Assert.Equal("orders", item.Resource.ReportName));
    }

    [Fact]
    public async Task Callback_can_delegate_to_an_AspNetCore_policy()
    {
        await using var host = await Start((reports, services) =>
        {
            services.AddAuthorization(options =>
                options.AddPolicy("CanQuery", policy => policy.RequireRole("query")));
            reports.UseAuthorization(async (request, _) =>
            {
                if (request.Action == InteractiveReportAction.ReadSavedReport) return true;
                if (request.Action != InteractiveReportAction.Query) return false;
                var authorization = request.RequestServices.GetRequiredService<IAuthorizationService>();
                return (await authorization.AuthorizeAsync(
                    request.User,
                    request.Resource,
                    "CanQuery")).Succeeded;
            });
        });

        using var allowed = await host.Client.SendAsync(Request(
            HttpMethod.Post,
            "/api/reports/orders/query",
            "query-user",
            new { v = 3 },
            roles: ["query"]), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, allowed.StatusCode);

        using var denied = await host.Client.SendAsync(Request(
            HttpMethod.Post,
            "/api/reports/orders/query",
            "other-user",
            new { v = 3 }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Forbidden, denied.StatusCode);
    }

    [Theory]
    [InlineData(false, HttpStatusCode.Forbidden)]
    [InlineData(true, HttpStatusCode.InternalServerError)]
    public async Task Expected_denial_and_unexpected_failure_are_distinct(
        bool unexpected,
        HttpStatusCode expected)
    {
        await using var host = await Start((reports, _) =>
            reports.UseAuthorization((_, _) => unexpected
                ? throw new InvalidOperationException("authorization store unavailable")
                : throw new InteractiveReportAuthorizationDeniedException()));

        using var response = await host.Client.SendAsync(Request(
            HttpMethod.Post,
            "/api/reports/orders/query",
            "query-user",
            new { v = 3 }), TestContext.Current.CancellationToken);

        Assert.Equal(expected, response.StatusCode);
    }

    [Fact]
    public async Task An_unregistered_report_policy_is_evaluated_per_request_and_its_failure_is_sanitized()
    {
        // A policy the provider does not know at startup only warns: a dynamic provider may
        // resolve it later. When it is still unknown at request time, the failure is sanitized.
        await using var host = await Start((_, services) =>
        {
            services.AddAuthorization(options =>
                options.AddPolicy("Known", policy => policy.RequireAssertion(_ => true)));
            services.PostConfigure<InteractiveReportOptions>(options =>
                options.Reports["orders"].Authorization = new ReportAuthorization
                {
                    Policy = "MissingPolicyInfrastructure",
                });
        });

        using var response = await host.Client.SendAsync(Request(
            HttpMethod.Get, "/api/reports/orders/schema", "policy-user"), TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.InternalServerError, response.StatusCode);
        var problem = await ReadJson(response);
        Assert.Equal("IR-1005", problem.GetProperty("code").GetString());
        Assert.Equal("Report authorization failed", problem.GetProperty("title").GetString());
        Assert.False(string.IsNullOrWhiteSpace(problem.GetProperty("description").GetString()));
        Assert.False(string.IsNullOrWhiteSpace(problem.GetProperty("traceId").GetString()));
        Assert.DoesNotContain("MissingPolicyInfrastructure", problem.ToString());
    }

    [Fact]
    public async Task Id_only_routes_report_a_hidden_family_exactly_like_a_missing_row()
    {
        // The built-in listing is administrators-only, so its family is hidden from everyone
        // else; an explicitly saved listing document gives an outsider an id to probe.
        await using var host = await Start(administrators: ["admin"]);
        var hiddenId = await ReportDocumentTestIds.Default(host.Services, "__saved-reports");

        foreach (var (method, path, body) in new (HttpMethod, string, object?)[]
                 {
                     (HttpMethod.Put, "/api/reports/{0}", new { title = "probe" }),
                     (HttpMethod.Delete, "/api/reports/{0}", null),
                     (HttpMethod.Get, "/api/reports/admin/saved/{0}/document", null),
                 })
        {
            using var hidden = await host.Client.SendAsync(Request(
                method, string.Format(path, hiddenId), "outsider", body), TestContext.Current.CancellationToken);
            using var missing = await host.Client.SendAsync(Request(
                method, string.Format(path, 987654321), "outsider", body), TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.NotFound, hidden.StatusCode);
            Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);
            Assert.Equal("IR-1002", (await ReadJson(hidden)).GetProperty("code").GetString());
            Assert.Equal("IR-1002", (await ReadJson(missing)).GetProperty("code").GetString());
        }
    }

    [Fact]
    public async Task A_private_document_reads_exactly_like_a_missing_one_to_another_user()
    {
        // Within a family both callers may see, a document one of them may not read must not be
        // distinguishable from an id that was never assigned: same status, same code.
        await using var host = await Start();
        using var save = await host.Client.SendAsync(Request(
            HttpMethod.Post,
            "/api/reports/orders/saved",
            "alice",
            new { title = "Alice only", state = new { } }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Created, save.StatusCode);
        var id = (await ReadJson(save)).GetProperty("id").GetInt64();

        using var hidden = await host.Client.SendAsync(Request(
            HttpMethod.Get, $"/api/reports/orders/{id}", "bob"), TestContext.Current.CancellationToken);
        using var missing = await host.Client.SendAsync(Request(
            HttpMethod.Get, "/api/reports/orders/987654321", "bob"), TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.NotFound, hidden.StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, missing.StatusCode);
        Assert.Equal("IR-1002", (await ReadJson(hidden)).GetProperty("code").GetString());
        Assert.Equal("IR-1002", (await ReadJson(missing)).GetProperty("code").GetString());
    }

    [Fact]
    public async Task The_catalogue_is_empty_for_a_caller_who_may_see_nothing()
    {
        await using var host = await Start((reports, _) =>
            reports.UseAuthorization((request, _) => ValueTask.FromResult(
                request.User.FindFirstValue(ClaimTypes.NameIdentifier) == "insider")));

        using var insider = await host.Client.SendAsync(Request(HttpMethod.Get, "/api/reports", "insider"), TestContext.Current.CancellationToken);
        using var outsider = await host.Client.SendAsync(Request(HttpMethod.Get, "/api/reports", "outsider"), TestContext.Current.CancellationToken);
        using var anonymous = await host.Client.SendAsync(Request(HttpMethod.Get, "/api/reports", null), TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, insider.StatusCode);
        Assert.Single((await ReadJson(insider)).EnumerateArray());
        // Every hidden entry is dropped one at a time; nothing visible is an empty catalogue,
        // not a not-found. No caller at all is still told to sign in.
        Assert.Equal(HttpStatusCode.OK, outsider.StatusCode);
        Assert.Empty((await ReadJson(outsider)).EnumerateArray());
        Assert.Equal(HttpStatusCode.Unauthorized, anonymous.StatusCode);
    }

    [Fact]
    public async Task Bodies_not_declared_as_json_are_refused_before_any_handler_runs()
    {
        // Every body-reading route declares Accepts("application/json"); the framework enforces
        // it with a 415 before the handler, so a cross-site HTML form (form or text content types
        // only, without a CORS preflight) can never reach a body reader on a cookie-auth host.
        await using var host = await Start();

        foreach (var (method, path) in new (HttpMethod, string)[]
                 {
                     (HttpMethod.Post, "/api/reports/orders/query"),
                     (HttpMethod.Post, "/api/reports/orders/lov"),
                     (HttpMethod.Post, "/api/download/orders/csv"),
                     (HttpMethod.Put, "/api/reports/admin/administrators"),
                     (HttpMethod.Post, $"/api/reports/orders/saved"),
                 })
        {
            using var request = new HttpRequestMessage(method, path)
            {
                Content = new StringContent("{}", Encoding.UTF8, "text/plain"),
            };
            request.Headers.Add("X-Test-Identity", "anyone");
            using var refused = await host.Client.SendAsync(request, TestContext.Current.CancellationToken);

            Assert.Equal(HttpStatusCode.UnsupportedMediaType, refused.StatusCode);
        }

        using var accepted = await host.Client.SendAsync(Request(
            HttpMethod.Post, "/api/reports/orders/query", null, new { }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.OK, accepted.StatusCode);
    }

    [Fact]
    public async Task Bodies_without_a_content_type_are_refused_on_every_route_that_reads_one()
    {
        // A POST with no Content-Type is a simple request: a page on a sibling subdomain can send
        // it with the signed-in person's SameSite=Lax cookie and no CORS preflight. Routing's
        // Accepts check lets a missing content type through, so the routes refuse it themselves.
        await using var host = await Start(administrators: ["admin"]);
        var savedId = await CreateSavedReport(host);

        var answers = new List<string>();
        foreach (var (method, path, body) in BodyRoutes(savedId))
        {
            using var response = await SendBody(host, method, path, body, contentType: null);
            answers.Add($"{method} {path}: {(int)response.StatusCode}");
            if (response.StatusCode == HttpStatusCode.UnsupportedMediaType)
                Assert.Equal("IR-1103", (await ReadJson(response)).GetProperty("code").GetString());
        }

        Assert.All(answers, answer => Assert.EndsWith(": 415", answer));
    }

    [Fact]
    public async Task Bodies_declared_as_json_reach_every_route_and_other_bodies_do_not()
    {
        await using var host = await Start(administrators: ["admin"]);
        var savedId = await CreateSavedReport(host);

        foreach (var contentType in new[] { "application/json", "application/json; charset=utf-8" })
        {
            foreach (var (method, path, body) in BodyRoutes(savedId))
            {
                using var accepted = await SendBody(host, method, path, body, contentType);
                Assert.True(
                    accepted.IsSuccessStatusCode,
                    $"{method} {path} as {contentType} answered {(int)accepted.StatusCode}");
            }
        }

        foreach (var (method, path, body) in BodyRoutes(savedId))
        {
            using var refused = await SendBody(host, method, path, body, "text/plain");
            Assert.True(
                refused.StatusCode == HttpStatusCode.UnsupportedMediaType,
                $"{method} {path} as text/plain answered {(int)refused.StatusCode}");
        }

        using var deleted = await host.Client.SendAsync(Request(
            HttpMethod.Delete, $"/api/reports/{savedId}", "admin"), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.NoContent, deleted.StatusCode);
    }

    /// <summary>Every mapped route that reads a request body, with a body each one accepts.</summary>
    private static IEnumerable<(HttpMethod Method, string Path, object Body)> BodyRoutes(long savedId)
    {
        yield return (HttpMethod.Post, "/api/reports/orders/query", new { });
        yield return (HttpMethod.Post, "/api/reports/orders/lov",
            new { document = new { }, table = "definition", column = "LABEL" });
        yield return (HttpMethod.Post, "/api/download/orders/csv", new { });
        yield return (HttpMethod.Post, "/api/reports/orders/saved",
            new { title = $"Saved {Guid.NewGuid():N}", state = new { v = 3 } });
        yield return (HttpMethod.Put, $"/api/reports/{savedId}", new { title = $"Renamed {Guid.NewGuid():N}" });
        yield return (HttpMethod.Put, "/api/reports/admin/administrators", new { identities = new[] { "admin" } });
        yield return (HttpMethod.Post, "/api/reports/admin/orders/documents",
            new { title = $"Uploaded {Guid.NewGuid():N}", state = new { v = 3 } });
    }

    private static async Task<long> CreateSavedReport(RunningHost host)
    {
        using var created = await host.Client.SendAsync(Request(
            HttpMethod.Post,
            "/api/reports/orders/saved",
            "admin",
            new { title = $"Target {Guid.NewGuid():N}", state = new { v = 3 } }), TestContext.Current.CancellationToken);
        Assert.Equal(HttpStatusCode.Created, created.StatusCode);
        return (await ReadJson(created)).GetProperty("id").GetInt64();
    }

    /// <summary>Sends a JSON body as the administrator, declared with exactly the given content type or none.</summary>
    private static async Task<HttpResponseMessage> SendBody(
        RunningHost host,
        HttpMethod method,
        string path,
        object body,
        string? contentType)
    {
        using var request = new HttpRequestMessage(method, path)
        {
            Content = new ByteArrayContent(JsonSerializer.SerializeToUtf8Bytes(body)),
        };
        if (contentType is not null)
            request.Content.Headers.ContentType = MediaTypeHeaderValue.Parse(contentType);
        request.Headers.Add("X-Test-Identity", "admin");
        return await host.Client.SendAsync(request, TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task Download_reports_structural_nulls_as_the_coded_validation_400()
    {
        await using var host = await Start();
        using var request = new HttpRequestMessage(HttpMethod.Post, "/api/download/orders/csv")
        {
            Content = new StringContent(
                """{"activeTable":"a","tables":{"a":null}}""", Encoding.UTF8, "application/json"),
        };

        using var response = await host.Client.SendAsync(request, TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        var error = await ReadJson(response);
        Assert.Equal("IR-1201", error.GetProperty("code").GetString());
        Assert.Contains("tables.a", error.GetProperty("details").GetString());
    }

    private static async Task<RunningHost> Start(
        Action<InteractiveReportBuilder, IServiceCollection>? configure = null,
        IReadOnlyList<string>? administrators = null,
        IReadOnlyDictionary<string, string?>? settings = null)
    {
        var tempRoot = Directory.CreateTempSubdirectory("interactive-report-authorization-").FullName;
        var dataPath = Path.Combine(tempRoot, "data.db");
        var connectionString = $"Data Source={dataPath};Pooling=False";
        await using (var connection = new SqliteConnection(connectionString))
        {
            await connection.OpenAsync();
            await using var command = connection.CreateCommand();
            command.CommandText = "CREATE TABLE ORDERS (ID INTEGER PRIMARY KEY, LABEL TEXT NOT NULL);"
                                  + "INSERT INTO ORDERS (ID, LABEL) VALUES (1, 'first');";
            await command.ExecuteNonQueryAsync();
        }

        var builder = WebApplication.CreateBuilder(new WebApplicationOptions
        {
            ContentRootPath = tempRoot,
            EnvironmentName = Environments.Development,
        });
        builder.Logging.ClearProviders();
        builder.WebHost.UseUrls("http://127.0.0.1:0");
        var configuration = new Dictionary<string, string?>
        {
            ["InteractiveReport:Reports:orders:Connection"] = "Data",
            ["InteractiveReport:Reports:orders:Dialect"] = "Sqlite",
            ["InteractiveReport:Reports:orders:Sql"] = "SELECT ID, LABEL FROM ORDERS",
            ["InteractiveReport:Reports:orders:Authorization:AllowAnonymous"] = "true",
            ["InteractiveReport:SavedReports:Connection"] = "Data",
            ["InteractiveReport:WhoamiEnabled"] = "true",
        };
        if (administrators is not null)
        {
            for (var i = 0; i < administrators.Count; i++)
                configuration[$"InteractiveReport:Administrators:{i}"] = administrators[i];
        }
        foreach (var (key, value) in settings ?? new Dictionary<string, string?>())
            configuration[key] = value;
        builder.Configuration.AddInMemoryCollection(configuration);

        var reports = builder.Services
            .AddInteractiveReports(builder.Configuration)
            .AddConnection("Data", _ => new SqliteConnection(connectionString));
        configure?.Invoke(reports, builder.Services);
        builder.Services.AddInteractiveReportFileDownload();

        var app = builder.Build();
        app.Use(async (context, next) =>
        {
            if (context.Request.Headers.TryGetValue("X-Test-Identity", out var identity)
                && !string.IsNullOrEmpty(identity))
            {
                var claims = new List<Claim> { new(ClaimTypes.NameIdentifier, identity!) };
                foreach (var role in context.Request.Headers["X-Test-Role"])
                    claims.Add(new Claim(ClaimTypes.Role, role!));
                context.User = new ClaimsPrincipal(new ClaimsIdentity(
                    claims,
                    authenticationType: "AuthorizationTest"));
            }
            await next();
        });
        app.MapInteractiveReportJson("/api/reports");
        app.MapInteractiveReportFileDownload("/api/download");
        await app.StartAsync();

        var address = app.Services.GetRequiredService<IServer>()
            .Features.Get<IServerAddressesFeature>()!.Addresses.Single();
        var ordersId = await ReportDocumentTestIds.Default(app.Services, "orders");
        return new RunningHost(
            app,
            new HttpClient { BaseAddress = new Uri(address) },
            tempRoot,
            ordersId);
    }

    private static HttpRequestMessage Request(
        HttpMethod method,
        string path,
        string? identity,
        object? body = null,
        IReadOnlyCollection<string>? roles = null)
    {
        var request = new HttpRequestMessage(method, path);
        if (identity is not null) request.Headers.Add("X-Test-Identity", identity);
        if (roles is not null)
        {
            foreach (var role in roles) request.Headers.Add("X-Test-Role", role);
        }
        if (body is not null) request.Content = JsonContent.Create(body);
        return request;
    }

    private static async Task<JsonElement> ReadJson(HttpResponseMessage response)
    {
        await using var stream = await response.Content.ReadAsStreamAsync();
        using var document = await JsonDocument.ParseAsync(stream);
        return document.RootElement.Clone();
    }

    private sealed class RecordingHandler(params InteractiveReportAction[] allowed)
        : AuthorizationHandler<
            InteractiveReportAuthorizationRequirement,
            InteractiveReportAuthorizationResource>
    {
        private readonly HashSet<InteractiveReportAction> _allowed = [.. allowed];
        public ConcurrentQueue<(
            InteractiveReportAction Action,
            InteractiveReportAuthorizationResource Resource)> Seen
            { get; } = new();

        protected override Task HandleRequirementAsync(
            AuthorizationHandlerContext context,
            InteractiveReportAuthorizationRequirement requirement,
            InteractiveReportAuthorizationResource resource)
        {
            Seen.Enqueue((requirement.Action, resource));
            if (_allowed.Contains(requirement.Action)) context.Succeed(requirement);
            return Task.CompletedTask;
        }
    }

    private sealed class RunningHost(
        WebApplication app,
        HttpClient client,
        string tempRoot,
        long ordersId) : IAsyncDisposable
    {
        public HttpClient Client { get; } = client;
        public IServiceProvider Services => app.Services;
        public long OrdersId { get; } = ordersId;

        public async ValueTask DisposeAsync()
        {
            Client.Dispose();
            await app.StopAsync();
            await app.DisposeAsync();
            SqliteConnection.ClearAllPools();
            if (Directory.Exists(tempRoot)) Directory.Delete(tempRoot, recursive: true);
        }
    }

    /// <summary>A request body whose length the client cannot know, so it is sent chunked.</summary>
    private sealed class UnknownLengthStream(byte[] content) : Stream
    {
        private readonly MemoryStream _inner = new(content, writable: false);

        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => false;
        public override long Length => throw new NotSupportedException();
        public override long Position
        {
            get => throw new NotSupportedException();
            set => throw new NotSupportedException();
        }

        public override int Read(byte[] buffer, int offset, int count) => _inner.Read(buffer, offset, count);
        public override void Flush() { }
        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
    }
}
