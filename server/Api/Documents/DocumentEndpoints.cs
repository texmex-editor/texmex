using Microsoft.EntityFrameworkCore;
using Npgsql;
using TexMex.Api.Auth;
using TexMex.Api.Models;
using TexMex.Data;
using TexMex.Data.Schemas;
using TexMex.Data.Services;
using TexMex.WebSockets;

namespace TexMex.Api.Documents;

/// Document CRUD. All endpoints require a valid session cookie.
/// Personal ownership, workspace membership, and direct sharing determine access.
public static class DocumentEndpoints
{
    public static void MapDocumentEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/documents");

        // Create a new document (defaults to "Untitled" + main.tex)
        group.MapPost("/", async (CreateDocumentRequest request, DocumentService documentService, TemplateService templateService,
            UserService userService, TexMexDbContext db, HttpContext context) =>
        {
            var user = await AuthHelper.GetCurrentUserAsync(context, userService);
            if (user is null)
                return Results.Problem(detail: "Not authenticated", statusCode: 401);

            if (request.WorkspaceFolderId is not null && request.WorkspaceId is null)
                return Results.Problem(detail: "Select a workspace for this folder.", statusCode: 400);

            Workspace? workspace = null;
            if (request.WorkspaceId is Guid workspaceId)
            {
                workspace = await db.Workspaces.Include(w => w.Owner).FirstOrDefaultAsync(w => w.Id == workspaceId &&
                    (w.OwnerId == user.Id || w.Members.Any(m => m.UserId == user.Id)));
                if (workspace is null)
                    return Results.Problem(detail: "Workspace not found", statusCode: 404);
                if (request.WorkspaceFolderId is Guid folderId && !await WorkspaceEndpoints.FolderExistsAsync(db, workspaceId, folderId))
                    return Results.Problem(detail: "Workspace folder not found", statusCode: 404);
            }

            Template? template = null;
            if (request.TemplateId is Guid templateId)
            {
                template = await templateService.GetByIdAsync(templateId);
                if (template is null)
                    return Results.Problem(detail: "Template not found", statusCode: 404);

                if (!TemplateService.CanUse(template, user.Id, await templateService.GetWorkspaceOwnersAsync(user.Id)))
                    return Results.Problem(detail: "Template not found", statusCode: 404);
            }

            Document document;
            try
            {
                document = template is null
                    ? await documentService.CreateAsync(user.Id, request.Title, workspace, request.WorkspaceFolderId)
                    : await documentService.CreateFromTemplateAsync(user.Id, request.Title, template, workspace, request.WorkspaceFolderId);
            }
            catch (DbUpdateException ex) when (workspace is not null &&
                ex.InnerException is PostgresException { SqlState: PostgresErrorCodes.ForeignKeyViolation })
            {
                return Results.Problem(detail: "The workspace or folder is no longer available.", statusCode: 409);
            }

            return Results.Created($"/api/documents/{document.Id}", ToResponse(document,
                document.ManagingOwnerId == user.Id ? "owner" : "editor", workspace is not null));
        }).WithTags("Documents")
          .WithSummary("Creates a new document, optionally seeded from a template.")
          .Produces<DocumentResponse>(StatusCodes.Status201Created)
          .Produces(StatusCodes.Status401Unauthorized)
          .Produces(StatusCodes.Status404NotFound);

        // List personal, workspace, and directly shared documents by most recent update.
        group.MapGet("/", async (DocumentService documentService, UserService userService, HttpContext context) =>
        {
            var user = await AuthHelper.GetCurrentUserAsync(context, userService);
            if (user is null)
                return Results.Problem(detail: "Not authenticated", statusCode: 401);

            return Results.Ok(await documentService.GetUserDocumentsAsync(user.Id));
        }).WithTags("Documents")
          .WithSummary("Lists all documents for the current user.")
          .Produces<IEnumerable<DocumentListResponse>>(StatusCodes.Status200OK)
          .Produces(StatusCodes.Status401Unauthorized);

        group.MapPatch("/{id:guid}/location", async (Guid id, MoveDocumentRequest request,
            TexMexDbContext db, UserService users, HttpContext context) =>
        {
            var user = await AuthHelper.GetCurrentUserAsync(context, users);
            if (user is null)
                return Results.Problem(detail: "Not authenticated", statusCode: 401);

            var document = await db.Documents.Where(d => d.Id == id && d.TemplateDraftId == null)
                .Select(d => new
                {
                    d.WorkspaceId,
                    d.WorkspaceFolderId,
                    IsOwner = d.Workspace == null ? d.OwnerId == user.Id : d.Workspace.OwnerId == user.Id,
                    IsMember = d.Workspace != null && d.Workspace.Members.Any(m => m.UserId == user.Id)
                }).SingleOrDefaultAsync();
            if (document is null)
                return Results.Problem(detail: "Document not found", statusCode: 404);

            var changesWorkspace = document.WorkspaceId != request.WorkspaceId;
            if (!document.IsOwner && (changesWorkspace || !document.IsMember))
                return Results.Problem(detail: "You do not have permission to move this document.", statusCode: 403);

            var destinations = db.Workspaces.Where(w => w.Id == request.WorkspaceId &&
                (w.OwnerId == user.Id || w.Members.Any(m => m.UserId == user.Id)));
            if (!await destinations.AnyAsync())
                return Results.Problem(detail: "Workspace not found", statusCode: 404);
            if (request.FolderId is Guid folderId && !await WorkspaceEndpoints.FolderExistsAsync(db, request.WorkspaceId, folderId))
                return Results.Problem(detail: "Workspace folder not found", statusCode: 404);

            var source = db.Documents.Where(d => d.Id == id && d.WorkspaceId == document.WorkspaceId &&
                d.WorkspaceFolderId == document.WorkspaceFolderId && destinations.Any() &&
                (d.Workspace == null ? d.OwnerId == user.Id : d.Workspace.OwnerId == user.Id ||
                    (!changesWorkspace && d.Workspace.Members.Any(m => m.UserId == user.Id))));
            var result = await WorkspaceEndpoints.MoveDocumentAsync(source, request.WorkspaceId, request.FolderId);
            if (result is IStatusCodeHttpResult { StatusCode: StatusCodes.Status204NoContent } && changesWorkspace)
                await YjsRelayMiddleware.ReconnectRegisteredClientsAsync(id, document.WorkspaceId);
            return result;
        }).WithTags("Documents")
          .WithSummary("Moves an existing document to a workspace or folder.")
          .Produces(StatusCodes.Status204NoContent)
          .Produces(StatusCodes.Status401Unauthorized)
          .Produces(StatusCodes.Status403Forbidden)
          .Produces(StatusCodes.Status404NotFound)
          .Produces(StatusCodes.Status409Conflict);

        // Get single doc — owner, collaborator, or anonymous access grant
        group.MapGet("/{id:guid}", async (Guid id, DocumentService documentService, UserService userService, HttpContext context) =>
        {
            var document = await documentService.GetByIdAsync(id);
            if (document is null)
                return Results.Problem(detail: "Document not found", statusCode: 404);

            var access = await AuthHelper.ResolveAccessAsync(context, document, userService, documentService);
            if (access is null)
                return Results.Problem(detail: "Not authenticated", statusCode: 401);
            if (access.Role is null)
                return Results.Problem(detail: "Forbidden", statusCode: 403);

            return Results.Ok(ToResponse(document, access.Role, access.IsWorkspaceMember,
                access.User?.DisplayName ?? access.Grant?.DisplayName));
        }).WithTags("Documents")
          .WithSummary("Gets a single document by ID.")
          .Produces<DocumentResponse>(StatusCodes.Status200OK)
          .Produces(StatusCodes.Status401Unauthorized)
          .Produces(StatusCodes.Status403Forbidden)
          .Produces(StatusCodes.Status404NotFound);

        // Update title/entrypoint — owner or editor only
        group.MapPut("/{id:guid}", async (Guid id, UpdateDocumentRequest request, DocumentService documentService, UserService userService, HttpContext context) =>
        {
            var user = await AuthHelper.GetCurrentUserAsync(context, userService);
            if (user is null)
                return Results.Problem(detail: "Not authenticated", statusCode: 401);

            var document = await documentService.GetByIdAsync(id);
            if (document is null)
                return Results.Problem(detail: "Document not found", statusCode: 404);

            var (role, isWorkspaceMember) = await documentService.GetRegisteredAccessAsync(document, user.Id);
            if (role is not ("owner" or "editor"))
                return Results.Problem(detail: "Forbidden", statusCode: 403);

            if (request.Title is not null)
                document.Title = request.Title.Trim();

            if (request.Entrypoint is not null)
            {
                var newEntrypoint = request.Entrypoint.Trim();
                // Validate: the new entrypoint must reference an active collaborative file.
                // Otherwise compile, save-as-template, and version text reads silently fail.
                var files = await documentService.GetFilesAsync(id);
                var match = files.FirstOrDefault(f => f.Filename == newEntrypoint && f.IsCollaborative);
                if (match is null)
                    return Results.Problem(detail: $"Entrypoint '{newEntrypoint}' must match an active collaborative file in this document.", statusCode: 400);
                document.Entrypoint = newEntrypoint;
            }

            await documentService.UpdateAsync(document);

            return Results.Ok(ToResponse(document, role, isWorkspaceMember));
        }).WithTags("Documents")
          .WithSummary("Updates a document.")
          .Produces<DocumentResponse>(StatusCodes.Status200OK)
          .Produces(StatusCodes.Status401Unauthorized)
          .Produces(StatusCodes.Status403Forbidden)
          .Produces(StatusCodes.Status404NotFound);

        // Delete doc — personal owner or workspace member.
        group.MapDelete("/{id:guid}", async (Guid id, DocumentService documentService, UserService userService, HttpContext context) =>
        {
            var user = await AuthHelper.GetCurrentUserAsync(context, userService);
            if (user is null)
                return Results.Problem(detail: "Not authenticated", statusCode: 401);

            var document = await documentService.GetByIdAsync(id);
            if (document is null)
                return Results.Problem(detail: "Document not found", statusCode: 404);

            var (role, isWorkspaceMember) = await documentService.GetRegisteredAccessAsync(document, user.Id);
            if (role != "owner" && !isWorkspaceMember)
                return Results.Problem(detail: "Forbidden", statusCode: 403);

            await documentService.DeleteAsync(document);

            return Results.Ok(new { message = "Document deleted" });
        }).WithTags("Documents")
          .WithSummary("Deletes a document.")
          .Produces(StatusCodes.Status200OK)
          .Produces(StatusCodes.Status401Unauthorized)
          .Produces(StatusCodes.Status403Forbidden)
          .Produces(StatusCodes.Status404NotFound);

        // List active users in a document (connected via WebSocket)
        group.MapGet("/{id:guid}/active-users", async (Guid id, DocumentService documentService, UserService userService, HttpContext context) =>
        {
            var document = await documentService.GetByIdAsync(id);
            if (document is null)
                return Results.Problem(detail: "Document not found", statusCode: 404);

            var access = await AuthHelper.ResolveAccessAsync(context, document, userService, documentService);
            if (access is null)
                return Results.Problem(detail: "Not authenticated", statusCode: 401);
            if (access.Role is null)
                return Results.Problem(detail: "Forbidden", statusCode: 403);

            var roomName = id.ToString();
            if (!YjsRelayMiddleware.Rooms.TryGetValue(roomName, out var roomState))
                return Results.Ok(Array.Empty<ActiveUserResponse>());

            // Deduplicate by userId/grantId (a user with multiple tabs should appear once)
            var seen = new HashSet<string>();
            var activeUsers = new List<ActiveUserResponse>();

            foreach (var (ws, clientInfo) in roomState.Clients)
            {
                if (!clientInfo.IsReady || ws.State != System.Net.WebSockets.WebSocketState.Open) continue;

                var key = clientInfo.UserId?.ToString() ?? clientInfo.GrantId?.ToString() ?? clientInfo.DisplayName;
                if (!seen.Add(key)) continue;

                var role = clientInfo.IsReadOnly ? "viewer" : "editor";
                activeUsers.Add(new ActiveUserResponse(clientInfo.DisplayName, role));
            }

            return Results.Ok(activeUsers);
        }).WithTags("Documents")
          .WithSummary("Lists active users connected to a document.")
          .Produces<List<ActiveUserResponse>>(StatusCodes.Status200OK)
          .Produces(StatusCodes.Status401Unauthorized)
          .Produces(StatusCodes.Status403Forbidden)
          .Produces(StatusCodes.Status404NotFound);
    }

    private static DocumentResponse ToResponse(Document document, string role, bool isWorkspaceMember, string? accessorDisplayName = null) =>
        new(document.Id, document.Title, document.ManagingOwner.DisplayName, document.Entrypoint,
            document.CreatedAt, document.UpdatedAt, role, accessorDisplayName,
            isWorkspaceMember ? document.WorkspaceId : null, isWorkspaceMember ? document.WorkspaceFolderId : null,
            role == "owner" ? document.TemplateDraftId : null);
}
