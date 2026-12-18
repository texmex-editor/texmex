namespace TexMex.Data.Schemas;

/// Per-version snapshot of a file's path, metadata and static content.
public class DocumentVersionFile
{
    public Guid VersionId { get; set; }
    public Guid FileId { get; set; }
    public required string Filename { get; set; }
    public required string ContentType { get; set; }
    public bool IsCollaborative { get; set; }
    // Collaborative content lives in the Yjs snapshot. Older static snapshots only have metadata.
    public byte[]? Data { get; set; }

    // Navigation
    public DocumentVersion Version { get; set; } = null!;
    public DocumentFile File { get; set; } = null!;
}
