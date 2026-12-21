// The JSON-LD a web page embeds, read without a DOM: the input `findRecipes` and `fromSchemaOrg` take.

/** A `<script type="application/ld+json">` block and its content. */
const BLOCK = /<script\b[^>]*\btype\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script\s*>/gi;

/** Every JSON-LD block of a page that parses, in document order. */
export function jsonLdBlocks(html: string): unknown[] {
  const blocks: unknown[] = [];
  for (const [, text] of html.matchAll(BLOCK)) {
    if (text === undefined) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      continue;
    }
    blocks.push(parsed);
  }
  return blocks;
}
