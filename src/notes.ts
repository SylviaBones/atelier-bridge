import type { Entry } from "./protocol";

const RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/i;

/** Make a string safe as a Windows filename AND an Obsidian link target (no # ^ [ ] | etc.). */
export function safeName(raw: string, fallback = "Untitled"): string {
  let s = raw.replace(/[\\/:*?"<>|#^[\]]/g, "").replace(/\s+/g, " ").trim();
  // no leading dots (Obsidian ignores dot-files) and no trailing dots/spaces (Windows strips them)
  s = s.slice(0, 100).replace(/^[. ]+|[. ]+$/g, "").trim();
  if (!s) s = fallback;
  if (RESERVED.test(s)) s = "_" + s;
  return s;
}

/** Frontmatter-friendly tag: no #, no spaces, only letters/digits/_/-/ */
export function tagSlug(raw: string): string {
  return raw
    .trim()
    .replace(/^#+/, "")
    .replace(/\s+/g, "-")
    .replace(/[^\p{L}\p{N}_\-/]/gu, "");
}

/** idTag first (so the TRC query finds the note), then the user's own tags, de-duplicated. */
export function buildTags(entry: Pick<Entry, "idTag" | "tags">): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of [entry.idTag ?? "", ...entry.tags]) {
    const t = tagSlug(raw);
    if (!t || seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase());
    out.push(t);
  }
  return out;
}

const plain = (s: string) => /^[A-Za-z0-9_-]+$/.test(s);
const val = (s: string) => (plain(s) ? s : JSON.stringify(s));
const isoLocal = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/;

/**
 * Build the markdown for one entry.
 * `embeds` are the final attachment filenames already placed in the vault.
 *
 * Frontmatter notes:
 *  - `tags` carries the project idTag, which the TRC query scans for.
 *  - `pmLink` is the PM project key (a plain path string), which the Atelier Dashboard
 *    uses to list the note under its project.
 *  - `stage: TGT` is the "To Go Through" marker.
 */
export function buildNote(entry: Entry, embeds: string[]): string {
  const fm: string[] = ["---"];
  fm.push(`type: ${val(entry.type.trim().toLowerCase() || "thot")}`);
  fm.push(`stage: ${val(entry.stage.trim() || "TGT")}`);
  const tags = buildTags(entry);
  fm.push(`tags: [${tags.map(val).join(", ")}]`);
  if (entry.projectKey) fm.push(`pmLink: ${JSON.stringify(entry.projectKey)}`);
  fm.push(`created: ${isoLocal.test(entry.createdAt) ? entry.createdAt : JSON.stringify(entry.createdAt)}`);
  if (entry.source) fm.push(`source: ${JSON.stringify(entry.source)}`);
  if (entry.link) fm.push(`link: ${JSON.stringify(entry.link)}`);
  fm.push("---");

  const body: string[] = [];
  if (entry.description.trim()) body.push(entry.description.trim());
  if (entry.link) body.push(entry.link);
  if (embeds.length) body.push(embeds.map((n) => `![[${n}]]`).join("\n"));

  return fm.join("\n") + "\n" + body.join("\n\n") + "\n";
}
