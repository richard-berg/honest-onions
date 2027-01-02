import { existsSync, globSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";

test("each linked product guide exists", () => {
  const agents = readFileSync("AGENTS.md", "utf8");
  const links = [...agents.matchAll(/\((\.agents\/skills\/[\w-]+\/SKILL\.md)\)/g)].map((match) => match[1] ?? "");
  expect(links.length).toBeGreaterThan(0);
  for (const file of links) expect(existsSync(file), file).toBe(true);
});

function section(markdown: string, heading: string): string {
  const start = markdown.indexOf(`\n## ${heading}\n`);
  if (start < 0) return "";
  const end = markdown.indexOf("\n## ", start + 1);
  return markdown.slice(start, end < 0 ? undefined : end);
}

test("every pnpm script is in README.md's command list", () => {
  const readme = section(readFileSync("README.md", "utf8"), "Developing");
  const missing = globSync(["package.json", "{apps,packages,tooling}/*/package.json"]).flatMap((file) => {
    const { name, scripts = {} } = JSON.parse(readFileSync(file, "utf8")) as {
      name: string;
      scripts?: Record<string, string>;
    };
    const command = (script: string) => `\`pnpm ${file === "package.json" ? "" : `--filter ${name} `}${script}`;
    return Object.keys(scripts)
      .map(command)
      .filter((c) => !readme.includes(`${c}\``) && !readme.includes(`${c} `));
  });
  expect(missing).toEqual([]);
});

function table(file: string, firstColumn: string) {
  const lines = readFileSync(file, "utf8").split(/\r?\n/);
  const header = lines.findIndex((line) => line.split("|")[1]?.trim() === firstColumn);
  expect(header, file).toBeGreaterThanOrEqual(0);
  const rows: string[][] = [];
  for (const line of lines.slice(header + 2)) {
    if (!line.trimStart().startsWith("|")) break;
    rows.push(
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim().replaceAll("`", "")),
    );
  }
  return rows;
}

test("R3's top 100 intermediate names have a verdict and only states carry dimensions", () => {
  const rows = table("docs/research/product-states.md", "Rank");
  const ranked = readFileSync("research/products/candidates.csv", "utf8")
    .split(/\r?\n/)
    .slice(1, 101)
    .map((line) => line.split(",", 3));
  expect(rows).toHaveLength(100);
  expect(rows.map(([rank, base, state]) => [rank, base, state === "—" ? "" : state])).toEqual(ranked);

  // Yellow and white are distinct bases in the ranked corpus. Their preparation is the same state.
  const chopped = rows.filter(
    ([, base, state]) => (base === "onion-yellow" || base === "onion-white") && state === "chopped",
  );
  expect(chopped.map((row) => row[4])).toEqual(["cut=chopped", "cut=chopped"]);

  const vocabulary = new Map(
    table("docs/domain-model.md", "Dimension").map(([key, values = ""]) => [key, values.split(/\s*[,;:]\s*| \(/)]),
  );
  const counts = new Map<string, number>();
  for (const [rank = "", base = "", , verdict = "", dimensions = ""] of rows) {
    const label = `#${rank} ${base}`;
    counts.set(verdict, (counts.get(verdict) ?? 0) + 1);
    if (verdict !== "state") {
      expect(dimensions, label).toBe("");
      continue;
    }
    const seen = new Set<string>();
    for (const pair of dimensions.split(/,\s*/)) {
      const [key = "", value, ...extra] = pair.split("=");
      expect(extra, label).toEqual([]);
      expect(seen, label).not.toContain(key);
      seen.add(key);
      expect(vocabulary.get(key), `${label} ${pair}`).toContain(value);
    }
  }
  expect(Object.fromEntries(counts)).toEqual({ state: 48, Product: 16, local: 33, "as bought": 3 });
});
