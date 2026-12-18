using System.Security.Claims;

namespace Bytelog.Api.Auth;

public static class CurrentUser
{
    public const string AdminRole = "admin";

    public static long? Id(this ClaimsPrincipal user) =>
        long.TryParse(user.FindFirstValue(ClaimTypes.NameIdentifier), out var id) ? id : null;

    public static bool IsAdmin(this ClaimsPrincipal user) => user.IsInRole(AdminRole);
}
