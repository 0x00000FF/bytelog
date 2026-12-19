using Bytelog.Api.Maintenance;

namespace Bytelog.Api.Tests;

public class DiskProbeTests
{
    private const string MountInfo = """
        22 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw
        30 22 0:25 / /proc rw,nosuid - proc proc rw
        41 22 8:17 / /srv/data rw,relatime shared:5 - xfs /dev/sdb1 rw
        42 41 0:40 / /srv/data/bytelog\040files rw,relatime - btrfs /dev/sdc1 rw
        43 22 0:41 / /srv/database rw - ext4 /dev/sdd1 rw
        """;

    [Theory]
    [InlineData("/srv/data/storage/files", "/srv/data", "/dev/sdb1", "xfs")]
    [InlineData("/srv/data/bytelog files/storage", "/srv/data/bytelog files", "/dev/sdc1", "btrfs")]
    [InlineData("/srv/databases/x", "/", "/dev/sda1", "ext4")]   // a longer name is not the same folder
    [InlineData("/srv/database", "/srv/database", "/dev/sdd1", "ext4")]
    public void Linux_picks_the_mount_that_holds_the_folder(string path, string mount, string device, string format)
    {
        var m = DiskProbe.LinuxMount(path, MountInfo);
        Assert.Equal((mount, device, format), (m!.Value.Mount, m.Value.Device, m.Value.Format));
    }

    [Fact]
    public void A_later_mount_on_the_same_point_wins()
    {
        var info = MountInfo + "\n50 22 0:50 / /srv/data rw - overlay overlay rw\n";
        Assert.Equal("overlay", DiskProbe.LinuxMount("/srv/data/storage", info)!.Value.Device);
    }

    [Fact]
    public void Reports_the_disk_of_a_real_folder()
    {
        var dir = Directory.CreateTempSubdirectory("bytelog-disk-").FullName;
        try
        {
            var disk = DiskProbe.Of(Path.Combine(dir, "not", "yet"));
            Assert.True(disk.TotalBytes > 0);
            Assert.InRange(disk.AvailableBytes, 0, disk.TotalBytes);
            Assert.False(string.IsNullOrEmpty(disk.Mount));
            Assert.True(DiskProbe.IsUnder(disk.Path, disk.Mount), $"{disk.Path} under {disk.Mount}");
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }
}
