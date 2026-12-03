import { permanentRedirect } from "next/navigation";

/** GrovNews is the free public blog now (next.config answers 308 before this
 *  route is reached; this is the same answer if it ever is). */
export default function GrovNewsPage() {
  permanentRedirect("/blog");
}
