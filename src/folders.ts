// Two folders you can see in Documents/Atelier Bridge:
//
// Backups             Always on. A dated copy of everything the app keeps (menu, pages, dashboards, themes,
//                     tokens, working copies, chats), written once a day and an hour after you change something.
//                     The newest 10 are kept, plus the last one of each of the past 14 days.
//                     A backup can be brought back in Settings › Backup › Import.
//
// Shared with Claude  Only while its switch is on. The app copies the newest state there with a readable summary,
//                     so Claude (given access to just this folder in the Claude app) can see what you're working on.
//                     Switching it off empties the folder. Chats with the AI Assistant are never copied there.
import type http from "node:http";
import fs from "node:fs";
import path from "node:path";
import type { AppStore } from "./appStore";
import { readJson, writeJson } from "./store";
import { summarizeAll, summarizeLayout } from "./summary";

const HOUR = 3600_000;
const KEEP_NEWEST = 10;
const KEEP_DAYS = 14;
const NOT_SHARED = new Set(["chats"]); // private by default

export interface Folders {
  handle(req: http.IncomingMessage, res: http.ServerResponse): boolean;
  backupNow(reason: string): string | null;
  stop(): void;
}

export function createFolders(opts: {
  store: AppStore;
  dataDir: string;
  rootDir: string;
  configFile: string;
  log: (level: "info" | "warn" | "error", text: string) => void;
  recentLog: () => string[];
}): Folders {
  const { store, dataDir, rootDir, configFile, log } = opts;
  const backupsDir = path.join(rootDir, "Backups");
  const sharedDir = path.join(rootDir, "Shared with Claude");
  const assetDir = path.join(dataDir, "assets");
  const sharing = () => readJson<Record<string, unknown>>(configFile, {}).shareWithClaude === true;

  // ------------------------------------------------------------ backups
  const stamp = (d: Date) => {
    const p = (n: number) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  };
  const backupFiles = () =>
    fs.existsSync(backupsDir) ? fs.readdirSync(backupsDir).filter((f) => /^atelier-backup-[\d-]+\.json$/.test(f)).sort() : [];
  const lastBackupAt = () => {
    const f = backupFiles().pop();
    return f ? fs.statSync(path.join(backupsDir, f)).mtimeMs : 0;
  };
  function assets() {
    if (!fs.existsSync(assetDir)) return [];
    return fs
      .readdirSync(assetDir)
      .filter((f) => f.endsWith(".meta.json"))
      .map((f) => ({ id: f.replace(/\.meta\.json$/, ""), ...readJson<{ name?: string; type?: string; size?: number }>(path.join(assetDir, f), {}) }));
  }
  function everything(skip = new Set<string>()) {
    const collections: Record<string, { id: string; data: unknown }[]> = {};
    for (const c of store.collections()) if (!skip.has(c)) collections[c] = store.list(c);
    return collections;
  }
  function prune() {
    const files = backupFiles(); // oldest first
    const keep = new Set(files.slice(-KEEP_NEWEST));
    const lastOfDay = new Map<string, string>();
    for (const f of files) lastOfDay.set(f.slice(15, 25), f); // atelier-backup-YYYY-MM-DD
    const days = [...lastOfDay.keys()].sort().slice(-KEEP_DAYS);
    for (const d of days) keep.add(lastOfDay.get(d)!);
    for (const f of files) if (!keep.has(f)) fs.rmSync(path.join(backupsDir, f), { force: true });
  }
  function backupNow(reason: string): string | null {
    try {
      const at = new Date();
      const name = `atelier-backup-${stamp(at)}.json`;
      // Same shape as Settings › Backup › Download, so Import reads it. Pictures are listed, not copied.
      writeJson(path.join(backupsDir, name), { app: "atelier-bridge", at: at.getTime(), reason, collections: everything(), pictures: assets() });
      prune();
      return name;
    } catch (e) {
      log("error", `Backup failed: ${e instanceof Error ? e.message : String(e)}`);
      return null;
    }
  }
  let backupTimer: NodeJS.Timeout | null = null;
  function backupSoon() {
    if (backupTimer) return; // one is already waiting
    const wait = Math.max(10 * 60_000, lastBackupAt() + HOUR - Date.now()); // 10 min after a change, at most once an hour
    backupTimer = setTimeout(() => {
      backupTimer = null;
      backupNow("after changes");
    }, wait);
  }
  // once a day, even when nothing changes: checked at start and every hour
  const daily = () => {
    if (Date.now() - lastBackupAt() > 24 * HOUR) backupNow("daily");
  };
  const dailyTimer = setInterval(daily, HOUR);
  setTimeout(daily, 15_000);

  // ------------------------------------------------------------ shared with Claude
  const safeName = (n: string) => n.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "untitled";
  function emptyShared() {
    // Only ever touches the "Shared with Claude" folder itself.
    if (path.basename(sharedDir) !== "Shared with Claude" || !fs.existsSync(sharedDir)) return;
    for (const f of fs.readdirSync(sharedDir)) fs.rmSync(path.join(sharedDir, f), { recursive: true, force: true });
  }
  function writeShared() {
    if (!sharing()) return;
    try {
      emptyShared();
      const cols = everything(NOT_SHARED);
      for (const [c, docs] of Object.entries(cols)) {
        for (const d of docs) writeJson(path.join(sharedDir, "store", c, safeName(d.id) + ".json"), d.data);
      }
      const layouts = cols.layouts ?? [];
      for (const l of layouts) {
        const L = l.data as { name?: string };
        fs.mkdirSync(path.join(sharedDir, "dashboards"), { recursive: true });
        fs.writeFileSync(path.join(sharedDir, "dashboards", safeName(L?.name ?? l.id) + ".md"), summarizeLayout(L ?? {}, 60000));
      }
      const menuDoc = (cols.app ?? []).find((d) => d.id === "menu")?.data as { groups?: any[] } | undefined;
      fs.writeFileSync(
        path.join(sharedDir, "summary.md"),
        summarizeAll({
          menu: menuDoc?.groups ?? null,
          pages: cols.pages ?? [],
          layouts,
          themes: cols.themes ?? [],
          tokens: cols.tokens ?? [],
          assets: assets(),
          log: opts.recentLog().slice(-40),
          at: new Date(),
        }),
      );
      fs.writeFileSync(
        path.join(sharedDir, "README.md"),
        "This folder is written by Atelier Bridge while Settings › Share with Claude is on.\n" +
          "Start with summary.md. dashboards/ describes each dashboard, store/ holds the raw files.\n" +
          "Turning the switch off empties this folder. Your chats with the AI Assistant are never copied here.\n",
      );
    } catch (e) {
      log("error", `Couldn't update the Shared with Claude folder: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  let shareTimer: NodeJS.Timeout | null = null;
  const shareSoon = () => {
    if (!sharing()) return;
    if (shareTimer) clearTimeout(shareTimer);
    shareTimer = setTimeout(writeShared, 3000);
  };
  function setShare(on: boolean) {
    writeJson(configFile, { ...readJson<Record<string, unknown>>(configFile, {}), shareWithClaude: on });
    if (on) {
      writeShared();
      log("info", `Sharing with Claude is on: ${sharedDir}`);
    } else {
      if (shareTimer) clearTimeout(shareTimer);
      emptyShared();
      log("info", "Sharing with Claude is off; the shared folder was emptied.");
    }
  }
  if (sharing()) setTimeout(writeShared, 2000);
  else emptyShared(); // in case the app was closed while it was on and the setting was changed by hand

  store.onChange((c) => {
    backupSoon();
    if (!NOT_SHARED.has(c)) shareSoon();
  });

  // ------------------------------------------------------------ routes
  const json = (res: http.ServerResponse, code: number, v: unknown) =>
    res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }).end(JSON.stringify(v));
  function info() {
    const files = backupFiles();
    return { rootDir, backupsDir, sharedDir, share: sharing(), backups: files.length, lastBackup: files.length ? lastBackupAt() : null };
  }
  function handle(req: http.IncomingMessage, res: http.ServerResponse): boolean {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (!url.pathname.startsWith("/api/folders")) return false;
    const m = req.method ?? "GET";
    if (url.pathname === "/api/folders" && m === "GET") return json(res, 200, info()), true;
    if (url.pathname === "/api/folders/backup" && m === "POST") {
      const name = backupNow("by hand");
      return json(res, name ? 200 : 500, { ...info(), name }), true;
    }
    if (url.pathname === "/api/folders/share" && m === "PUT") {
      let body = "";
      req.on("data", (b) => (body += b));
      req.on("end", () => {
        try {
          setShare(!!JSON.parse(body || "{}").on);
          json(res, 200, info());
        } catch (e) {
          json(res, 400, { error: e instanceof Error ? e.message : String(e) });
        }
      });
      return true;
    }
    json(res, 404, { error: "Not found" });
    return true;
  }

  return {
    handle,
    backupNow,
    stop() {
      clearInterval(dailyTimer);
      if (backupTimer) clearTimeout(backupTimer);
      if (shareTimer) clearTimeout(shareTimer);
    },
  };
}
