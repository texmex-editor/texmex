using TexMex.Api.Auth;
using TexMex.Api.Models;
using TexMex.Data.Services;
using TexMex.WebSockets;
using Npgsql;

namespace TexMex.Api.Documents;

/// Version snapshots for a document — like git commits for your LaTeX project.
/// Create = owner or editor, list/get = any collaborator, delete = owner only.
public static class VersionEndpoints
{
    public static void MapVersionEndpoints(this WebApplication app)
    {
        var group = app.MapGroup("/api/documents/{documentId:guid}/versions");

        // POST /api/documents/{documentId}/versions — create a snapshot
        group.MapPost("/", async (Guid documentId, CreateVersionRequest request, DocumentService documentService, UserService userService, HttpContext context) =>
        {
            var user = await AuthHelper.GetCurrentUserAsync(context, userService);
            if (user is null)
                return Results.Problem(detail: "Not authenticated", statusCode: 401);

            var document = await documentService.GetByIdAsync(documentId);
            if (document is null)
                return Results.Problem(detail: "Document not found", statusCode: 404);

            var (role, _) = await documentService.GetRegisteredAccessAsync(document, user.Id);
            if (role is not ("owner" or "editor"))
                return Results.Problem(detail: "Forbidden", statusCode: 403);

            var version = await documentService.CreateVersionAsync(documentId, user.Id, request.Label, request.Message);

            return Results.Created($"/api/documents/{documentId}/versions/{version.Id}", new VersionResponse(
                version.Id,
                version.Label,
                version.Message,
                version.Creator.DisplayName,
                version.CreatedAt,
                null
            ));
        }).WithTags("Versions")
          .WithSummary("Creates a new version for a document.")
          .Produces<VersionResponse>(StatusCodes.Status201Created)
          .Produces(StatusCodes.Status401Unauthorized)
          .Produces(StatusCodes.Status403Forbidden)
          .Produces(StatusCodes.Status404NotFound);

        // GET /api/documents/{documentId}/versions — list all versions
        group.MapGet("/", async (Guid documentId, DocumentService documentService, UserService userService, HttpContext context) =>
        {
            var document = await documentService.GetByIdAsync(documentId);
            if (document is null)
                return Results.Problem(detail: "Document not found", statusCode: 404);

            var access = await AuthHelper.ResolveAccessAsync(context, document, userService, documentService);
            if (access is null)
                return Results.Problem(detail: "Not authenticated", statusCode: 401);
            if (access.Role is null)
                return Results.Problem(detail: "Forbidden", statusCode: 403);

            var versions = await documentService.GetVersionsAsync(documentId);

            var response = versions.Select(v => new VersionResponse(
                v.Id,
                v.Label,
                v.Message,
                v.Creator.DisplayName,
                v.CreatedAt,
                null
            ));

            return Results.Ok(response);
        }).WithTags("Versions")
          .WithSummary("Lists all versions for a document.")
          .Produces<IEnumerable<VersionResponse>>(StatusCodes.Status200OK)
          .Produces(StatusCodes.Status401Unauthorized)
          .Produces(StatusCodes.Status403Forbidden)
          .Produces(StatusCodes.Status404NotFound);

        // GET /api/documents/{documentId}/versions/{versionId} — get a single version
        group.MapGet("/{versionId:guid}", async (Guid documentId, Guid versionId, DocumentService documentService, UserService userService, HttpContext context) =>
        {
            var document = await documentService.GetByIdAsync(documentId);
            if (document is null)
                return Results.Problem(detail: "Document not found", statusCode: 404);

            var access = await AuthHelper.ResolveAccessAsync(context, document, userService, documentService);
            if (access is null)
                return Results.Problem(detail: "Not authenticated", statusCode: 401);
            if (access.Role is null)
                return Results.Problem(detail: "Forbidden", statusCode: 403);

            // Make sure the version actually belongs to this document
            var version = await documentService.GetVersionByIdAsync(versionId);
            if (version is null || version.DocumentId != documentId)
                return Results.Problem(detail: "Version not found", statusCode: 404);

            var files = await documentService.GetVersionFileIndexAsync(version.Id);
            var entrypointFileId = version.EntrypointFileId ?? files
                .FirstOrDefault(f => f.Filename == document.Entrypoint && FileTypePolicy.IsCollaborativeFilename(f.Filename))?.Id;
            string? sourceText = null;
            try
            {
                if (entrypointFileId is { } fileId)
                    sourceText = documentService.GetVersionFileText(version, fileId);
            }
            catch (CorruptedYjsStateException)
            {
                return Results.Problem(detail: "Version snapshot is corrupted and cannot be compared.", statusCode: 422);
            }

            return Results.Ok(new VersionResponse(
                version.Id,
                version.Label,
                version.Message,
                version.Creator.DisplayName,
                version.CreatedAt,
                string.IsNullOrEmpty(sourceText) ? null : sourceText,
                entrypointFileId,
                files
            ));
        }).WithTags("Versions")
          .WithSummary("Gets a single version by ID.")
          .Produces<VersionResponse>(StatusCodes.Status200OK)
          .Produces(StatusCodes.Status401Unauthorized)
          .Produces(StatusCodes.Status403Forbidden)
          .Produces(StatusCodes.Status404NotFound)
          .Produces(StatusCodes.Status422UnprocessableEntity);

        group.MapGet("/{versionId:guid}/files/{fileId:guid}", async (Guid documentId, Guid versionId, Guid fileId,
            DocumentService documentService, UserService userService, HttpContext context) =>
        {
            var document = await documentService.GetByIdAsync(documentId);
            if (document is null)
                return Results.Problem(detail: "Document not found", statusCode: 404);

            var access = await AuthHelper.ResolveAccessAsync(context, document, userService, documentService);
            if (access is null)
                return Results.Problem(detail: "Not authenticated", statusCode: 401);
            if (access.Role is null)
                return Results.Problem(detail: "Forbidden", statusCode: 403);

            var version = await documentService.GetVersionByIdAsync(versionId);
            if (version is null || version.DocumentId != documentId)
                return Results.Problem(detail: "Version not found", statusCode: 404);

            var file = await documentService.GetVersionFileAsync(versionId, fileId);
            if (file is null)
                return Results.Problem(detail: "File not found in this version", statusCode: 404);

            var data = file.Data;
            if (file.IsCollaborative)
            {
                try
                {
                    var text = documentService.GetVersionFileText(version, fileId);
                    data = System.Text.Encoding.UTF8.GetBytes(text ?? string.Empty);
                }
                catch (CorruptedYjsStateException)
                {
                    return Results.Problem(detail: "Version snapshot is corrupted and cannot be compared.", statusCode: 422);
                }
            }

            if (data is null)
                return Results.Problem(detail: "This version did not capture the file content", statusCode: 404);

            return Results.File(data, file.ContentType, Path.GetFileName(file.Filename));
        }).WithTags("Versions")
          .WithSummary("Downloads a file from a saved version.")
          .Produces<IResult>(StatusCodes.Status200OK)
          .Produces(StatusCodes.Status401Unauthorized)
          .Produces(StatusCodes.Status403Forbidden)
          .Produces(StatusCodes.Status404NotFound)
          .Produces(StatusCodes.Status422UnprocessableEntity);

        // Restore a version — replaces the document state and kicks all connected editors
        group.MapPost("/{versionId:guid}/restore", async (Guid documentId, Guid versionId, DocumentService documentService, UserService userService, HttpContext context) =>
        {
            var user = await AuthHelper.GetCurrentUserAsync(context, userService);
            if (user is null)
                return Results.Problem(detail: "Not authenticated", statusCode: 401);

            var document = await documentService.GetByIdAsync(documentId);
            if (document is null)
                return Results.Problem(detail: "Document not found", statusCode: 404);

            var (role, _) = await documentService.GetRegisteredAccessAsync(document, user.Id);
            if (role is not ("owner" or "editor"))
                return Results.Problem(detail: "Forbidden", statusCode: 403);

            var version = await documentService.GetVersionByIdAsync(versionId);
            if (version is null || version.DocumentId != documentId)
                return Results.Problem(detail: "Version not found", statusCode: 404);

            if (version.YjsSnapshot is null || version.YjsSnapshot.Length == 0)
                return Results.Problem(detail: "Version snapshot is empty, nothing to restore", statusCode: 422);

            // Acquire a lifetime token on the room so it cannot be disposed under us while we
            // hold SaveLock — SaveLock now lives on RoomState. EnsureRoomAsync creates the room
            // if no clients are connected (transient room for the duration of restore).
            var room = await YjsRelayMiddleware.EnsureRoomAsync(
                documentId,
                () => documentService.GetStateAsync(documentId));

            try
            {
                await room.SaveLock.WaitAsync();
                try
                {
                    if (!ReferenceEquals(room, YjsRelayMiddleware.TryGetLoadedRoom(documentId)))
                        return Results.Problem(detail: "The project was restored by another request. Please retry.", statusCode: 409);

                    // Keep the undo snapshot and the restore on the same live Yjs state.
                    room.BeginRestore();
                    try
                    {
                        var currentState = await room.ExportStateAsync();
                        byte[] restoredState;
                        try
                        {
                            restoredState = await documentService.RestoreVersionAsync(documentId, version, user.Id, currentState);
                        }
                        catch (CorruptedYjsStateException)
                        {
                            return Results.Problem(detail: "Version snapshot is corrupted and cannot be restored.", statusCode: 422);
                        }
                        catch (Exception ex) when (ex.GetBaseException() is PostgresException
                            { SqlState: PostgresErrorCodes.SerializationFailure })
                        {
                            return Results.Problem(detail: "The project changed during restore. Please retry.", statusCode: 409);
                        }
                        catch (Exception ex)
                        {
                            Console.WriteLine($"[texmex] Version restore failed for doc {documentId}: {ex.Message}");
                            return Results.Problem(detail: "Version restore failed; the document was not changed.", statusCode: 500);
                        }

                        await YjsRelayMiddleware.EvictRoom(documentId, restoredState);
                    }
                    finally
                    {
                        room.EndRestore();
                    }
                }
                finally
                {
                    room.SaveLock.Release();
                }
            }
            finally
            {
                // Release our lifetime token. If we were the last holder (no other clients), this
                // triggers disposal. The room's IsDirty was cleared by ReplaceStateAsync, so no
                // stale state is re-saved over the restore.
                await YjsRelayMiddleware.ReleaseRoomAsync(
                    documentId, room,
                    state => documentService.SaveStateAsync(documentId, state));
            }

            return Results.Ok(new { message = "Version restored" });
        }).WithTags("Versions")
          .WithSummary("Restores a document to a previous version. Disconnects all active editors.")
          .Produces(StatusCodes.Status200OK)
          .Produces(StatusCodes.Status401Unauthorized)
          .Produces(StatusCodes.Status403Forbidden)
          .Produces(StatusCodes.Status404NotFound)
          .Produces(StatusCodes.Status409Conflict)
          .Produces(StatusCodes.Status422UnprocessableEntity);

        // DELETE /api/documents/{documentId}/versions/{versionId} — owner only
        group.MapDelete("/{versionId:guid}", async (Guid documentId, Guid versionId, DocumentService documentService, UserService userService, HttpContext context) =>
        {
            var user = await AuthHelper.GetCurrentUserAsync(context, userService);
            if (user is null)
                return Results.Problem(detail: "Not authenticated", statusCode: 401);

            var document = await documentService.GetByIdAsync(documentId);
            if (document is null)
                return Results.Problem(detail: "Document not found", statusCode: 404);

            if (document.ManagingOwnerId != user.Id)
                return Results.Problem(detail: "Forbidden", statusCode: 403);

            var version = await documentService.GetVersionByIdAsync(versionId);
            if (version is null || version.DocumentId != documentId)
                return Results.Problem(detail: "Version not found", statusCode: 404);

            await documentService.DeleteVersionAsync(version);

            return Results.Ok(new { message = "Version deleted" });
        }).WithTags("Versions")
          .WithSummary("Deletes a version.")
          .Produces(StatusCodes.Status200OK)
          .Produces(StatusCodes.Status401Unauthorized)
          .Produces(StatusCodes.Status403Forbidden)
          .Produces(StatusCodes.Status404NotFound);
    }
}
