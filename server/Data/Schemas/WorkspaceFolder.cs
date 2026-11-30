namespace TexMex.Data.Schemas;

public class WorkspaceFolder
{
    public Guid Id { get; set; }
    public Guid WorkspaceId { get; set; }
    public Guid? ParentId { get; set; }
    public required string Name { get; set; }
}
