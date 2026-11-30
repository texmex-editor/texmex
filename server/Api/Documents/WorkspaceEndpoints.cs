using Microsoft.EntityFrameworkCore;
using Npgsql;
using TexMex.Api.Auth;
using TexMex.Api.Models;
using TexMex.Data;
using TexMex.Data.Schemas;
using TexMex.Data.Services;
using TexMex.WebSockets;

namespace TexMex.Api.Documents;

public static class WorkspaceEndpoints
{
    private record WorkspaceAccess(Workspace Workspace, bool IsOwner)
    {
        public string Role => IsOwner ? "owner" : "member";
    }

    public static void MapWorkspaceEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/workspaces").WithTags("Workspaces");

        group.MapGet("/", async (TexMexDbContext db, UserService users, HttpContext context) =>
        {
            var user = await AuthHelper.GetCurrentUserAsync(context, users);
            if (user is null)
                return Results.Problem(detail: "Not authenticated", statusCode: 401);

            var workspaces = await db.Workspaces
                .Where(w => w.OwnerId == user.Id || w.Members.Any(m => m.UserId == user.Id))
                .OrderBy(w => w.Name).ThenBy(w => w.Id)
                .Select(w => new WorkspaceResponse(w.Id, w.Name, w.OwnerId == user.Id ? "owner" : "member"))
                .ToListAsync();
            return Results.Ok(workspaces);
        }).Produces<List<WorkspaceResponse>>();

        group.MapPost("/", async (WorkspaceNameRequest request, TexMexDbContext db, UserService users, HttpContext context) =>
        {
            var user = await AuthHelper.GetCurrentUserAsync(context, users);
            if (user is null)
                return Results.Problem(detail: "Not authenticated", statusCode: 401);

            var workspace = new Workspace { Name = request.Name.Trim(), OwnerId = user.Id };
            db.Workspaces.Add(workspace);
            await db.SaveChangesAsync();
            return Results.Created($"/api/workspaces/{workspace.Id}", new WorkspaceResponse(workspace.Id, workspace.Name, "owner"));
        }).Produces<WorkspaceResponse>(StatusCodes.Status201Created);

        var workspaceGroup = group.MapGroup("/{workspaceId:guid}")
            .AddEndpointFilter(async (invocation, next) =>
            {
                var context = invocation.HttpContext;
                var db = context.RequestServices.GetRequiredService<TexMexDbContext>();
                var users = context.RequestServices.GetRequiredService<UserService>();
                var user = await AuthHelper.GetCurrentUserAsync(context, users);
                if (user is null)
                    return Results.Problem(detail: "Not authenticated", statusCode: 401);

                var workspaceId = Guid.Parse(context.Request.RouteValues["workspaceId"]!.ToString()!);
                var workspace = await db.Workspaces.Include(w => w.Owner)
                    .FirstOrDefaultAsync(w => w.Id == workspaceId &&
                        (w.OwnerId == user.Id || w.Members.Any(m => m.UserId == user.Id)));
                if (workspace is null)
                    return Results.Problem(detail: "Workspace not found", statusCode: 404);

                context.Features.Set(new WorkspaceAccess(workspace, workspace.OwnerId == user.Id));
                return await next(invocation);
            });

        workspaceGroup.MapGet("/", async (Guid workspaceId, TexMexDbContext db, HttpContext context) =>
        {
            var access = context.Features.Get<WorkspaceAccess>()!;
            var folders = await ListFoldersAsync(db, workspaceId);
            var documents = await db.Documents.Where(d => d.WorkspaceId == workspaceId)
                .OrderBy(d => d.Title).ThenBy(d => d.Id)
                .Select(d => new WorkspaceDocumentResponse(d.Id, d.Title, d.Entrypoint, d.WorkspaceFolderId)).ToListAsync();
            var members = await db.WorkspaceMembers.Where(m => m.WorkspaceId == workspaceId)
                .OrderBy(m => m.User.DisplayName).ThenBy(m => m.UserId)
                .Select(m => new WorkspaceMemberResponse(m.UserId, m.User.DisplayName, access.IsOwner ? m.User.Email : null, "member"))
                .ToListAsync();
            var owner = access.Workspace.Owner;
            members.Insert(0, new WorkspaceMemberResponse(owner.Id, owner.DisplayName, access.IsOwner ? owner.Email : null, "owner"));

            return Results.Ok(new WorkspaceDetailsResponse(workspaceId, access.Workspace.Name, access.Role, folders, documents, members));
        }).Produces<WorkspaceDetailsResponse>();

        workspaceGroup.MapGet("/folders", async (Guid workspaceId, TexMexDbContext db) =>
            Results.Ok(await ListFoldersAsync(db, workspaceId))).Produces<List<WorkspaceFolderResponse>>();

        var ownerGroup = workspaceGroup.MapGroup("").AddEndpointFilter((invocation, next) =>
            invocation.HttpContext.Features.Get<WorkspaceAccess>()!.IsOwner
                ? next(invocation)
                : ValueTask.FromResult<object?>(Results.Problem(detail: "Only the workspace owner can do this", statusCode: 403)));

        ownerGroup.MapPatch("/", async (Guid workspaceId, WorkspaceNameRequest request, TexMexDbContext db, HttpContext context) =>
        {
            var workspace = context.Features.Get<WorkspaceAccess>()!.Workspace;
            workspace.Name = request.Name.Trim();
            await db.SaveChangesAsync();
            return Results.Ok(new WorkspaceResponse(workspaceId, workspace.Name, "owner"));
        }).Produces<WorkspaceResponse>();

        ownerGroup.MapDelete("/", async (Guid workspaceId, TexMexDbContext db, HttpContext context) =>
        {
            db.Workspaces.Remove(context.Features.Get<WorkspaceAccess>()!.Workspace);
            return await SaveAsync(db, Results.NoContent(), "Remove the workspace's documents, folders, and templates first.");
        }).Produces(StatusCodes.Status204NoContent);

        ownerGroup.MapPost("/members", async (Guid workspaceId, WorkspaceMemberRequest request, TexMexDbContext db,
            UserService users, HttpContext context) =>
        {
            var user = await users.GetByEmailAsync(request.Email);
            if (user is null)
                return Results.Problem(detail: "No TexMex account found with that email address.", statusCode: 404);
            if (user.Id == context.Features.Get<WorkspaceAccess>()!.Workspace.OwnerId)
                return Results.Problem(detail: "This user already belongs to the workspace.", statusCode: 409);

            db.WorkspaceMembers.Add(new WorkspaceMember { WorkspaceId = workspaceId, UserId = user.Id });
            return await SaveAsync(db, Results.Created($"/api/workspaces/{workspaceId}/members/{user.Id}",
                new WorkspaceMemberResponse(user.Id, user.DisplayName, user.Email, "member")),
                "This user could not be added. Refresh the workspace and check its member list.");
        }).Produces<WorkspaceMemberResponse>(StatusCodes.Status201Created);

        ownerGroup.MapDelete("/members/{userId:guid}", async (Guid workspaceId, Guid userId, TexMexDbContext db) =>
        {
            var removed = await db.WorkspaceMembers.Where(m => m.WorkspaceId == workspaceId && m.UserId == userId)
                .ExecuteDeleteAsync();
            if (removed == 0)
                return Results.Problem(detail: "Workspace member not found", statusCode: 404);

            var activeIds = YjsRelayMiddleware.Rooms.Keys.Select(Guid.Parse).ToArray();
            var templates = db.Templates.Where(t => t.WorkspaceId == workspaceId).Select(t => t.Id);
            var documents = await db.Documents.Where(d => activeIds.Contains(d.Id) &&
                (d.WorkspaceId == workspaceId || (d.OwnerId == userId && d.TemplateDraftId.HasValue && templates.Contains(d.TemplateDraftId.Value))))
                .Select(d => d.Id).ToListAsync();
            await Task.WhenAll(documents.Select(id => YjsRelayMiddleware.DisconnectClient(id, userId)));
            return Results.NoContent();
        }).Produces(StatusCodes.Status204NoContent);

        workspaceGroup.MapPost("/folders", async (Guid workspaceId, WorkspaceFolderRequest request, TexMexDbContext db) =>
        {
            if (request.ParentId is Guid parentId && !await FolderExistsAsync(db, workspaceId, parentId))
                return Results.Problem(detail: "Parent folder not found", statusCode: 404);

            var folder = new WorkspaceFolder { Id = Guid.NewGuid(), WorkspaceId = workspaceId, ParentId = request.ParentId, Name = request.Name.Trim() };
            db.WorkspaceFolders.Add(folder);
            return await SaveAsync(db, Results.Created($"/api/workspaces/{workspaceId}/folders/{folder.Id}",
                new WorkspaceFolderResponse(folder.Id, folder.Name, folder.ParentId)),
                "Could not create this folder. Check whether its parent still exists or the name is already in use.");
        }).Produces<WorkspaceFolderResponse>(StatusCodes.Status201Created);

        workspaceGroup.MapPatch("/folders/{folderId:guid}", async (Guid workspaceId, Guid folderId, WorkspaceNameRequest request, TexMexDbContext db) =>
        {
            var folder = await db.WorkspaceFolders.FirstOrDefaultAsync(f => f.WorkspaceId == workspaceId && f.Id == folderId);
            if (folder is null)
                return Results.Problem(detail: "Folder not found", statusCode: 404);

            folder.Name = request.Name.Trim();
            return await SaveAsync(db, Results.Ok(new WorkspaceFolderResponse(folder.Id, folder.Name, folder.ParentId)),
                "A folder with that name already exists here.");
        }).Produces<WorkspaceFolderResponse>();

        workspaceGroup.MapDelete("/folders/{folderId:guid}", async (Guid workspaceId, Guid folderId, TexMexDbContext db) =>
        {
            var folder = await db.WorkspaceFolders.FirstOrDefaultAsync(f => f.WorkspaceId == workspaceId && f.Id == folderId);
            if (folder is null)
                return Results.Problem(detail: "Folder not found", statusCode: 404);

            db.WorkspaceFolders.Remove(folder);
            return await SaveAsync(db, Results.NoContent(), "Remove or move the documents and subfolders in this folder first.");
        }).Produces(StatusCodes.Status204NoContent);

        workspaceGroup.MapPatch("/documents/{documentId:guid}/location", async (Guid workspaceId, Guid documentId,
            WorkspaceDocumentLocationRequest request, TexMexDbContext db) =>
        {
            var document = db.Documents.Where(d => d.WorkspaceId == workspaceId && d.Id == documentId);
            if (!await document.AnyAsync())
                return Results.Problem(detail: "Document not found", statusCode: 404);
            if (request.FolderId is Guid folderId && !await FolderExistsAsync(db, workspaceId, folderId))
                return Results.Problem(detail: "Folder not found", statusCode: 404);

            return await MoveDocumentAsync(document, workspaceId, request.FolderId);
        }).Produces(StatusCodes.Status204NoContent);
    }

    internal static async Task<IResult> MoveDocumentAsync(IQueryable<Document> source, Guid workspaceId, Guid? folderId)
    {
        try
        {
            var moved = await source.ExecuteUpdateAsync(setters => setters
                .SetProperty(d => d.WorkspaceId, workspaceId)
                .SetProperty(d => d.WorkspaceFolderId, folderId));
            return moved == 0
                ? Results.Problem(detail: "The document or workspace access changed. Refresh and try again.", statusCode: 409)
                : Results.NoContent();
        }
        catch (PostgresException ex) when (ex.SqlState == PostgresErrorCodes.ForeignKeyViolation)
        {
            return Results.Problem(detail: "The workspace or folder is no longer available.", statusCode: 409);
        }
    }

    internal static Task<bool> FolderExistsAsync(TexMexDbContext db, Guid workspaceId, Guid folderId) =>
        db.WorkspaceFolders.AnyAsync(f => f.WorkspaceId == workspaceId && f.Id == folderId);

    private static Task<List<WorkspaceFolderResponse>> ListFoldersAsync(TexMexDbContext db, Guid workspaceId) =>
        db.WorkspaceFolders.Where(f => f.WorkspaceId == workspaceId)
            .OrderBy(f => f.Name).ThenBy(f => f.Id)
            .Select(f => new WorkspaceFolderResponse(f.Id, f.Name, f.ParentId)).ToListAsync();

    private static async Task<IResult> SaveAsync(TexMexDbContext db, IResult success, string conflictMessage)
    {
        try
        {
            await db.SaveChangesAsync();
            return success;
        }
        catch (DbUpdateConcurrencyException)
        {
            return Results.Problem(detail: "The workspace changed. Refresh and try again.", statusCode: 409);
        }
        catch (DbUpdateException ex) when (ex.InnerException is PostgresException
            { SqlState: PostgresErrorCodes.ForeignKeyViolation or PostgresErrorCodes.UniqueViolation })
        {
            return Results.Problem(detail: conflictMessage, statusCode: 409);
        }
    }
}
