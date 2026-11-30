using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace TexMex.Migrations
{
    /// <inheritdoc />
    public partial class AddWorkspaceTemplatesAndDrafts : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<Guid>(
                name: "revision",
                table: "templates",
                type: "uuid",
                nullable: false,
                defaultValue: new Guid("00000000-0000-0000-0000-000000000000"));

            migrationBuilder.AddColumn<Guid>(
                name: "workspace_id",
                table: "templates",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "template_draft_id",
                table: "documents",
                type: "uuid",
                nullable: true);

            migrationBuilder.AddColumn<Guid>(
                name: "template_draft_revision",
                table: "documents",
                type: "uuid",
                nullable: true);

            migrationBuilder.CreateIndex(
                name: "IX_templates_workspace_id",
                table: "templates",
                column: "workspace_id");

            migrationBuilder.AddCheckConstraint(
                name: "CK_templates_workspace_scope",
                table: "templates",
                sql: "workspace_id IS NULL OR (owner_id IS NOT NULL AND NOT is_public)");

            migrationBuilder.CreateIndex(
                name: "IX_documents_owner_id_template_draft_id",
                table: "documents",
                columns: new[] { "owner_id", "template_draft_id" },
                unique: true,
                filter: "template_draft_id IS NOT NULL");

            migrationBuilder.CreateIndex(
                name: "IX_documents_template_draft_id",
                table: "documents",
                column: "template_draft_id");

            migrationBuilder.AddForeignKey(
                name: "FK_documents_templates_template_draft_id",
                table: "documents",
                column: "template_draft_id",
                principalTable: "templates",
                principalColumn: "id",
                onDelete: ReferentialAction.Cascade);

            migrationBuilder.AddForeignKey(
                name: "FK_templates_workspaces_workspace_id",
                table: "templates",
                column: "workspace_id",
                principalTable: "workspaces",
                principalColumn: "id",
                onDelete: ReferentialAction.Restrict);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropForeignKey(
                name: "FK_documents_templates_template_draft_id",
                table: "documents");

            migrationBuilder.DropForeignKey(
                name: "FK_templates_workspaces_workspace_id",
                table: "templates");

            migrationBuilder.DropIndex(
                name: "IX_templates_workspace_id",
                table: "templates");

            migrationBuilder.DropCheckConstraint(
                name: "CK_templates_workspace_scope",
                table: "templates");

            migrationBuilder.DropIndex(
                name: "IX_documents_owner_id_template_draft_id",
                table: "documents");

            migrationBuilder.DropIndex(
                name: "IX_documents_template_draft_id",
                table: "documents");

            migrationBuilder.DropColumn(
                name: "revision",
                table: "templates");

            migrationBuilder.DropColumn(
                name: "workspace_id",
                table: "templates");

            migrationBuilder.DropColumn(
                name: "template_draft_id",
                table: "documents");

            migrationBuilder.DropColumn(
                name: "template_draft_revision",
                table: "documents");
        }
    }
}
