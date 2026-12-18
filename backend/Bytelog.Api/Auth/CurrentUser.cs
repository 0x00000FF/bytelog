using System.Security.Claims;

namespace Bytelog.Api.Auth;

public static class CurrentUser
{
    public const string AdminRole = "admin";
    public const string KindClaim = "bytelog:kind";
    public const string ProviderClaim = "bytelog:provider";

    /// <summary>"local", "external" or "guest". Sessions from before the claim existed are local.</summary>
    public static string Kind(this ClaimsPrincipal user) => user.FindFirstValue(KindClaim) ?? "local";

    public static string? Provider(this ClaimsPrincipal user) => user.FindFirstValue(ProviderClaim);

    public static long? Id(this ClaimsPrincipal user) =>
        long.TryParse(user.FindFirstValue(ClaimTypes.NameIdentifier), out var id) ? id : null;

    public static bool IsAdmin(this ClaimsPrincipal user) => user.IsInRole(AdminRole);
}
