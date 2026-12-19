using Bytelog.Api.LinkPreviews;

namespace Bytelog.Api.Tests;

public class VideoPosterTests
{
    [Theory]
    [InlineData("youtube", "dQw4w9WgXcQ", true)]
    [InlineData("youtube", "a-b_c-d_e-f", true)]
    [InlineData("youtube", "dQw4w9WgXc", false)]     // 10 characters
    [InlineData("youtube", "dQw4w9WgXcQQ", false)]   // 12
    [InlineData("youtube", "dQw4w9WgX/Q", false)]
    [InlineData("youtube", "../../../..", false)]
    [InlineData("youtube", "dQw4w9WgXc%", false)]
    [InlineData("youtube", null, false)]
    [InlineData("vimeo", "76979871", true)]
    [InlineData("vimeo", "1", true)]
    [InlineData("vimeo", "12345678901234567890", true)]
    [InlineData("vimeo", "123456789012345678901", false)]
    [InlineData("vimeo", "7697987a", false)]
    [InlineData("vimeo", "", false)]
    [InlineData("vimeo", "76979871\n", false)]
    [InlineData("dailymotion", "x7tgad0", false)]
    [InlineData(null, "dQw4w9WgXcQ", false)]
    [InlineData("YouTube", "dQw4w9WgXcQ", false)]
    public void Ids_are_checked(string? provider, string? id, bool valid) => Assert.Equal(valid, VideoPosterService.IsValid(provider, id));
}
