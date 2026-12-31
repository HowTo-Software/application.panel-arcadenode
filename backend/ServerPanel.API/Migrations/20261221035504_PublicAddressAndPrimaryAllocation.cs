using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace ServerPanel.API.Migrations
{
    /// <inheritdoc />
    public partial class PublicAddressAndPrimaryAllocation : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<string>(
                name: "PublicAddress",
                table: "Nodes",
                type: "nvarchar(253)",
                maxLength: 253,
                nullable: true);

            migrationBuilder.AlterColumn<string>(
                name: "Alias",
                table: "Allocations",
                type: "nvarchar(253)",
                maxLength: 253,
                nullable: true,
                oldClrType: typeof(string),
                oldType: "nvarchar(100)",
                oldMaxLength: 100,
                oldNullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "PublicAddress",
                table: "Nodes");

            migrationBuilder.AlterColumn<string>(
                name: "Alias",
                table: "Allocations",
                type: "nvarchar(100)",
                maxLength: 100,
                nullable: true,
                oldClrType: typeof(string),
                oldType: "nvarchar(253)",
                oldMaxLength: 253,
                oldNullable: true);
        }
    }
}
