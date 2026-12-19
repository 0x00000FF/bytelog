import { feedRequest, feedResponse, loadFeed, xmlEscape as esc, type Feed } from "@/lib/feed";

/**
 * Atom 1.0 (RFC 4287) of the newest public posts (/atom.xml, ?category=, ?tag=, ?lang=): the same
 * posts as /rss.xml. Full text as escaped HTML content; a protected post has only a summary.
 */
export async function GET(request: Request) {
  const { category, tag, lang } = feedRequest(request.url);
  const feed = await loadFeed(category, tag, lang);
  return feedResponse(feed && atom(feed), "application/atom+xml");
}

const iso = (s: string) => new Date(s).toISOString();

function atom(feed: Feed): string {
  const self = new URL(`atom.xml${feed.query}`, feed.siteUrl).toString();
  const entries = feed.items.map((it) => [
    "  <entry>",
    `    <id>${esc(it.url)}</id>`,
    `    <title type="text">${esc(it.title)}</title>`,
    `    <link rel="alternate" type="text/html" href="${esc(it.url)}"/>`,
    `    <link rel="replies" type="text/html" href="${esc(`${it.url}#comments`)}"/>`,
    `    <published>${iso(it.published)}</published>`,
    `    <updated>${iso(it.updated)}</updated>`,
    `    <author><name>${esc(it.author)}</name></author>`,
    ...(it.category ? [`    <category term="${esc(it.category.name)}" scheme="${esc(new URL("category/", feed.siteUrl).toString())}" label="${esc(it.category.name)}"/>`] : []),
    ...it.tags.map((t) => `    <category term="${esc(t)}"/>`),
    `    <summary type="text">${esc(it.summary)}</summary>`,
    ...(it.thumbnail ? [`    <media:thumbnail url="${esc(it.thumbnail.url)}" width="${it.thumbnail.width}" height="${it.thumbnail.height}"/>`] : []),
    ...(it.html ? [`    <content type="html">${esc(it.html)}</content>`] : []),
    "  </entry>",
  ].join("\n"));
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<feed xmlns="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/"${feed.lang ? ` xml:lang="${feed.lang}"` : ""}>`,
    `  <id>${esc(self)}</id>`,
    `  <title type="text">${esc(feed.title)}</title>`,
    `  <subtitle type="text">${esc(feed.description)}</subtitle>`,
    `  <link rel="self" type="application/atom+xml" href="${esc(self)}"/>`,
    `  <link rel="alternate" type="text/html" href="${esc(feed.siteUrl)}"/>`,
    `  <updated>${iso(feed.updated)}</updated>`,
    `  <generator>bytelog</generator>`,
    ...entries,
    "</feed>",
    "",
  ].join("\n");
}
