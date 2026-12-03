import { notFound, permanentRedirect } from "next/navigation";
import { SLUG_RE } from "@/lib/grovnews";

/** An old GrovNews article link → the same article on the free public blog
 *  (next.config answers 308 before this route is reached). */
export default async function GrovNewsArticlePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  if (!SLUG_RE.test(slug)) notFound();
  permanentRedirect(`/blog/${slug}`);
}
