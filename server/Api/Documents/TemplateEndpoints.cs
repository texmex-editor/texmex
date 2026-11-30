using System.Text;
using Microsoft.EntityFrameworkCore;
using Npgsql;
using TexMex.Api.Auth;
using TexMex.Api.Models;
using TexMex.Data.Schemas;
using TexMex.Data.Services;
using TexMex.WebSockets;

namespace TexMex.Api.Documents;

public static class TemplateEndpoints
{
    private const int MaxFileBytes = 10 * 1024 * 1024;
    private const int MaxTemplateBytes = 50 * 1024 * 1024;

    public static void MapTemplateEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/templates").WithTags("Templates");

        group.MapGet("/", async (string? category, TemplateService templates, UserService users, HttpContext context) =>
        {
            var user = await AuthHelper.GetCurrentUserAsync(context, users);
            if (user is null) return Unauthenticated();

            return Results.Ok(await templates.GetVisibleToUserAsync(user.Id, category));
        }).Produces<IEnumerable<TemplateListResponse>>().Produces(StatusCodes.Status401Unauthorized);

        group.MapGet("/categories", () => Results.Ok(TemplateCategories.Allowed))
            .Produces<IReadOnlyList<string>>();

        group.MapGet("/{id:guid}", async (Guid id, TemplateService templates, UserService users, HttpContext context) =>
        {
            var user = await AuthHelper.GetCurrentUserAsync(context, users);
            if (user is null) return Unauthenticated();

            var template = await templates.GetByIdAsync(id);
            if (template is null || !TemplateService.CanUse(template, user.Id, await templates.GetWorkspaceOwnersAsync(user.Id)))
                return NotFound();

            return Results.Ok(ToResponse(template));
        }).Produces<TemplateResponse>()
          .Produces(StatusCodes.Status401Unauthorized).Produces(StatusCodes.Status404NotFound);

        var manage = group.MapGroup("/{id:guid}").AddEndpointFilter(async (invocation, next) =>
        {
            var context = invocation.HttpContext;
            var templates = context.RequestServices.GetRequiredService<TemplateService>();
            var user = await AuthHelper.GetCurrentUserAsync(context, context.RequestServices.GetRequiredService<UserService>());
            if (user is null) return Unauthenticated();

            var id = Guid.Parse(context.Request.RouteValues["id"]!.ToString()!);
            var template = await templates.GetByIdAsync(id);
            if (template is null) return NotFound();

            var workspaceOwners = await templates.GetWorkspaceOwnersAsync(user.Id);
            if (template.WorkspaceId is not null && !TemplateService.CanUse(template, user.Id, workspaceOwners))
                return NotFound();
            if (!TemplateService.CanManage(template, user.Id, workspaceOwners))
                return Forbidden();

            context.Features.Set(new TemplateAccess(template, user.Id, workspaceOwners));
            try
            {
                return await next(invocation);
            }
            catch (DbUpdateConcurrencyException)
            {
                return Results.Problem(detail: "The template changed. Refresh and try again.", statusCode: 409);
            }
            catch (DbUpdateException ex) when (ex.InnerException is PostgresException
                { SqlState: PostgresErrorCodes.ForeignKeyViolation or PostgresErrorCodes.UniqueViolation })
            {
                return Results.Problem(detail: "The template, workspace, or draft changed. Try again.", statusCode: 409);
            }
        });

        manage.MapDelete("/", async (Guid id, TemplateService templates, HttpContext context) =>
        {
            var template = context.Features.Get<TemplateAccess>()!.Template;
            var connectedDrafts = await templates.GetConnectedDraftOwnersAsync(id);
            await templates.DeleteAsync(template);
            await Task.WhenAll(connectedDrafts.Select(d => YjsRelayMiddleware.DisconnectClient(d.Id, d.OwnerId)));
            return Results.Ok(new { message = "Template deleted" });
        }).Produces(StatusCodes.Status200OK)
          .Produces(StatusCodes.Status401Unauthorized).Produces(StatusCodes.Status403Forbidden)
          .Produces(StatusCodes.Status404NotFound).Produces(StatusCodes.Status409Conflict);

        manage.MapPatch("/", async (Guid id, UpdateTemplateRequest request, TemplateService templates, HttpContext context) =>
        {
            var (template, userId, workspaceOwners) = context.Features.Get<TemplateAccess>()!;
            if (request.Category is not null && !TemplateCategories.IsAllowed(request.Category))
                return InvalidCategory(request.Category);
            if (request.Title is not null && string.IsNullOrWhiteSpace(request.Title))
                return Results.Problem(detail: "Title is required.", statusCode: 400);

            var workspaceId = request.ChangeWorkspace || request.WorkspaceId is not null
                ? request.WorkspaceId : template.WorkspaceId;
            var isPublic = request.IsPublic ?? (workspaceId is null && template.IsPublic);
            if (workspaceId is not null && isPublic)
                return Results.Problem(detail: "Workspace templates are visible to workspace members.", statusCode: 400);
            if ((workspaceId != template.WorkspaceId || isPublic != template.IsPublic) &&
                !TemplateService.CanChangeScope(template, userId, workspaceOwners))
                return Forbidden();
            if (workspaceId is Guid destination && !workspaceOwners.ContainsKey(destination))
                return Results.Problem(detail: "Workspace not found", statusCode: 404);

            var workspaceChanged = workspaceId != template.WorkspaceId;
            var updated = await templates.UpdateUserTemplateAsync(template, request, userId, workspaceId, isPublic);
            if (workspaceChanged)
            {
                var connectedDrafts = await templates.GetConnectedDraftOwnersAsync(id);
                foreach (var draft in connectedDrafts)
                {
                    var draftWorkspaces = await templates.GetWorkspaceOwnersAsync(draft.OwnerId);
                    if (!TemplateService.CanManage(updated, draft.OwnerId, draftWorkspaces))
                        await YjsRelayMiddleware.DisconnectClient(draft.Id, draft.OwnerId);
                }
            }
            return Results.Ok(TemplateService.ToListResponse(updated, userId, workspaceOwners));
        }).Produces<TemplateListResponse>()
          .Produces(StatusCodes.Status400BadRequest).Produces(StatusCodes.Status401Unauthorized)
          .Produces(StatusCodes.Status403Forbidden).Produces(StatusCodes.Status404NotFound).Produces(StatusCodes.Status409Conflict);

        manage.MapPost("/draft", async (Guid id, TemplateService templates, DocumentService documents, HttpContext context) =>
        {
            var (template, userId, _) = context.Features.Get<TemplateAccess>()!;
            var draft = await templates.GetDraftAsync(id, userId);
            if (draft is null)
                draft = await documents.CreateFromTemplateAsync(userId, template.Title, template, isTemplateDraft: true);
            else if (draft.Title != template.Title)
            {
                draft.Title = template.Title;
                await documents.UpdateAsync(draft);
            }
            return Results.Ok(new TemplateDraftResponse(draft.Id, draft.Entrypoint));
        }).Produces<TemplateDraftResponse>()
          .Produces(StatusCodes.Status401Unauthorized).Produces(StatusCodes.Status403Forbidden)
          .Produces(StatusCodes.Status404NotFound).Produces(StatusCodes.Status409Conflict);

        manage.MapPut("/draft/{draftId:guid}", async (Guid id, Guid draftId, TemplateService templates, DocumentService documents, HttpContext context) =>
        {
            var (template, userId, _) = context.Features.Get<TemplateAccess>()!;
            var draft = await templates.GetDraftAsync(id, userId);
            if (draft is null || draft.Id != draftId)
                return Results.Problem(detail: "Template draft not found", statusCode: 404);
            if (draft.TemplateDraftRevision != template.Revision)
                return Results.Problem(detail: "This template has a newer published version. Discard your draft to start from the latest version.", statusCode: 409);

            var (snapshot, error) = await ReadSnapshotAsync(documents, draft, selectedIds: null);
            if (error is not null) return error;

            await templates.PublishDraftAsync(template, draft, snapshot!.Content, snapshot.Files);
            return Results.NoContent();
        }).Produces(StatusCodes.Status204NoContent)
          .Produces(StatusCodes.Status400BadRequest).Produces(StatusCodes.Status401Unauthorized)
          .Produces(StatusCodes.Status403Forbidden).Produces(StatusCodes.Status404NotFound).Produces(StatusCodes.Status409Conflict)
          .Produces(StatusCodes.Status413PayloadTooLarge).Produces(StatusCodes.Status422UnprocessableEntity);

        manage.MapDelete("/draft/{draftId:guid}", async (Guid id, Guid draftId, TemplateService templates, DocumentService documents, HttpContext context) =>
        {
            var (_, userId, _) = context.Features.Get<TemplateAccess>()!;
            var draft = await templates.GetDraftAsync(id, userId);
            if (draft is null || draft.Id != draftId)
                return Results.Problem(detail: "Template draft not found", statusCode: 404);
            await documents.DeleteAsync(draft);
            await YjsRelayMiddleware.DisconnectClient(draft.Id, userId);
            return Results.NoContent();
        }).Produces(StatusCodes.Status204NoContent)
          .Produces(StatusCodes.Status401Unauthorized).Produces(StatusCodes.Status403Forbidden)
          .Produces(StatusCodes.Status404NotFound).Produces(StatusCodes.Status409Conflict);

        app.MapPost("/api/documents/{id:guid}/save-as-template", async (
            Guid id, SaveAsTemplateRequest request, DocumentService documents, TemplateService templates,
            UserService users, HttpContext context) =>
        {
            var user = await AuthHelper.GetCurrentUserAsync(context, users);
            if (user is null) return Unauthenticated();

            var document = await documents.GetByIdAsync(id);
            if (document is null) return Results.Problem(detail: "Document not found", statusCode: 404);
            var (role, _) = await documents.GetRegisteredAccessAsync(document, user.Id);
            if (role is not ("owner" or "editor")) return Forbidden();

            if (!TemplateCategories.IsAllowed(request.Category)) return InvalidCategory(request.Category);
            if (string.IsNullOrWhiteSpace(request.Title))
                return Results.Problem(detail: "Title is required.", statusCode: 400);

            if (request.WorkspaceId is Guid workspaceId)
            {
                if (request.IsPublic)
                    return Results.Problem(detail: "Workspace templates are visible to workspace members.", statusCode: 400);
                if (!(await templates.GetWorkspaceOwnersAsync(user.Id)).ContainsKey(workspaceId))
                    return Results.Problem(detail: "Workspace not found", statusCode: 404);
            }

            var (snapshot, error) = await ReadSnapshotAsync(documents, document, request.FileIds);
            if (error is not null) return error;

            Template template;
            try
            {
                template = await templates.CreateUserTemplateAsync(user.Id, request.Title, request.Description,
                    request.Category, request.IsPublic, snapshot!.Content, document.Entrypoint, snapshot.Files, request.WorkspaceId);
            }
            catch (DbUpdateException ex) when (ex.InnerException is PostgresException
                { SqlState: PostgresErrorCodes.ForeignKeyViolation or PostgresErrorCodes.UniqueViolation })
            {
                return Results.Problem(detail: "The workspace or template changed. Try again.", statusCode: 409);
            }

            return Results.Created($"/api/templates/{template.Id}", ToResponse(template));
        }).WithTags("Templates").Produces<TemplateResponse>(StatusCodes.Status201Created)
          .Produces(StatusCodes.Status400BadRequest).Produces(StatusCodes.Status401Unauthorized)
          .Produces(StatusCodes.Status403Forbidden).Produces(StatusCodes.Status404NotFound).Produces(StatusCodes.Status409Conflict)
          .Produces(StatusCodes.Status413PayloadTooLarge).Produces(StatusCodes.Status422UnprocessableEntity);
    }

    private record TemplateAccess(Template Template, Guid UserId, IReadOnlyDictionary<Guid, Guid> WorkspaceOwners);

    private record TemplateSnapshot(string Content, List<(string filename, string contentType, byte[] data)> Files);

    private static async Task<(TemplateSnapshot? Snapshot, IResult? Error)> ReadSnapshotAsync(
        DocumentService documents, Document document, List<Guid>? selectedIds)
    {
        var allFiles = await documents.GetFilesAsync(document.Id);
        var entrypoint = allFiles.FirstOrDefault(f => f.Filename == document.Entrypoint && f.IsCollaborative);
        if (entrypoint is null)
            return (null, Results.Problem(detail: $"Entrypoint '{document.Entrypoint}' not found as a collaborative file", statusCode: 422));

        var fileIds = selectedIds ?? allFiles.Select(f => f.Id).ToList();
        var files = await documents.GetFilesByIdsAsync(document.Id, fileIds);
        if (files.Count != fileIds.Count)
            return (null, Results.Problem(detail: "One or more file IDs do not belong to this document", statusCode: 400));

        var attachments = files.Where(f => f.Id != entrypoint.Id).ToList();
        var seen = new HashSet<string>(StringComparer.Ordinal) { document.Entrypoint };
        foreach (var file in attachments)
        {
            if (!seen.Add(file.Filename))
                return (null, Results.Problem(detail: $"Filename '{file.Filename}' occurs more than once. Rename or exclude one copy.", statusCode: 400));
        }

        var text = await documents.ReadCollaborativeContentsAsync(document.Id, [entrypoint, .. attachments]);
        var content = text[entrypoint.Id];
        if (string.IsNullOrWhiteSpace(content))
            return (null, Results.Problem(detail: "Document has no content to save as a template", statusCode: 422));

        long totalBytes = Encoding.UTF8.GetByteCount(content);
        if (totalBytes > MaxFileBytes)
            return (null, Results.Problem(detail: "Entrypoint file exceeds the 10 MB template file limit.", statusCode: 413));

        var snapshot = new TemplateSnapshot(content, []);
        foreach (var file in attachments)
        {
            var data = file.IsCollaborative ? Encoding.UTF8.GetBytes(text[file.Id]) : file.Data ?? [];
            if (data.Length > MaxFileBytes)
                return (null, Results.Problem(detail: $"File '{file.Filename}' exceeds the 10 MB template file limit.", statusCode: 413));

            totalBytes += data.Length;
            if (totalBytes > MaxTemplateBytes)
                return (null, Results.Problem(detail: "The template exceeds the 50 MB total size limit.", statusCode: 413));

            snapshot.Files.Add((file.Filename, file.ContentType, data));
        }
        return (snapshot, null);
    }

    private static TemplateResponse ToResponse(Template template) =>
        new(template.Id, template.Slug, template.Title, template.Description, template.Category, template.OwnerId is null,
            template.IsPublic, template.Owner?.DisplayName, template.CreatedAt, template.Content,
            template.Files.OrderBy(f => f.Filename)
                .Select(f => new TemplateFileResponse(f.Id, f.Filename, f.ContentType, f.Data.Length)).ToList(),
            template.WorkspaceId, template.Workspace?.Name);

    private static IResult InvalidCategory(string? category) =>
        Results.Problem(detail: $"Unknown category '{category}'. Allowed: {string.Join(", ", TemplateCategories.Allowed)}.", statusCode: 400);

    private static IResult Unauthenticated() => Results.Problem(detail: "Not authenticated", statusCode: 401);
    private static IResult Forbidden() => Results.Problem(detail: "Forbidden", statusCode: 403);
    private static IResult NotFound() => Results.Problem(detail: "Template not found", statusCode: 404);
}
