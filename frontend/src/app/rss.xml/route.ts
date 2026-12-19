import { feedRequest, feedResponse, loadFeed, xmlEscape as esc, type Feed } from "@/lib/feed";

/**
 * RSS 2.0 of the newest public posts (/rss.xml, ?category=, ?tag=, ?lang=). Full text goes in
 * content:encoded; a protected post contributes only its title and link. Atom: /atom.xml.
 */
export async function GET(request: Request) {
  const { category, tag, lang } = feedRequest(request.url);
  const feed = await loadFeed(category, tag, lang);
  return feedResponse(feed && rss(feed), "application/rss+xml");
}

/** "]]>" cannot appear inside CDATA. */
const cdata = (s: string) => s.replace(/]]>/g, "]]]]><![CDATA[>");

function rss(feed: Feed): string {
  const self = new URL(`rss.xml${feed.query}`, feed.siteUrl).toString();
  const items = feed.items.map((it) => [
    "    <item>",
    `      <title>${esc(it.title)}</title>`,
    `      <link>${esc(it.url)}</link>`,
    `      <guid isPermaLink="true">${esc(it.url)}</guid>`,
    `      <pubDate>${new Date(it.published).toUTCString()}</pubDate>`,
    `      <dc:creator>${esc(it.author)}</dc:creator>`,
    ...(it.category ? [`      <category domain="${esc(it.category.url)}">${esc(it.category.name)}</category>`] : []),
    ...it.tags.map((t) => `      <category>${esc(t)}</category>`),
    `      <description>${esc(it.summary)}</description>`,
    ...(it.thumbnail ? [`      <media:thumbnail url="${esc(it.thumbnail.url)}" width="${it.thumbnail.width}" height="${it.thumbnail.height}"/>`] : []),
    ...(it.html ? [`      <content:encoded><![CDATA[${cdata(it.html)}]]></content:encoded>`] : []),
    `      <comments>${esc(`${it.url}#comments`)}</comments>`,
    "    </item>",
  ].join("\n"));
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:media="http://search.yahoo.com/mrss/">`,
    "  <channel>",
    `    <title>${esc(feed.title)}</title>`,
    `    <link>${esc(feed.siteUrl)}</link>`,
    `    <description>${esc(feed.description)}</description>`,
    `    <atom:link href="${esc(self)}" rel="self" type="application/rss+xml"/>`,
    `    <lastBuildDate>${new Date(feed.updated).toUTCString()}</lastBuildDate>`,
    "    <generator>bytelog</generator>",
    ...(feed.lang ? [`    <language>${feed.lang}</language>`] : []),
    ...items,
    "  </channel>",
    "</rss>",
    "",
  ].join("\n");
}
