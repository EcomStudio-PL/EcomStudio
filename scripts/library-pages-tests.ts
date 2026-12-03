/**
 * BIBLIOTEKA — numbered pages (pre-launch, 03.12.2026). Pure + source checks:
 * the page size (10/25/50/100, default 25, remembered), the server cap (only
 * for the Library), keyset continuation from the last result on screen, reset
 * on a filter/size change, Previous · page · Next, and the three languages.
 */
import { readFileSync } from "node:fs";
import { LIBRARY_PAGE_DEFAULT, LIBRARY_PAGE_MAX, LIBRARY_PAGE_SIZES, GALLERY_PAGE_MAX, parseLibraryPageSize } from "../lib/gallery-page";

let failed = 0, passed = 0;
const check = (name: string, ok: boolean) => { if (ok) { passed++; console.log(`  ✓ ${name}`); } else { failed++; console.log(`  ✗ ${name}`); } };
const read = (p: string) => readFileSync(p, "utf8");

console.log("A. page sizes");
check("offered sizes are exactly 10/25/50/100", JSON.stringify(LIBRARY_PAGE_SIZES) === "[10,25,50,100]");
check("default 25", LIBRARY_PAGE_DEFAULT === 25);
check("library ceiling 100, tool galleries keep 48", LIBRARY_PAGE_MAX === 100 && GALLERY_PAGE_MAX === 48);
check("parse accepts offered sizes (string or number)", parseLibraryPageSize("50") === 50 && parseLibraryPageSize(100) === 100 && parseLibraryPageSize("10") === 10);
check("parse refuses anything else → 25", [null, undefined, "", "abc", 0, 24, 101, 1000, "-10", "25.5"].every((v) => parseLibraryPageSize(v) === 25));

console.log("B. server");
const gal = read("lib/server/gallery.ts");
check("the 100 cap applies only with library and no tool/operation",
  /const library = filter\.library === true && !filter\.tool && !filter\.operation;/.test(gal)
  && /library \? LIBRARY_PAGE_MAX : GALLERY_PAGE_MAX/.test(gal));
check("the shelf type is filtered in the query (a page holds `limit` results of that type)",
  /generation_assets!inner\(/.test(gal) && /query\.eq\("generation_assets\.asset_type"/.test(gal));
check("cursor format is created_at|id", /`\$\{last\.created_at\}\|\$\{last\.id\}`/.test(gal));
const route = read("app/api/generations/route.ts");
check("API passes library=1 through", /library: url\.searchParams\.get\("library"\) === "1"/.test(route));
const page = read("app/(app)/library/page.tsx");
check("server page one = the default size, library: true", /FIRST_PAGE = LIBRARY_PAGE_DEFAULT/.test(page) && /library: true/.test(page));

console.log("C. browser");
const ui = read("components/library/library-browser.tsx");
check("no infinite scroll left (no observer, no load-more)", !/IntersectionObserver/.test(ui) && !/loadMore/.test(ui));
check("the select offers LIBRARY_PAGE_SIZES and calls chooseSize", /LIBRARY_PAGE_SIZES\.map/.test(ui) && /onChange=\{\(e\) => chooseSize\(e\.target\.value\)\}/.test(ui));
check("the size is remembered (localStorage, guarded)", /localStorage\.setItem\(SIZE_STORE/.test(ui) && /localStorage\.getItem\(SIZE_STORE\)/.test(ui));
check("a change of list (type/fav/order/size) resets to page 1 and clears the selection",
  /const listKey = libraryKey\(\{ type: shelf, fav: favOnly, order, size: pageSize \}\)/.test(ui) && /setPage\(0\);\s*setPicked\(new Set\(\)\);\s*\}, \[listKey\]\)/.test(ui));
check("requests carry limit=pageSize and library=1", /limit: String\(pageSize\)/.test(ui) && /library: "1"/.test(ui));
check("Next continues after the last result ON SCREEN, server format", /cursorAfter = \(item: GalleryItem\) => `\$\{item\.createdAt\}\|\$\{item\.generationId\}`/.test(ui) || /function cursorAfter\(item: GalleryItem\)[^}]*`\$\{item\.createdAt\}\|\$\{item\.generationId\}`/.test(ui));
check("a page REPLACES the grid", /setItems\(json\.items\)/.test(ui));
check("a finished result joins only page 1 / newest / all, capped to the size", /pageRef\.current !== 0 \|\| favOnlyRef\.current \|\| orderRef\.current !== "desc"/.test(ui) && /capGenerations\(mergeHead\(/.test(ui));
check("a delete refills the page", /setReload\(\(r\) => r \+ 1\)/.test(ui));
check("pagination: Previous, page number, Next", /data-library-pagination/.test(ui) && /goTo\(page - 1\)/.test(ui) && /goTo\(page \+ 1\)/.test(ui) && /aria-current="page"/.test(ui));
check("Next is disabled without a next page / while loading", /disabled=\{!cursor \|\| loading\}/.test(ui));

console.log("D. languages");
for (const loc of ["pl", "en", "de"]) {
  const d = JSON.parse(read(`lib/i18n/dictionaries/${loc}.json`)).library as Record<string, string>;
  const keys = ["perPage", "perPageOption", "prevPage", "nextPage", "pagination", "pageRange"];
  check(`${loc}: every key, placeholders kept`, keys.every((k) => typeof d[k] === "string" && d[k].length > 0) && d.perPageOption.includes("{n}") && d.pageRange.includes("{from}") && d.pageRange.includes("{to}"));
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
