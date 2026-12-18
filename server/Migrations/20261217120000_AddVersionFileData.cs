using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TexMex.Migrations;

public partial class AddVersionFileData : Migration
{
    protected override void Up(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.AddColumn<byte[]>(
            name: "data",
            table: "document_version_files",
            type: "bytea",
            nullable: true);
    }

    protected override void Down(MigrationBuilder migrationBuilder)
    {
        migrationBuilder.DropColumn(
            name: "data",
            table: "document_version_files");
    }
}
