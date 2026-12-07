import fs from "node:fs/promises";
import path from "node:path";
import type { Config } from "./config";
import type { Entry } from "./protocol";
import { buildNote, safeName } from "./notes";

const IMAGE_EXT = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".heic"]);
const VIDEO_EXT = new Set([".mp4", ".mov", ".webm", ".mkv", ".m4v"]);

export interface WriteResult {
  /** vault-relative, forward slashes */
  notePath: string;
  attachmentPaths: string[];
  /** the markdown that is (or would be) written */
  content: string;
}

/** Resolve a vault-relative folder and refuse anything that escapes the vault. */
function inside(root: string, rel: string): string {
  const abs = path.resolve(root, rel);
  const base = path.resolve(root);
  if (abs !== base && !abs.startsWith(base + path.sep)) throw new Error(`Path escapes the vault: ${rel}`);
  return abs;
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

async function uniqueName(dir: string, base: string, ext: string): Promise<string> {
  let name = base + ext;
  for (let n = 2; await exists(path.join(dir, name)); n++) name = `${base} ${n}${ext}`;
  return name;
}

const rel = (...parts: string[]) => parts.join("/").replace(/\\/g, "/");

/**
 * Write one entry into the vault: attachments first, the note last, so a note never
 * appears without its media. With dryRun nothing is created; the paths are still computed.
 */
export async function writeEntry(cfg: Config, entry: Entry, dryRun: boolean): Promise<WriteResult> {
  const syncDir = inside(cfg.vaultPath, cfg.syncFolder);
  const imageDir = inside(cfg.vaultPath, cfg.imageFolder);
  const videoDir = inside(cfg.vaultPath, cfg.videoFolder);

  const noteName = await uniqueName(syncDir, safeName(entry.title), ".md");
  const noteBase = noteName.slice(0, -3);

  const planned: { abs: string; relPath: string; name: string; data: Buffer }[] = [];
  for (let i = 0; i < entry.attachments.length; i++) {
    const a = entry.attachments[i];
    const ext = path.extname(a.name).toLowerCase();
    const allowed = a.kind === "image" ? IMAGE_EXT : VIDEO_EXT;
    if (!allowed.has(ext)) throw new Error(`Unsupported ${a.kind} type "${ext}" (${a.name})`);
    const data = Buffer.from(a.dataBase64, "base64");
    if (data.length === 0) throw new Error(`Attachment is empty: ${a.name}`);
    const dir = a.kind === "image" ? imageDir : videoDir;
    const folder = a.kind === "image" ? cfg.imageFolder : cfg.videoFolder;
    const name = await uniqueName(dir, `${noteBase} ${i + 1}`, ext);
    planned.push({ abs: path.join(dir, name), relPath: rel(folder, name), name, data });
  }

  const content = buildNote(entry, planned.map((p) => p.name));
  const result: WriteResult = {
    notePath: rel(cfg.syncFolder, noteName),
    attachmentPaths: planned.map((p) => p.relPath),
    content,
  };
  if (dryRun) return result;

  await fs.mkdir(syncDir, { recursive: true });
  const written: string[] = [];
  try {
    for (const p of planned) {
      await fs.mkdir(path.dirname(p.abs), { recursive: true });
      await fs.writeFile(p.abs, p.data, { flag: "wx" });
      written.push(p.abs);
    }
    await fs.writeFile(path.join(syncDir, noteName), content, { flag: "wx", encoding: "utf8" });
  } catch (e) {
    for (const f of written) await fs.unlink(f).catch(() => {}); // don't leave orphan media
    throw e;
  }
  return result;
}
