import "@/styles/plugin-block.css";
import { linkImageUrl } from "./media-urls";
import { NO_EMBEDS, type EmbedPolicy } from "@/lib/doc/embeds";
import { docShape, inlineText, refKind, type Block, type CodeBlock, type Doc, type LayoutGroup, type LinkBlock, type VideoBlock } from "@/lib/doc/schema";
import { RefText } from "./RefText";
import { languageName, tokens } from "./highlight";
import { MathView } from "./Math";
import { Caption } from "./Caption";
import { CopyButton } from "./CopyButton";
import { DocFile } from "./DocFile";
import { DocImage } from "./DocImage";
import { DocInteractive } from "./DocInteractive";
import { DocTable } from "./DocTable";
import { DocVideo } from "./DocVideo";
import { Exif } from "./exif";
import { Inlines } from "./Inlines";
import { Icon, faCheck, faGitAlt, faGithub, faGitlab, faHashtag, faPlay } from "../icons";
import { docToc, headingId } from "@/lib/doc/toc";
import { TocSource } from "./Toc";
import { buildModel, type DocMessages, type DocModel } from "./model";
import "@/styles/doc.css";

/**
 * A post document, as published. Server-safe (no hooks): public posts render on the server, code
 * highlighted there too; protected posts render the same tree on the client after decryption.
 * Interactive pieces (lightbox, copy buttons, files, citations' scrolling) are client components
 * inside it. `toc`: this is the page's post, whose headings make the page's table of contents.
 */
export function DocView({ doc, t, locale, lang, embeds = NO_EMBEDS, toc = false }: {
  doc: Doc; t: DocMessages; locale: string; lang?: string; embeds?: EmbedPolicy; toc?: boolean;
}) {
  const model = { ...buildModel(doc, t, locale), embeds };
  const shape = docShape(doc);
  return (
    <DocInteractive images={model.images} model={{ t, locale, captions: model.captions, refs: model.refs, sources: doc.refs }}>
      <div className={`doc doc-shape-${shape}`} lang={lang}>
        {model.groups.map((g, i) => <Group key={g.rows[0]?.id ?? i} group={g} model={model} />)}
        <References model={model} />
      </div>
      {/* Per language: switching to a translation starts over on its headings. */}
      {toc && <TocSource key={lang ?? ""} items={docToc(doc)} />}
    </DocInteractive>
  );
}

/** Rows tied together by spans as one grid; a single row is a grid of its own. */
function Group({ group, model }: { group: LayoutGroup; model: DocModel }) {
  const cols = group.widths && group.widths.length === group.columns
    ? group.widths.map((w) => `minmax(0, ${Number(w.toFixed(4))}fr)`).join(" ")
    : `repeat(${group.columns}, minmax(0, 1fr))`;
  return (
    <div className="doc-group" style={{ "--doc-cols": cols } as React.CSSProperties} data-row={group.rows[0]?.id}>
      {group.placements.map((p) => (
        <div key={p.block.id} className="doc-cell" data-block={p.block.id}
          style={group.columns > 1 || group.rows.length > 1
            ? { gridColumn: p.column, gridRow: `${p.rowStart} / span ${p.rowSpan}` } : undefined}>
          <BlockView block={p.block} model={model} />
        </div>
      ))}
    </div>
  );
}

function BlockView({ block, model }: { block: Block; model: DocModel }) {
  switch (block.type) {
    case "paragraph":
      return <p className="doc-p" id={`b-${block.id}`}><Inlines runs={block.text} model={model} /></p>;
    case "heading": {
      const H = `h${block.level}` as "h2" | "h3" | "h4";
      return (
        <H className="doc-h" id={headingId(block.id)}>
          <Inlines runs={block.text} model={model} />
          <a className="doc-h-anchor" href={`#${headingId(block.id)}`} data-anchor="" aria-label={model.t.headingLink}>
            <Icon icon={faHashtag} className="doc-h-anchor-hash" /><Icon icon={faCheck} className="doc-h-anchor-done" />
          </a>
        </H>
      );
    }
    case "quote":
      return <blockquote className="doc-quote" id={`b-${block.id}`}><Inlines runs={block.text} model={model} /></blockquote>;
    case "list": {
      const L = block.ordered ? "ol" : "ul";
      return (
        <L className="doc-list" id={`b-${block.id}`}>
          {block.items.map((item, i) => <li key={i}><Inlines runs={item} model={model} /></li>)}
        </L>
      );
    }
    case "divider":
      return <hr className="doc-hr" />;
    case "table":
      return <DocTable block={block} model={model} />;
    case "image": {
      const caption = model.captions.get(block.id);
      return (
        <figure className="doc-figure doc-image" id={`b-${block.id}`} data-size={block.size}
          style={block.size ? ({ "--image-size": `${block.size}%` } as React.CSSProperties) : undefined}>
          <DocImage block={block} />
          {(caption || block.exif) && (
            <Caption kind="figure" n={caption?.n} runs={caption ? block.caption : undefined} model={model}>
              {block.exif && <Exif exif={block.exif} locale={model.locale} />}
            </Caption>
          )}
        </figure>
      );
    }
    case "video":
      return <Video block={block} model={model} />;
    case "code":
      return <Code block={block} model={model} />;
    case "file":
      return <div className="doc-file-block" id={`b-${block.id}`}><DocFile file={block.file} archive={block.archive} /></div>;
    case "link":
      return <LinkCard block={block} />;
    case "math":
      return <div id={`b-${block.id}`}><MathView tex={block.tex} number={model.equations.get(block.id)} /></div>;
    case "plugin":
      // The plugin's view takes over once its module runs (lib/plugin-runtime); until then, and where
      // it can't, the block's text. Data the server found stale, and any in a protected post (which
      // the server can't check), never reach the plugin's code.
      if (block.stale) {
        return (
          <div className="doc-plugin doc-plugin-fallback" id={`b-${block.id}`}>
            {block.fallback.split(/\n{2,}/).filter((t) => t.trim()).map((t, i) => <p key={i} className="doc-p">{t}</p>)}
          </div>
        );
      }
      return (
        <bytelog-plugin className="doc-plugin" id={`b-${block.id}`} data-plugin={block.plugin} data-block={block.block}
          data-json={JSON.stringify(block.data)}>
          {block.fallback.split(/\n{2,}/).filter((t) => t.trim()).map((t, i) => <p key={i} className="doc-p">{t}</p>)}
        </bytelog-plugin>
      );
    default:
      return null;
  }
}

export const embedUrl = (provider: "youtube" | "vimeo", id: string) =>
  provider === "youtube" ? `https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}` : `https://player.vimeo.com/video/${encodeURIComponent(id)}`;
export const watchUrl = (provider: "youtube" | "vimeo", id: string) =>
  provider === "youtube" ? `https://www.youtube.com/watch?v=${encodeURIComponent(id)}` : `https://vimeo.com/${encodeURIComponent(id)}`;

function Video({ block, model }: { block: VideoBlock; model: DocModel & { embeds?: EmbedPolicy } }) {
  const caption = model.captions.get(block.id);
  const src = block.source;
  return (
    <figure className="doc-figure doc-video" id={`b-${block.id}`}>
      {"file" in src ? <DocVideo file={src.file} poster={block.poster} title={block.caption ? inlineText(block.caption) : undefined} /> : (
        <>
          {model.embeds?.[src.embed.provider] ? (
            <>
              {/* The player has its own link to the provider; no URL under it. */}
              <div className="doc-video-frame">
                <iframe src={embedUrl(src.embed.provider, src.embed.id)} title={src.embed.provider === "youtube" ? "YouTube" : "Vimeo"}
                  loading="lazy" allow="encrypted-media; picture-in-picture; fullscreen" allowFullScreen
                  referrerPolicy="strict-origin-when-cross-origin" />
              </div>
            </>
          ) : (
            // The CSP doesn't let this page frame the player: a card that opens the video instead.
            <a className="doc-video-frame doc-video-card" href={watchUrl(src.embed.provider, src.embed.id)} target="_blank" rel="noopener noreferrer"
              aria-label={(src.embed.provider === "youtube" ? model.t.watchOnYoutube : model.t.watchOnVimeo)}>
              {block.poster?.preview && (
                // eslint-disable-next-line @next/next/no-img-element -- this site's own thumbnail endpoint
                <img src={`/api/link-previews/${encodeURIComponent(block.poster.preview.id)}/image`} alt="" loading="lazy"
                  width={block.poster.preview.width} height={block.poster.preview.height} />
              )}
              <span className="doc-video-card-play" aria-hidden="true"><Icon icon={faPlay} /></span>
              <span className="doc-video-card-label">{src.embed.provider === "youtube" ? model.t.watchOnYoutube : model.t.watchOnVimeo}</span>
            </a>
          )}
        </>
      )}
      {caption && block.caption && <Caption kind="video" n={caption.n} runs={block.caption} model={model} />}
    </figure>
  );
}

/** Highlighted tokens cut into lines (a token may span several). */
function tokenLines(code: string, language: string) {
  const lines: React.ReactNode[][] = [[]];
  tokens(code, language).forEach((tk, i) => {
    tk.text.split("\n").forEach((part, k) => {
      if (k > 0) lines.push([]);
      if (part) lines[lines.length - 1].push(tk.classes.length ? <span key={`${i}-${k}`} className={tk.classes.join(" ")}>{part}</span> : part);
    });
  });
  return lines;
}

export const shortCommit = (sha: string) => sha.slice(0, 7);
const GIT_ICONS = { github: faGithub, gitlab: faGitlab, gitea: faGitAlt, other: faGitAlt };

function Code({ block, model }: { block: CodeBlock; model: DocModel }) {
  const caption = model.captions.get(block.id);
  const src = block.source;
  const name = block.filename || (src?.kind === "git" ? src.path : src?.kind === "file" ? src.file.name : undefined);
  const lines = block.lines;
  return (
    <figure className="doc-figure doc-code-figure" id={`b-${block.id}`}>
      <div className="doc-code">
        <div className="doc-code-bar">
          {name && <span className="doc-code-file">{name}</span>}
          {lines && <span className="doc-code-range">{lines.start === lines.end ? `L${lines.start}` : `L${lines.start}–L${lines.end}`}</span>}
          {src?.kind === "git" && (
            <a className="doc-code-source" href={src.url} target="_blank" rel="noopener noreferrer" title={src.commit || src.url}>
              <Icon icon={GIT_ICONS[src.provider] ?? faGitAlt} />
              {src.commit ? <> {src.repo} <span className="doc-code-commit">@{shortCommit(src.commit)}</span></> : <> {src.url}</>}
            </a>
          )}
          <span className="doc-code-lang">{languageName(block.language)}</span>
          <CopyButton text={block.code} label={model.t.copyCode} />
        </div>
        <pre><code className={`hljs language-${block.language}${lines ? " doc-code-numbered" : ""}`}
          style={lines ? ({ "--doc-gutter": `${String(lines.end).length}ch` } as React.CSSProperties) : undefined}>
          {lines
            ? tokenLines(block.code, block.language).map((line, i) => (
              <span key={i} className="doc-code-line" data-n={lines.start + i}>{line.length ? line : "\u200b"}</span>))
            : tokens(block.code, block.language).map((tk, i) =>
              tk.classes.length ? <span key={i} className={tk.classes.join(" ")}>{tk.text}</span> : tk.text)}
        </code></pre>
      </div>
      {caption && block.caption && <Caption kind="code" n={caption.n} runs={block.caption} model={model} />}
    </figure>
  );
}

export const hostOf = (url: string) => { try { return new URL(url).host; } catch { return url; } };
export { linkImageUrl };

function LinkCard({ block }: { block: LinkBlock }) {
  const host = hostOf(block.url);
  return (
    <a className="doc-link-card" id={`b-${block.id}`} href={block.url} target="_blank" rel="noopener noreferrer nofollow ugc">
      {block.image && (
        <span className="doc-link-thumb">
          {/* eslint-disable-next-line @next/next/no-img-element -- our own thumbnail of the page's image */}
          <img src={linkImageUrl(block.image.id)} width={block.image.width} height={block.image.height} alt="" loading="lazy" />
        </span>
      )}
      <span className="doc-link-body">
        <span className="doc-link-title">{block.title || host}</span>
        {block.description && <span className="doc-link-desc">{block.description}</span>}
        <span className="doc-link-site">{block.siteName && block.siteName !== host ? `${block.siteName} · ${host}` : host}</span>
      </span>
    </a>
  );
}

/** The numbered references, each with links back to where it is cited. */
function References({ model }: { model: DocModel }) {
  const refs = [...model.doc.refs].sort((a, b) => (model.refs.get(a.id) ?? 0) - (model.refs.get(b.id) ?? 0));
  if (refs.length === 0) return null;
  return (
    <section className="doc-refs" aria-label={model.t.references}>
      <h2 className="doc-refs-title">{model.t.references}</h2>
      <ol>
        {refs.map((r) => {
          const n = model.refs.get(r.id)!;
          const backs = model.citedFrom.get(r.id) ?? [];
          return (
            <li key={r.id} id={`ref-${n}`} className="doc-ref" data-kind={refKind(r)}>
              <span className="doc-ref-n">[{n}]</span>
              <span className="doc-ref-body">
                <RefText r={r} />
                {r.note && <> <span className="doc-ref-note">{r.note}</span></>}
                {backs.length > 0 && (
                  <span className="doc-ref-back">
                    {backs.map((id, k) => (
                      <a key={id} href={`#${id}`} data-back="" aria-label={model.t.backToCitation} title={model.t.backToCitation}>
                        ↩{backs.length > 1 ? <sup>{String.fromCharCode(97 + (k % 26))}</sup> : null}
                      </a>
                    ))}
                  </span>
                )}
              </span>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
