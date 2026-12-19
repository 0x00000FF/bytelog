using System.Runtime.InteropServices;
using System.Text;

namespace Bytelog.Api.Maintenance;

/// <summary>The disk a folder is on: where it is mounted, what it is, and how much of it this process may still use.</summary>
/// <param name="Mount">The mount point (Unix) or drive root (Windows) the folder lives under.</param>
/// <param name="Device">The device or volume behind it (e.g. /dev/disk3s5, /dev/sda1, a volume label).</param>
/// <param name="AvailableBytes">What this process's user may still write (<see cref="DriveInfo.AvailableFreeSpace"/>: quotas and reserved blocks count).</param>
public sealed record DiskInfo(string Path, string Mount, string? Device, string? Format, long TotalBytes, long AvailableBytes);

public static partial class DiskProbe
{
    public static DiskInfo Of(string folder)
    {
        var path = RealPath(System.IO.Path.GetFullPath(folder));
        var (mount, device, format) = MountOf(path);
        var drive = new DriveInfo(mount);
        return new DiskInfo(path, mount, device, format ?? Try(() => drive.DriveFormat), drive.TotalSize, drive.AvailableFreeSpace);
    }

    /// <summary>Links resolved, so the folder is matched against the mount it is really on.</summary>
    private static string RealPath(string path)
    {
        if (OperatingSystem.IsWindows()) return path;
        // The folder may not exist yet: resolve the nearest existing parent.
        var existing = path;
        while (!Directory.Exists(existing) && System.IO.Path.GetDirectoryName(existing) is { } parent) existing = parent;
        var p = realpath(existing, IntPtr.Zero);
        if (p == IntPtr.Zero) return path;
        try
        {
            var resolved = Marshal.PtrToStringUTF8(p) ?? existing;
            return existing.Length == path.Length ? resolved : resolved.TrimEnd('/') + path[existing.Length..];
        }
        finally
        {
            free(p);
        }
    }

    private static (string Mount, string? Device, string? Format) MountOf(string path)
    {
        if (OperatingSystem.IsMacOS() && MacStatfs(path) is { } mac) return mac;
        if (OperatingSystem.IsLinux() && LinuxMount(path) is { } linux) return linux;
        // Elsewhere (and as a fallback): the longest drive root the path starts with.
        var best = DriveInfo.GetDrives()
            .Where(d => IsUnder(path, d.RootDirectory.FullName))
            .MaxBy(d => d.RootDirectory.FullName.Length);
        if (best is null) return (System.IO.Path.GetPathRoot(path) ?? "/", null, null);
        return (best.RootDirectory.FullName, OperatingSystem.IsWindows() ? Try(() => best.VolumeLabel) : null, Try(() => best.DriveFormat));
    }

    internal static bool IsUnder(string path, string root)
    {
        if (root == "/") return path.StartsWith('/');
        var r = root.TrimEnd('/', '\\');
        var cmp = OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
        return path.Equals(r, cmp) || path.StartsWith(r + '/', cmp) || path.StartsWith(r + '\\', cmp);
    }

    /// <summary>
    /// /proc/self/mountinfo: the mount point that holds the path (the longest prefix; the last one wins
    /// when mounts stack), its source device and type.
    /// </summary>
    internal static (string Mount, string? Device, string? Format)? LinuxMount(string path, string? mountinfo = null)
    {
        try
        {
            mountinfo ??= File.ReadAllText("/proc/self/mountinfo");
        }
        catch (IOException) { return null; }
        catch (UnauthorizedAccessException) { return null; }
        (string Mount, string? Device, string? Format)? best = null;
        foreach (var line in mountinfo.Split('\n', StringSplitOptions.RemoveEmptyEntries))
        {
            // id parent major:minor root mountpoint options [optional…] - fstype source superoptions
            var parts = line.Split(' ');
            var dash = Array.IndexOf(parts, "-");
            if (parts.Length < 5 || dash < 0 || dash + 2 >= parts.Length) continue;
            var mount = Unescape(parts[4]);
            if (!IsUnder(path, mount)) continue;
            if (best is null || mount.Length >= best.Value.Mount.Length) best = (mount, Unescape(parts[dash + 2]), parts[dash + 1]);
        }
        return best;
    }

    /// <summary>mountinfo writes space, tab, newline and backslash as octal escapes.</summary>
    private static string Unescape(string s) => OctalEscape().Replace(s, m => ((char)Convert.ToInt32(m.Value[1..], 8)).ToString());

    [System.Text.RegularExpressions.GeneratedRegex(@"\\[0-7]{3}")]
    private static partial System.Text.RegularExpressions.Regex OctalEscape();

    /// <summary>statfs(2) on macOS names the volume a path is on (firmlinks such as /Users included).</summary>
    private static (string Mount, string? Device, string? Format)? MacStatfs(string path)
    {
        // struct statfs (64-bit inodes): 2×u32, 5×u64, fsid (2×i32), owner, type, flags, subtype (u32 each),
        // fstypename[16], mntonname[1024], mntfromname[1024], flags_ext, reserved[7].
        const int typeOffset = 4 + 4 + 8 * 5 + 8 + 4 * 4;
        var buf = new byte[typeOffset + 16 + 1024 + 1024 + 4 * 8];
        var ok = RuntimeInformation.ProcessArchitecture == Architecture.X64 ? statfs64(path, buf) : statfs(path, buf);
        if (ok != 0) return null;
        static string Str(ReadOnlySpan<byte> b)
        {
            var end = b.IndexOf((byte)0);
            return Encoding.UTF8.GetString(end >= 0 ? b[..end] : b);
        }
        var format = Str(buf.AsSpan(typeOffset, 16));
        var mount = Str(buf.AsSpan(typeOffset + 16, 1024));
        var device = Str(buf.AsSpan(typeOffset + 16 + 1024, 1024));
        return mount.Length == 0 ? null : (mount, device.Length == 0 ? null : device, format.Length == 0 ? null : format);
    }

    private static string? Try(Func<string> f)
    {
        try { return f(); }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or DriveNotFoundException) { return null; }
    }

    [DllImport("libc", SetLastError = true)]
    private static extern IntPtr realpath(string path, IntPtr resolved);

    [DllImport("libc")]
    private static extern void free(IntPtr p);

    [DllImport("libc", EntryPoint = "statfs", SetLastError = true)]
    private static extern int statfs(string path, byte[] buf);

    [DllImport("libc", EntryPoint = "statfs$INODE64", SetLastError = true)]
    private static extern int statfs64(string path, byte[] buf);
}
