import type { Messages } from "@/i18n/messages";

/**
 * Settings that can be found from the admin sidebar. `label` must be the exact text the page shows
 * for the setting (heading, field label or checkbox label): after navigating, the search looks for
 * that text on the page to scroll to it. `keywords` are extra words in any language.
 */
export interface SettingEntry {
  /** The admin page, as in TABS (segment). */
  segment: string;
  label: (m: Messages) => string;
  /** A page under the tab's page (e.g. /admin/csp/reports); the tab's own page when left out. */
  href?: string;
  /** The section the setting sits in, shown with the result. */
  section?: (m: Messages) => string;
  keywords?: string[];
}

const site = (label: (m: Messages) => string, section: (m: Messages) => string, keywords: string[] = []): SettingEntry =>
  ({ segment: "site", label, section, keywords });
const comments = (label: (m: Messages) => string, section: (m: Messages) => string, keywords: string[] = []): SettingEntry =>
  ({ segment: "settings", label, section, keywords });
const mail = (label: (m: Messages) => string, section: (m: Messages) => string, keywords: string[] = []): SettingEntry =>
  ({ segment: "mail", label, section, keywords: ["smtp", "email", "mail", ...keywords] });
const llm = (label: (m: Messages) => string, section: (m: Messages) => string, keywords: string[] = []): SettingEntry =>
  ({ segment: "llm", label, section, keywords: ["llm", "ai", ...keywords] });
const integrations = (label: (m: Messages) => string, section: (m: Messages) => string, keywords: string[] = []): SettingEntry =>
  ({ segment: "integrations", label, section, keywords: ["integration", "api", "연동", "연결", ...keywords] });
const langpacks = (label: (m: Messages) => string, section: (m: Messages) => string, keywords: string[] = []): SettingEntry =>
  ({ segment: "langpacks", label, section, keywords: ["language pack", "language", "i18n", "locale", "translation", "언어", "다국어", "번역", "言語", ...keywords] });
const extensions = (label: (m: Messages) => string, section: (m: Messages) => string, keywords: string[] = []): SettingEntry =>
  ({ segment: "extensions", label, section, keywords: ["theme", "plugin", "extension", "테마", "플러그인", "확장", "テーマ", "プラグイン", ...keywords] });
const csp = (href: string, label: (m: Messages) => string, section: (m: Messages) => string, keywords: string[] = []): SettingEntry =>
  ({ segment: "csp", href, label, section, keywords: ["csp", "content security policy", "보안", ...keywords] });

export const SETTINGS: SettingEntry[] = [
  site((m) => m.site.general, (m) => m.site.general),
  site((m) => m.site.name, (m) => m.site.general, ["title", "brand", "blog name", "header", "헤더", "블로그 이름", "제목"]),
  site((m) => m.site.description, (m) => m.site.general),
  site((m) => m.site.siteUrl, (m) => m.site.general, ["url", "domain", "도메인", "주소"]),
  site((m) => m.site.members, (m) => m.site.members),
  site((m) => m.site.allowRegistration, (m) => m.site.members, ["signup", "register", "회원가입"]),
  site((m) => m.site.requireEmailVerification, (m) => m.site.members, ["email", "verify"]),
  site((m) => m.site.postPolicy, (m) => m.site.members, ["write", "post", "글쓰기"]),
  site((m) => m.site.visits, (m) => m.site.visits),
  site((m) => m.site.retention, (m) => m.site.visits, ["log", "기록"]),

  comments((m) => m.admin.settings.accounts, (m) => m.admin.settings.accounts),
  comments((m) => m.common.member, (m) => m.admin.settings.accounts),
  comments((m) => m.common.guest, (m) => m.admin.settings.accounts, ["anonymous", "익명"]),
  comments((m) => m.admin.settings.sns, (m) => m.admin.settings.sns,
    ["oauth", "sso", "github", "google", "kakao", "naver", "카카오", "네이버", "구글", "깃허브", "login", "로그인"]),
  comments((m) => m.admin.settings.oidc, (m) => m.admin.settings.sns, ["oidc", "sso", "keycloak", "authentik", "okta", "entra"]),
  comments((m) => m.admin.settings.clientId, (m) => m.admin.settings.sns, ["oauth", "key", "키"]),
  comments((m) => m.admin.settings.clientSecret, (m) => m.admin.settings.sns, ["oauth", "key", "secret", "키"]),
  comments((m) => m.admin.settings.issuer, (m) => m.admin.settings.oidc, ["oidc"]),
  comments((m) => m.admin.settings.scopes, (m) => m.admin.settings.oidc, ["oidc"]),
  comments((m) => m.admin.settings.guestbookOpen, (m) => m.admin.settings.guestbook, ["guestbook", "방명록", "ゲストブック"]),

  mail((m) => m.site.mail.server, (m) => m.site.mail.server),
  mail((m) => m.site.mail.host, (m) => m.site.mail.server),
  mail((m) => m.site.mail.port, (m) => m.site.mail.server),
  mail((m) => m.site.mail.security, (m) => m.site.mail.server, ["tls", "ssl", "starttls"]),
  mail((m) => m.site.mail.username, (m) => m.site.mail.server),
  mail((m) => m.site.mail.password, (m) => m.site.mail.server),
  mail((m) => m.site.mail.sender, (m) => m.site.mail.sender),
  mail((m) => m.site.mail.fromAddress, (m) => m.site.mail.sender, ["from"]),
  mail((m) => m.site.mail.fromName, (m) => m.site.mail.sender, ["from"]),
  mail((m) => m.site.mail.test, (m) => m.site.mail.test),

  llm((m) => m.translate.settings.translation, (m) => m.translate.settings.translation, ["translate", "번역"]),
  llm((m) => m.translate.settings.enabled, (m) => m.translate.settings.translation, ["translate", "auto"]),
  llm((m) => m.translate.settings.provider, (m) => m.translate.settings.provider,
    ["anthropic", "claude", "openai", "gpt", "gemini", "deepseek", "glm", "zhipu", "ollama"]),
  llm((m) => m.translate.settings.newKey, (m) => m.translate.settings.provider, ["api key", "key", "키"]),
  llm((m) => m.translate.settings.baseUrl, (m) => m.translate.settings.provider, ["url", "endpoint", "openai compatible"]),
  llm((m) => m.translate.settings.region, (m) => m.translate.settings.provider, ["glm", "china"]),
  llm((m) => m.translate.settings.agent, (m) => m.translate.settings.provider, ["agent", "claude code", "codex", "cli"]),
  llm((m) => m.translate.settings.model, (m) => m.translate.settings.model, ["model"]),
  { segment: "editor", label: (m) => m.admin.titles.editor, section: (m) => m.admin.titles.editor,
    keywords: ["editor", "feature", "comment", "guestbook", "에디터", "기능", "댓글", "방명록", "エディター", "機能"] },
  extensions((m) => m.extensions.themes, (m) => m.extensions.themes, ["design", "color", "layout", "디자인", "색", "레이아웃"]),
  extensions((m) => m.extensions.plugins, (m) => m.extensions.plugins, ["editor", "block", "에디터", "블록"]),
  extensions((m) => m.extensions.safeMode.title, (m) => m.extensions.safeMode.title, ["safe mode", "안전"]),
  extensions((m) => m.extensions.keys.title, (m) => m.extensions.keys.title, ["gpg", "pgp", "signature", "key", "서명", "키"]),
  langpacks((m) => m.langpacks.title, (m) => m.langpacks.title, ["ui text", "문구"]),
  langpacks((m) => m.langpacks.create, (m) => m.langpacks.create, ["new", "add", "추가", "만들기"]),
  langpacks((m) => m.langpacks.code, (m) => m.langpacks.create, ["bcp 47", "code", "코드"]),
  langpacks((m) => m.langpacks.base, (m) => m.langpacks.create, ["fallback", "기준"]),
  langpacks((m) => m.langpacks.export, (m) => m.langpacks.title, ["json", "export", "download"]),
  integrations((m) => m.integrations.youtube.youtube, (m) => m.integrations.youtube.youtube, ["youtube", "video", "search", "유튜브", "영상", "검색"]),
  integrations((m) => m.integrations.youtube.apiKey, (m) => m.integrations.youtube.youtube, ["youtube", "api key", "key", "키", "data api"]),

  csp("/admin/csp", (m) => m.csp.mode, (m) => m.csp.tabs.policy, ["enforce", "report only", "block"]),
  csp("/admin/csp/sources", (m) => m.csp.presets, (m) => m.csp.tabs.sources,
    ["preset", "youtube", "vimeo", "google fonts", "gravatar", "naver", "kakao", "프리셋"]),
  csp("/admin/csp/sources", (m) => m.csp.sources, (m) => m.csp.tabs.sources,
    ["origin", "domain", "embed", "iframe", "youtube", "cdn", "script-src", "img-src", "frame-src", "출처", "도메인", "임베드"]),
  csp("/admin/csp", (m) => m.csp.header, (m) => m.csp.tabs.policy, ["header"]),
  csp("/admin/csp/reports", (m) => m.csp.reports, (m) => m.csp.tabs.reports, ["violation", "report-uri", "위반"]),

  { segment: "storage", label: (m) => m.storage.disk, section: (m) => m.storage.disk, keywords: ["disk", "storage", "space", "용량", "디스크"] },
  { segment: "storage", label: (m) => m.storage.database, section: (m) => m.storage.database, keywords: ["database", "postgres", "db", "size"] },
];

const CHO = "ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ";

/** Hangul syllables → their initial consonants (초성), other characters unchanged. */
export function initials(text: string): string {
  let out = "";
  for (const ch of text) {
    const code = ch.charCodeAt(0) - 0xac00;
    out += code >= 0 && code < 11172 ? CHO[Math.floor(code / 588)] : ch;
  }
  return out;
}

export const normalize = (s: string) => s.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
const onlyInitials = (s: string) => /^[ㄱ-ㅎ]+$/.test(s);

/**
 * 0 when `query` doesn't match; higher is better. Every word of the query has to match the label,
 * section, page or a keyword; a word of bare initial consonants (ㅅㅇㅌ) matches by 초성.
 */
export function score(query: string, label: string, context: string[], keywords: string[]): number {
  const words = normalize(query).split(" ").filter(Boolean);
  if (words.length === 0) return 0;
  const l = normalize(label);
  const rest = [...context, ...keywords].map(normalize);
  let total = 0;
  for (const w of words) {
    if (l.startsWith(w)) total += 6;
    else if (l.includes(w)) total += 4;
    else if (onlyInitials(w) && initials(l).replace(/\s/g, "").includes(w)) total += 3;
    else if (rest.some((r) => r.includes(w))) total += 1;
    else if (onlyInitials(w) && rest.some((r) => initials(r).replace(/\s/g, "").includes(w))) total += 1;
    else return 0;
  }
  return total;
}
