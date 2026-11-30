namespace TexMex.Data.Schemas;

public class WorkspaceMember
{
    public Guid WorkspaceId { get; set; }
    public Guid UserId { get; set; }

    public User User { get; set; } = null!;
}
