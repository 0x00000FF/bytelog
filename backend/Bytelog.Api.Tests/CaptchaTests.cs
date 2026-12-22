using System.Net;
using System.Text;
using Bytelog.Api.Captcha;
using Bytelog.Api.Csp;
using Microsoft.Extensions.Logging.Abstractions;

namespace Bytelog.Api.Tests;

public class CaptchaTests
{
    private sealed class Stub(Func<HttpRequestMessage, Task<HttpResponseMessage>> answer) : HttpMessageHandler
    {
        public List<string> Bodies { get; } = [];
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            Bodies.Add(await request.Content!.ReadAsStringAsync(ct));
            return await answer(request);
        }
    }

    private static Task<string?> Ask(Stub stub, string? siteKey = null) =>
        CaptchaVerifier.AskAsync(new HttpClient(stub), "https://verify.test/siteverify", "s3cret", "tok-en", siteKey,
            CaptchaProviders.Turnstile, NullLogger.Instance, CancellationToken.None);

    private static Stub Json(string json, HttpStatusCode status = HttpStatusCode.OK) =>
        new(_ => Task.FromResult(new HttpResponseMessage(status) { Content = new StringContent(json, Encoding.UTF8, "application/json") }));

    [Fact]
    public async Task A_good_answer_passes_and_sends_only_the_answer_and_secret()
    {
        var stub = Json("""{"success":true,"hostname":"blog.example"}""");
        Assert.Null(await Ask(stub));
        Assert.Equal("secret=s3cret&response=tok-en", stub.Bodies.Single());
    }

    [Fact]
    public async Task HCaptcha_also_gets_the_site_key()
    {
        var stub = Json("""{"success":true}""");
        Assert.Null(await Ask(stub, siteKey: "10000000-ffff-ffff-ffff-000000000001"));
        Assert.Contains("sitekey=10000000-ffff-ffff-ffff-000000000001", stub.Bodies.Single());
    }

    [Theory]
    [InlineData("""{"success":false,"error-codes":["invalid-input-response"]}""")]
    [InlineData("""{"success":"true"}""")]
    [InlineData("""{"success":1}""")]
    [InlineData("""{}""")]
    [InlineData("""[true]""")]
    [InlineData("true")]
    public async Task Anything_but_success_true_fails(string json) => Assert.Equal("captcha.failed", await Ask(Json(json)));

    [Fact]
    public async Task A_provider_that_cannot_answer_is_unavailable()
    {
        Assert.Equal("captcha.unavailable", await Ask(Json("{}", HttpStatusCode.InternalServerError)));
        Assert.Equal("captcha.unavailable", await Ask(Json("not json")));
        Assert.Equal("captcha.unavailable", await Ask(new Stub(_ => throw new HttpRequestException("down"))));
    }

    [Theory]
    [InlineData("0x4AAAAAAABkMYinukE8nzY", true)]
    [InlineData("10000000-ffff-ffff-ffff-000000000001", true)]
    [InlineData("6LeIxAcTAAAAAJcZVRqyHh71UMIEGNQ_MXmiIKhI", true)]
    [InlineData("", false)]
    [InlineData("a b", false)]
    [InlineData("key\"><script>", false)]
    [InlineData("key;", false)]
    public void Site_keys_are_plain_tokens(string key, bool ok) => Assert.Equal(ok, CaptchaProviders.IsSiteKey(key));

    [Fact]
    public void Keys_need_a_secret_the_first_time_only()
    {
        Assert.Equal(["captcha.secret_required"], CaptchaEndpoints.Validate(new("site-key", ""), configured: false).Errors["secret"]);
        Assert.Empty(CaptchaEndpoints.Validate(new("site-key", ""), configured: true).Errors);
        Assert.Equal(["captcha.secret"], CaptchaEndpoints.Validate(new("site-key", "with space"), configured: true).Errors["secret"]);
        Assert.Equal(["captcha.site_key"], CaptchaEndpoints.Validate(new(" ", "secret"), configured: true).Errors["siteKey"]);
        Assert.Equal("trimmed", CaptchaEndpoints.Validate(new(" trimmed ", "secret"), configured: false).SiteKey);
    }

    [Fact]
    public void The_policy_gets_the_providers_origins_only_while_it_is_in_use()
    {
        var admin = new Dictionary<string, string[]> { ["frame-src"] = ["https://www.youtube.com"] };
        var off = CspPolicy.Build(CaptchaProviders.WithCsp(admin, null), "n", dev: false, https: true);
        Assert.DoesNotContain("cloudflare", off);
        Assert.Contains("frame-src https://www.youtube.com;", off);

        var on = CspPolicy.Build(CaptchaProviders.WithCsp(admin, CaptchaProviders.Turnstile), "n", dev: false, https: true);
        Assert.Contains("frame-src https://www.youtube.com https://challenges.cloudflare.com;", on);
        Assert.Contains("'strict-dynamic' https://challenges.cloudflare.com;", on);
        Assert.Single(admin["frame-src"]);   // the admin's own list is left alone

        var h = CspPolicy.Build(CaptchaProviders.WithCsp(new Dictionary<string, string[]>(), CaptchaProviders.HCaptcha), "n", false, true);
        Assert.Contains("frame-src https://hcaptcha.com https://*.hcaptcha.com;", h);
        Assert.Contains("connect-src 'self' https://hcaptcha.com https://*.hcaptcha.com;", h);

        var r = CspPolicy.Build(CaptchaProviders.WithCsp(new Dictionary<string, string[]>(), CaptchaProviders.ReCaptcha), "n", false, true);
        Assert.Contains("frame-src https://www.google.com/recaptcha/ https://recaptcha.google.com/recaptcha/;", r);
        Assert.DoesNotContain("frame-src 'none'", r);
    }
}
