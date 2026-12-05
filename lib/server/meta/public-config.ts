import "server-only";
import { unstable_cache } from "next/cache";
import type { MetaPixelConfig } from "@/components/marketing/meta-pixel";
import { metaEnvAllowed, serverClient } from "@/lib/server/meta/capi";

/**
 * What the root layout hands the Pixel: null unless this is production AND
 * the admin switched the integration on with a Pixel id (and not in test
 * mode). Cached for a minute — an admin's change reaches visitors within 60 s
 * without a redeploy. A failed read is "off", never an error page.
 */
const read = unstable_cache(async (): Promise<MetaPixelConfig | null> => {
  const { data, error } = await serverClient().rpc("meta_public_config");
  if (error || !data || typeof data !== "object") return null;
  const v = data as Record<string, unknown>;
  if (typeof v.pixel_id !== "string" || !/^[0-9]{5,20}$/.test(v.pixel_id)) return null;
  return { pixel_id: v.pixel_id, page_view: v.page_view !== false, view_content: v.view_content !== false };
}, ["meta-public-config"], { revalidate: 60, tags: ["meta-config"] });

export async function metaPixelConfig(): Promise<MetaPixelConfig | null> {
  if (!metaEnvAllowed()) return null;
  try {
    return await read();
  } catch {
    return null;
  }
}
