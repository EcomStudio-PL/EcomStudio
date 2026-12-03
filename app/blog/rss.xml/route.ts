import { getBlogFeed } from "@/lib/server/grovnews-blog";
import { blogPath } from "@/lib/grovnews-blog";
import { absoluteUrl } from "@/lib/site";

/**
 * GrovNews — the RSS 2.0 feed of the PUBLIC blog. Read through the same public
 * function as /blog (published articles only, named columns): a draft, an
 * archived post or an admin field can never appear here.
 */
export const revalidate = 300;

const esc = (s: string) => s.replace(/[<>&'"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", "'": "&apos;", '"': "&quot;" })[c] as string);

export async function GET() {
  const cards = await getBlogFeed(null, 50).catch(() => []);
  const items = cards.map((c) => {
    const url = absoluteUrl(blogPath(c.slug));
    const date = c.publishedAt ? new Date(c.publishedAt).toUTCString() : "";
    return `<item><title>${esc(c.title)}</title><link>${esc(url)}</link><guid isPermaLink="true">${esc(url)}</guid>`
      + (date ? `<pubDate>${date}</pubDate>` : "")
      + (c.category ? `<category>${esc(c.category.name)}</category>` : "")
      + `<description>${esc(c.excerpt)}</description></item>`;
  }).join("");
  const xml = `<?xml version="1.0" encoding="UTF-8"?><rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom"><channel>`
    + `<title>GrovNews — GrovBase</title><link>${esc(absoluteUrl("/blog"))}</link>`
    + `<atom:link href="${esc(absoluteUrl("/blog/rss.xml"))}" rel="self" type="application/rss+xml"/>`
    + `<description>GrovNews: e-commerce, Allegro, marketplaces, law, AI, logistics.</description><language>pl</language>`
    + items + `</channel></rss>`;
  return new Response(xml, { headers: { "Content-Type": "application/rss+xml; charset=utf-8", "Cache-Control": "public, max-age=300" } });
}
