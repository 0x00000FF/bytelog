using System.Net;

namespace Bytelog.Api.Mail;

/// <summary>The few mails the site sends, in the reader's language. Plain text plus a simple HTML part.</summary>
public static class MailTemplates
{
    public sealed record Mail(string Subject, string Text, string Html);

    public static Mail Verify(string locale, string site, string link) => locale switch
    {
        "en" => Build($"[{site}] Confirm your email address", $"Confirm this email address for your {site} account:",
            "Confirm email address", "The link works once and expires in 24 hours. If you didn't ask for this, ignore this mail.", link),
        "ja" => Build($"[{site}] メールアドレスの確認", $"{site} のアカウントにこのメールアドレスを登録します。下のリンクで確認してください。",
            "メールアドレスを確認する", "リンクは一度だけ、24時間有効です。心当たりがなければこのメールは無視してください。", link),
        _ => Build($"[{site}] 이메일 주소 인증", $"{site} 계정에 이 이메일 주소를 등록합니다. 아래 링크로 인증해 주세요.",
            "이메일 주소 인증하기", "링크는 한 번만, 24시간 동안 쓸 수 있습니다. 요청한 적이 없다면 이 메일을 무시하세요.", link),
    };

    public static Mail Test(string locale, string site) => locale switch
    {
        "en" => new($"[{site}] Test mail", $"This is a test mail from {site}.", $"<p>This is a test mail from {WebUtility.HtmlEncode(site)}.</p>"),
        "ja" => new($"[{site}] テストメール", $"{site} からのテストメールです。", $"<p>{WebUtility.HtmlEncode(site)} からのテストメールです。</p>"),
        _ => new($"[{site}] 테스트 메일", $"{site}에서 보낸 테스트 메일입니다.", $"<p>{WebUtility.HtmlEncode(site)}에서 보낸 테스트 메일입니다.</p>"),
    };

    private static Mail Build(string subject, string lead, string button, string note, string link)
    {
        var text = $"{lead}\n\n{link}\n\n{note}\n";
        var l = WebUtility.HtmlEncode(link);
        var html = $"""
            <div style="font-family:sans-serif;max-width:32rem;line-height:1.6;color:#222">
              <p>{WebUtility.HtmlEncode(lead)}</p>
              <p><a href="{l}" style="display:inline-block;padding:.6rem 1.1rem;background:#8a4b2a;color:#fff;border-radius:8px;text-decoration:none">{WebUtility.HtmlEncode(button)}</a></p>
              <p style="font-size:.85rem;color:#666">{WebUtility.HtmlEncode(note)}<br><a href="{l}" style="color:#666">{l}</a></p>
            </div>
            """;
        return new Mail(subject, text, html);
    }
}
