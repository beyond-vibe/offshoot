/** Checks that every relative Markdown link/image target exists. Used in T19/T24. */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "..");
const files: string[] = ["README.md", "EVIDENCE.md"];
const docs = join(ROOT, "docs");
if (existsSync(docs)) {
  for (const f of readdirSync(docs)) if (f.endsWith(".md")) files.push(join("docs", f));
}

let checked = 0;
const missing: string[] = [];
const linkRe = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;
const skipped = /^(https?:|mailto:|tel:|#)/;

for (const rel of files) {
  const file = join(ROOT, rel);
  if (!existsSync(file)) continue;
  const text = readFileSync(file, "utf8").replace(/```[\s\S]*?```/g, "");
  for (const m of text.matchAll(linkRe)) {
    const raw = m[1]!;
    if (skipped.test(raw) || raw.startsWith("/")) continue;
    const target = raw.split("#")[0]!;
    if (!target) continue;
    checked++;
    const abs = resolve(dirname(file), target);
    if (!abs.startsWith(ROOT) || !existsSync(abs) || !statSync(abs).isFile()) missing.push(`${rel} -> ${raw}`);
  }
}

console.log(`checked ${checked} relative links in ${files.join(", ")}`);
if (missing.length > 0) {
  console.error("missing link targets:\n" + missing.map((x) => `  ${x}`).join("\n"));
  process.exit(1);
}
console.log("all relative link targets exist");
