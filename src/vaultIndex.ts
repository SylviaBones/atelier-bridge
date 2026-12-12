// Vault search for the Files tab: find the notes whose properties match a file's defining properties
// (the values filled in on its template, e.g. type: TRC). Read only: it reads note properties and never writes.
// Folders starting with a dot (.obsidian, .trash, .git) and node_modules are skipped.
//
//   GET /api/vault/find?where=[{"k":"type","v":"TRC"}]&limit=300
//   -> { ok, total, notes: [{ path, name, mtime, props }] }   newest edited first
import type http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";

type Props = Record<string, string | string[]>;
interface Cached { mtime: number; props: Props }

const MAX_FILES = 20000;
const RESCAN_MS = 5000;

/** A small part of YAML, as Obsidian writes properties: key: value, key: [a, b], and key: followed by "  - item" lines. */
export function readProps(text: string): Props {
  const m = /^﻿?---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  const out: Props = {};
  if (!m) return out;
  const unq = (s: string) => { s = s.trim(); return /^(["']).*\1$/.test(s) ? s.slice(1, -1) : s; };
  let key: string | null = null;
  for (const line of m[1].split(/\r?\n/)) {
    if (!line.trim() || /^\s*#/.test(line)) continue;
    const li = /^\s+-\s*(.*)$/.exec(line) || /^-\s+(.*)$/.exec(line);
    if (li && key) {
      const cur = out[key];
      const list = Array.isArray(cur) ? cur : cur ? [cur] : [];
      if (li[1].trim()) list.push(unq(li[1]));
      out[key] = list;
      continue;
    }
    const kv = /^([^:\s][^:]*?):\s*(.*)$/.exec(line);
    if (!kv) continue;
    key = kv[1].trim();
    const v = kv[2].trim();
    if (v.startsWith("[") && !v.startsWith("[[") && v.endsWith("]")) out[key] = v.slice(1, -1).split(",").map(unq).filter(Boolean);
    else out[key] = unq(v);
  }
  return out;
}

const norm = (s: string) => {
  let t = String(s ?? "").trim().replace(/^["']|["']$/g, "");
  const w = /^!?\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]$/.exec(t);
  if (w) t = w[1].split("/").pop()!.replace(/\.md$/i, "");
  return t.replace(/^#/, "").trim().toLowerCase();
};
const valuesOf = (v: string | string[] | undefined): string[] =>
  v == null ? [] : Array.isArray(v) ? v.map(norm) : [norm(v), ...String(v).split(",").map(norm)];

export function createVaultIndex(opts: { vaultPath: () => string; log: (level: "info" | "warn" | "error", text: string) => void }) {
  const cache = new Map<string, Cached>(); // vault-relative path -> properties
  let files: { rel: string; mtime: number }[] = [];
  let scannedAt = 0, scannedVault = "";

  async function walk(root: string): Promise<{ rel: string; mtime: number }[]> {
    const out: { rel: string; mtime: number }[] = [];
    const stack = [""];
    while (stack.length && out.length < MAX_FILES) {
      const dir = stack.pop()!;
      let ents: import("node:fs").Dirent[] = [];
      try { ents = await fs.readdir(path.join(root, dir), { withFileTypes: true }); } catch { continue; }
      for (const e of ents) {
        if (e.name.startsWith(".") || e.name === "node_modules") continue;
        const rel = dir ? `${dir}/${e.name}` : e.name;
        if (e.isDirectory()) stack.push(rel);
        else if (e.isFile() && e.name.toLowerCase().endsWith(".md")) {
          try { out.push({ rel, mtime: (await fs.stat(path.join(root, rel))).mtimeMs }); } catch { /* gone */ }
        }
      }
    }
    return out;
  }

  async function refresh() {
    const root = opts.vaultPath();
    if (!root) return;
    if (root !== scannedVault) { cache.clear(); scannedVault = root; scannedAt = 0; }
    if (Date.now() - scannedAt < RESCAN_MS) return;
    files = await walk(root);
    const seen = new Set<string>();
    for (const f of files) {
      seen.add(f.rel);
      const c = cache.get(f.rel);
      if (c && c.mtime === f.mtime) continue;
      try {
        // properties sit at the top: the first 16 KB is plenty
        const fh = await fs.open(path.join(root, f.rel), "r");
        const buf = Buffer.alloc(16384);
        const { bytesRead } = await fh.read(buf, 0, buf.length, 0);
        await fh.close();
        cache.set(f.rel, { mtime: f.mtime, props: readProps(buf.subarray(0, bytesRead).toString("utf8")) });
      } catch { /* unreadable: skip */ }
    }
    for (const k of [...cache.keys()]) if (!seen.has(k)) cache.delete(k);
    scannedAt = Date.now();
  }

  async function find(where: { k: string; v: string }[], limit: number) {
    await refresh();
    const want = where.filter((w) => w && w.k && String(w.v ?? "").trim()).map((w) => ({ k: w.k.toLowerCase(), v: norm(w.v) }));
    if (!want.length) return { total: 0, notes: [] };
    const hits: { path: string; name: string; mtime: number; props: Props }[] = [];
    for (const [rel, c] of cache) {
      const keys = Object.keys(c.props);
      const ok = want.every((w) => {
        const k = keys.find((x) => x.toLowerCase() === w.k);
        return k != null && valuesOf(c.props[k]).includes(w.v);
      });
      if (ok) hits.push({ path: rel, name: path.posix.basename(rel).replace(/\.md$/i, ""), mtime: c.mtime, props: c.props });
    }
    hits.sort((a, b) => b.mtime - a.mtime);
    return { total: hits.length, notes: hits.slice(0, limit) };
  }

  const json = (res: http.ServerResponse, code: number, body: unknown) =>
    res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }).end(JSON.stringify(body));

  function handle(req: http.IncomingMessage, res: http.ServerResponse): boolean {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== "/api/vault/find") return false;
    if (req.method !== "GET") return json(res, 405, { ok: false, error: "GET only" }), true;
    let where: { k: string; v: string }[] = [];
    try { where = JSON.parse(url.searchParams.get("where") || "[]"); } catch { return json(res, 400, { ok: false, error: "where must be JSON" }), true; }
    const limit = Math.max(1, Math.min(1000, Number(url.searchParams.get("limit")) || 300));
    find(Array.isArray(where) ? where : [], limit)
      .then((r) => json(res, 200, { ok: true, ...r }))
      .catch((e) => { opts.log("warn", `Vault search failed: ${e?.message ?? e}`); json(res, 500, { ok: false, error: String(e?.message ?? e) }); });
    return true;
  }

  return { handle, find };
}
