import Link from "next/link";
import type { Author } from "@/lib/types";
import { ProviderIcon } from "./ProviderIcon";

/** Profile picture, or the first letter of the name on a tinted disc. */
export function Avatar({ name, url, size = 28 }: { name: string; url: string | null; size?: number }) {
  const style = { width: size, height: size, fontSize: Math.round(size * 0.45) };
  return url
    // eslint-disable-next-line @next/next/no-img-element -- served by the API (or the SNS provider)
    ? <img src={url} alt="" className="avatar" style={style} loading="lazy" referrerPolicy="no-referrer" />
    : <span className="avatar avatar-initial" style={style} aria-hidden="true">{[...name.trim()][0]?.toUpperCase() ?? "?"}</span>;
}

/** Members and SNS users link to their profile; guests are shown as "이름(a.b.*.*)" without one. */
export function AuthorLink({ author, withAvatar = false }: { author: Author; withAvatar?: boolean }) {
  const content = (
    <>
      {withAvatar && <Avatar name={author.name} url={author.avatarUrl} size={26} />}
      <span>{author.name}</span>
      {author.kind === "sns" && author.provider && <ProviderIcon provider={author.provider} />}
    </>
  );
  if (author.kind === "guest") return <span className="author guest">{content}</span>;
  return <Link href={`/u/${encodeURIComponent(author.username)}`} className="author">{content}</Link>;
}
