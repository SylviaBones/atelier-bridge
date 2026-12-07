// The app's own storage: everything the main menu and the Dashboard Creator save (layouts, tokens, themes,
// working copies of files, pictures, pages, the menu itself) lives in plain JSON files on this computer,
// under <data folder>/store/<collection>/<id>.json, and uploaded pictures and fonts under <data folder>/assets.
// Nothing here needs the internet. The creator reaches it through ui/creator/bridge-host.js.
import type http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { readJson, writeJson } from "./store";

const MAX_BODY = 64 * 1024 * 1024; // pictures and fonts can be a few MB; this keeps a runaway upload in check
const AID = /^[A-Za-z0-9_-]{1,80}$/; // asset ids (the online creator's ids are kept on import, so themes that name them still work)
const NAME = /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,80}$/; // collection names
const enc = (id: string) => encodeURIComponent(id).replace(/\./g, "%2E"); // doc ids become safe file names
const dec = (f: string) => decodeURIComponent(f.replace(/\.json$/, ""));

export interface AppStore {
  /** Handles /api/store/*, /api/assets/*, /assets/*, /api/export and /api/import. Returns false for other URLs. */
  handle(req: http.IncomingMessage, res: http.ServerResponse): boolean;
  list(collection: string): { id: string; data: unknown }[];
  get(collection: string, id: string): unknown;
  put(collection: string, id: string, data: unknown): void;
  /** Every collection that has documents. */
  collections(): string[];
  /** Called after any change, with the collection that changed (used by backups and the shared folder). */
  onChange(fn: (collection: string) => void): void;
}

export function createAppStore(dataDir: string): AppStore {
  const storeDir = path.join(dataDir, "store");
  const assetDir = path.join(dataDir, "assets");
  const listeners = new Set<http.ServerResponse>();
  const watchers: ((c: string) => void)[] = [];

  const colDir = (c: string) => {
    if (!NAME.test(c)) throw new Error("Bad collection name");
    return path.join(storeDir, c);
  };
  const list = (c: string) => {
    const dir = colDir(c);
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => ({ id: dec(f), data: readJson<unknown>(path.join(dir, f), null) }))
      .filter((d) => d.data !== null);
  };
  const get = (c: string, id: string) => readJson<unknown>(path.join(colDir(c), enc(id) + ".json"), null);
  const changed = (c: string) => {
    for (const r of listeners) r.write(`event: change\ndata: ${JSON.stringify({ collection: c })}\n\n`);
    for (const w of watchers) {
      try {
        w(c);
      } catch {
        /* a watcher's trouble never blocks a save */
      }
    }
  };
  const put = (c: string, id: string, data: unknown) => {
    writeJson(path.join(colDir(c), enc(id) + ".json"), data);
    changed(c);
  };
  const del = (c: string, id: string) => {
    fs.rmSync(path.join(colDir(c), enc(id) + ".json"), { force: true });
    changed(c);
  };

  function body(req: http.IncomingMessage): Promise<Buffer> {
    return new Promise((ok, fail) => {
      const parts: Buffer[] = [];
      let n = 0;
      req.on("data", (b: Buffer) => {
        n += b.length;
        if (n > MAX_BODY) {
          fail(new Error("Too large"));
          req.destroy();
        } else parts.push(b);
      });
      req.on("end", () => ok(Buffer.concat(parts)));
      req.on("error", fail);
    });
  }
  const json = (res: http.ServerResponse, code: number, v: unknown) =>
    res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }).end(JSON.stringify(v));
  const fail = (res: http.ServerResponse, e: unknown) => json(res, 400, { error: e instanceof Error ? e.message : String(e) });

  function saveAsset(buf: Buffer, type: string, name: string, keepId?: unknown) {
    const id = typeof keepId === "string" && AID.test(keepId) ? keepId : crypto.randomBytes(9).toString("hex");
    fs.mkdirSync(assetDir, { recursive: true });
    fs.writeFileSync(path.join(assetDir, id), buf);
    writeJson(path.join(assetDir, id + ".meta.json"), { type: type || "application/octet-stream", name, size: buf.length, at: Date.now() });
    return { id, url: `/assets/${id}` };
  }

  function handle(req: http.IncomingMessage, res: http.ServerResponse): boolean {
    const url = new URL(req.url ?? "/", "http://localhost");
    const p = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);
    const m = req.method ?? "GET";

    // Live updates: the creator listens here so a change saved in one window shows in the others.
    if (url.pathname === "/api/store/events") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      res.write(": hello\n\n");
      listeners.add(res);
      const ping = setInterval(() => res.write(": ping\n\n"), 25000);
      req.on("close", () => {
        clearInterval(ping);
        listeners.delete(res);
      });
      return true;
    }
    if (p[0] === "api" && p[1] === "store" && p[2]) {
      (async () => {
        try {
          if (m === "GET" && p.length === 3) return json(res, 200, list(p[2]));
          if (m === "GET" && p.length === 4) return json(res, 200, { id: p[3], data: get(p[2], p[3]) });
          if (m === "PUT" && p.length === 4) {
            put(p[2], p[3], JSON.parse((await body(req)).toString("utf8")));
            return json(res, 200, { ok: true });
          }
          if (m === "DELETE" && p.length === 4) {
            del(p[2], p[3]);
            return json(res, 200, { ok: true });
          }
          json(res, 405, { error: "Not allowed" });
        } catch (e) {
          fail(res, e);
        }
      })();
      return true;
    }
    if (p[0] === "api" && p[1] === "assets") {
      (async () => {
        try {
          if (m === "POST" && p.length === 2) {
            const name = decodeURIComponent(String(req.headers["x-name"] ?? ""));
            return json(res, 200, saveAsset(await body(req), String(req.headers["content-type"] ?? ""), name));
          }
          if (m === "DELETE" && p.length === 3 && AID.test(p[2])) {
            fs.rmSync(path.join(assetDir, p[2]), { force: true });
            fs.rmSync(path.join(assetDir, p[2] + ".meta.json"), { force: true });
            return json(res, 200, { ok: true });
          }
          json(res, 405, { error: "Not allowed" });
        } catch (e) {
          fail(res, e);
        }
      })();
      return true;
    }
    // /_blob/<id> is the address the creator builds for a picture that only has an asset id
    if ((p[0] === "assets" || p[0] === "_blob") && p.length === 2) {
      const f = path.join(assetDir, p[1]);
      if (!AID.test(p[1]) || !fs.existsSync(f)) {
        res.writeHead(404).end("Not found");
        return true;
      }
      const meta = readJson<{ type?: string }>(f + ".meta.json", {});
      res.writeHead(200, { "content-type": meta.type || "application/octet-stream", "cache-control": "max-age=31536000" });
      fs.createReadStream(f).pipe(res);
      return true;
    }
    // A backup of everything: every collection and every picture, in one JSON file.
    if (url.pathname === "/api/export" && m === "GET") {
      const out: { app: string; at: number; collections: Record<string, { id: string; data: unknown }[]> } = {
        app: "atelier-bridge",
        at: Date.now(),
        collections: {},
      };
      for (const c of collections()) out.collections[c] = list(c);
      json(res, 200, out);
      return true;
    }
    // Import a backup: from this app, or one downloaded from the online creator ("Download a backup").
    // Pictures that travel inside it as data: URLs are stored as local assets.
    if (url.pathname === "/api/import" && m === "POST") {
      (async () => {
        try {
          const b = JSON.parse((await body(req)).toString("utf8"));
          const cols: Record<string, { id: string; data: Record<string, unknown> }[]> = b?.collections ?? {};
          let n = 0;
          for (const [c, docs] of Object.entries(cols)) {
            if (!NAME.test(c) || !Array.isArray(docs)) continue;
            for (const d of docs) {
              if (!d || typeof d.id !== "string" || !d.data) continue;
              const data = { ...d.data };
              if (typeof data.dataUrl === "string") {
                const mm = /^data:([^;,]*)(;base64)?,(.*)$/s.exec(data.dataUrl);
                if (mm) {
                  const buf = mm[2] ? Buffer.from(mm[3], "base64") : Buffer.from(decodeURIComponent(mm[3]));
                  const a = saveAsset(buf, mm[1], String(data.name ?? ""), data.assetId);
                  data.assetId = a.id;
                  data.url = a.url;
                }
                delete data.dataUrl;
              }
              writeJson(path.join(colDir(c), enc(d.id) + ".json"), data);
              n++;
            }
            changed(c);
          }
          json(res, 200, { ok: true, count: n });
        } catch (e) {
          fail(res, e);
        }
      })();
      return true;
    }
    return false;
  }

  const collections = () => (fs.existsSync(storeDir) ? fs.readdirSync(storeDir).filter((c) => NAME.test(c)) : []);
  return { handle, list, get, put, collections, onChange: (fn) => void watchers.push(fn) };
}
