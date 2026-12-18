import Link from "next/link";
import type { Author } from "@/lib/types";

/** Profile picture, or the first letter of the name on a tinted disc. */
export function Avatar({ name, url, size = 28 }: { name: string; url: string | null; size?: number }) {
  const style = { width: size, height: size, fontSize: Math.round(size * 0.45) };
  return url
    // eslint-disable-next-line @next/next/no-img-element -- served by the API with its own headers
    ? <img src={url} alt="" className="avatar" style={style} loading="lazy" />
    : <span className="avatar avatar-initial" style={style} aria-hidden="true">{[...name.trim()][0]?.toUpperCase() ?? "?"}</span>;
}

export function AuthorLink({ author, withAvatar = false }: { author: Author; withAvatar?: boolean }) {
  return (
    <Link href={`/u/${encodeURIComponent(author.username)}`} className="author">
      {withAvatar && <Avatar name={author.name} url={author.avatarUrl} size={26} />}
      <span>{author.name}</span>
    </Link>
  );
}
