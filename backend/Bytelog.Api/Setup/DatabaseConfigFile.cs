using System.Text.Json;
using System.Text.Json.Nodes;

namespace Bytelog.Api.Setup;

/// <summary>
/// The database the setup wizard was given: <c>storage/config/database.json</c> (Setup:DatabaseConfigPath),
/// owner-only, shaped like appsettings (<c>{"ConnectionStrings":{"Bytelog":"…"}}</c>). Read fresh by
/// <see cref="InstallProbe"/>; a connection string set in appsettings or the environment wins over it.
/// </summary>
public static class DatabaseConfigFile
{
    public static string PathOf(IConfiguration config, IHostEnvironment env) =>
        Path.GetFullPath(Path.Combine(env.ContentRootPath, config["Setup:DatabaseConfigPath"] ?? "storage/config/database.json"));

    /// <summary>The stored connection string, read from disk every time (no caching); null without one.</summary>
    public static string? Read(string path)
    {
        try
        {
            if (!File.Exists(path)) return null;
            var node = JsonNode.Parse(File.ReadAllText(path));
            return node?["ConnectionStrings"]?["Bytelog"]?.GetValue<string>() is { Length: > 0 } cs ? cs : null;
        }
        catch (Exception e) when (e is IOException or JsonException or InvalidOperationException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    /// <summary>Puts the file in place at once, owner-only (600).</summary>
    public static void Write(string path, string connectionString)
    {
        EnsureDirectory(path);
        var json = new JsonObject { ["ConnectionStrings"] = new JsonObject { ["Bytelog"] = connectionString } }
            .ToJsonString(new JsonSerializerOptions { WriteIndented = true });
        var temp = path + ".tmp-" + Guid.NewGuid().ToString("N");
        var options = new FileStreamOptions { Mode = FileMode.CreateNew, Access = FileAccess.Write };
        if (!OperatingSystem.IsWindows()) options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
        try
        {
            using (var w = new StreamWriter(temp, System.Text.Encoding.UTF8, options)) w.Write(json);
            File.Move(temp, path, overwrite: true);
        }
        finally
        {
            if (File.Exists(temp)) File.Delete(temp);
        }
    }

    public static void Delete(string path)
    {
        if (File.Exists(path)) File.Delete(path);
    }

    private static string EnsureDirectory(string path)
    {
        var dir = Path.GetDirectoryName(path)!;
        Directory.CreateDirectory(dir);
        return dir;
    }
}
