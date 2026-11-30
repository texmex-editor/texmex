using System.ComponentModel.DataAnnotations;

namespace TexMex.Api.Models;

public record WorkspaceNameRequest([property: Required, MaxLength(100)] string Name);
public record WorkspaceFolderRequest([property: Required, MaxLength(100)] string Name, Guid? ParentId = null);
public record WorkspaceMemberRequest([property: Required, EmailAddress, MaxLength(255)] string Email);
public record WorkspaceDocumentLocationRequest(Guid? FolderId);

public record WorkspaceResponse(Guid Id, string Name, string Role);
public record WorkspaceFolderResponse(Guid Id, string Name, Guid? ParentId);
public record WorkspaceMemberResponse(Guid Id, string DisplayName, string? Email, string Role);
public record WorkspaceDocumentResponse(Guid Id, string Title, string Entrypoint, Guid? FolderId);
public record WorkspaceDetailsResponse(
    Guid Id,
    string Name,
    string Role,
    IReadOnlyList<WorkspaceFolderResponse> Folders,
    IReadOnlyList<WorkspaceDocumentResponse> Documents,
    IReadOnlyList<WorkspaceMemberResponse> Members
);
