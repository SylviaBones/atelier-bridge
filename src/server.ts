import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import { loadConfig } from "./config";
import { readJson, writeJson } from "./store";
import { writeEntry } from "./vault";
import { createAppStore } from "./appStore";
import { createFolders } from "./folders";
import { createVaultIndex } from "./vaultIndex";
import { createAssistant } from "./ai/assistant";
import type { AckStatus, BridgeStatus, ClientMsg, Entry, LogLine, Project, Role, ServerMsg } from "./protocol";

/**
 * Start the bridge. Used by the command line (src/cli.ts) and by the Electron app.
 * `uiFile` is the path of ui/index.html (the main menu); the other pages sit beside it in ui/.
 * `docsDir` is your Documents folder: Backups and "Shared with Claude" go in Documents/Atelier Bridge.
 */
export function startBridge(configFile: string, uiFile: string, opts: { docsDir?: string } = {}) {
const uiDir = path.dirname(uiFile);
// ---------------------------------------------------------------- setup
const cfg = loadConfig(configFile);
const dataDir = path.join(path.dirname(configFile), "data");
// Ledger: entry id -> note path, so an entry re-sent after a lost ack isn't written twice.
// One ledger per vault, so switching vaults can't confuse them.
const ledgerFileFor = (vault: string) =>
  path.join(dataDir, `ledger-${crypto.createHash("sha1").update(path.resolve(vault).toLowerCase()).digest("hex").slice(0, 8)}.json`);
const legacyLedger = path.join(dataDir, "ledger.json"); // from before there was one per vault
const projectsFile = path.join(dataDir, "projects.json"); // last project list from the plugin
const appStore = createAppStore(dataDir); // layouts, pages, menu, working copies, pictures: see src/appStore.ts

function loadLedger(vault: string, migrate = false): Record<string, string> {
  const f = ledgerFileFor(vault);
  if (migrate && !fs.existsSync(f) && fs.existsSync(legacyLedger)) {
    // The old single ledger belonged to the vault in use at startup; carry it over once.
    writeJson(f, readJson(legacyLedger, {}));
    fs.renameSync(legacyLedger, legacyLedger + ".migrated");
  }
  return readJson(f, {});
}
let ledger: Record<string, string> = loadLedger(cfg.vaultPath, true);
let projects: Project[] = readJson(projectsFile, []);

const state = {
  phone: null as WebSocket | null,
  phoneName: "",
  plugin: null as WebSocket | null,
  uis: new Set<WebSocket>(),
  syncing: false,
  preview: cfg.preview,
};
let syncTimer: NodeJS.Timeout | null = null;

// ---------------------------------------------------------------- helpers
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

function tokenOk(given: unknown): boolean {
  if (typeof given !== "string") return false;
  const a = crypto.createHash("sha256").update(given).digest();
  const b = crypto.createHash("sha256").update(cfg.token).digest();
  return crypto.timingSafeEqual(a, b);
}

function send(ws: WebSocket | null, msg: ServerMsg): void {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}
function toUIs(msg: ServerMsg): void {
  for (const ui of state.uis) send(ui, msg);
}

const recentLogs: LogLine[] = [];
function log(level: LogLine["level"], text: string): void {
  const line: LogLine = { time: new Date().toLocaleTimeString("en-US", { hour12: false }), level, text };
  recentLogs.push(line);
  if (recentLogs.length > 200) recentLogs.shift();
  console.log(`[${line.time}] ${level.toUpperCase()} ${text}`);
  toUIs({ t: "log", line });
}

function lanAddresses(): string[] {
  const out: string[] = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const i of list ?? []) if (i.family === "IPv4" && !i.internal) out.push(`ws://${i.address}:${cfg.port}`);
  }
  return out;
}

function status(): BridgeStatus {
  return {
    phone: !!state.phone,
    phoneName: state.phoneName,
    plugin: !!state.plugin,
    pluginOff: !!cfg.pluginOff,
    projectCount: projects.length,
    syncing: state.syncing,
    preview: state.preview,
    vaultPath: cfg.vaultPath,
    addresses: lanAddresses(),
    port: cfg.port,
    token: cfg.token,
  };
}
const pushStatus = () => toUIs({ t: "status", status: status() });

function endSync(): void {
  state.syncing = false;
  if (syncTimer) clearTimeout(syncTimer);
  syncTimer = null;
  pushStatus();
}

// ---------------------------------------------------------------- sync
function startSync(): void {
  if (!state.phone) return log("warn", "Sync pressed, but no phone is connected.");
  if (state.syncing) return;
  state.syncing = true;
  log("info", state.preview ? "Sync started (PREVIEW: nothing will be written)." : "Sync started.");
  send(state.phone, { t: "request_inbox" });
  syncTimer = setTimeout(() => {
    log("warn", "The phone did not answer within 2 minutes; sync cancelled.");
    endSync();
  }, 120_000);
  pushStatus();
}

function normalizeEntry(raw: any): Entry {
  if (!raw || typeof raw.id !== "string" || !raw.id) throw new Error("entry has no id");
  if (typeof raw.title !== "string") throw new Error("entry has no title");
  return {
    id: raw.id,
    title: raw.title,
    description: typeof raw.description === "string" ? raw.description : "",
    tags: Array.isArray(raw.tags) ? raw.tags.filter((t: unknown) => typeof t === "string") : [],
    type: typeof raw.type === "string" ? raw.type : "thot",
    stage: typeof raw.stage === "string" ? raw.stage : "TGT",
    projectKey: typeof raw.projectKey === "string" ? raw.projectKey : undefined,
    idTag: typeof raw.idTag === "string" ? raw.idTag : undefined,
    source: typeof raw.source === "string" ? raw.source : undefined,
    link: typeof raw.link === "string" ? raw.link : undefined,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date().toISOString(),
    attachments: Array.isArray(raw.attachments) ? raw.attachments : [],
  };
}

async function handleInbox(rawEntries: unknown[]): Promise<void> {
  log("info", `Received ${rawEntries.length} entr${rawEntries.length === 1 ? "y" : "ies"} from the phone.`);
  for (const raw of rawEntries) {
    const id = (raw as any)?.id;
    const reply = (status: AckStatus, extra: { path?: string; error?: string } = {}) =>
      send(state.phone, { t: "ack", id: typeof id === "string" ? id : "", status, ...extra });
    try {
      const entry = normalizeEntry(raw);
      if (ledger[entry.id]) {
        log("info", `"${entry.title}" was already written (${ledger[entry.id]}); confirming again.`);
        reply("written", { path: ledger[entry.id] });
        continue;
      }
      const result = await writeEntry(cfg, entry, state.preview);
      if (state.preview) {
        log("info", `PREVIEW "${entry.title}" -> ${result.notePath}${result.attachmentPaths.map((p) => `\n      + ${p}`).join("")}\n${result.content}`);
        reply("preview", { path: result.notePath });
      } else {
        ledger[entry.id] = result.notePath;
        writeJson(ledgerFileFor(cfg.vaultPath), ledger);
        log("info", `Wrote ${result.notePath}${result.attachmentPaths.length ? ` (+${result.attachmentPaths.length} attachment)` : ""}`);
        reply("written", { path: result.notePath });
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      log("error", `Could not write "${(raw as any)?.title ?? id}": ${message}`);
      reply("error", { error: message });
    }
  }
  log("info", "Sync finished.");
  endSync();
}

/** Point the bridge at a different vault folder and remember it in the config file. */
function changeVault(ws: WebSocket, requested: unknown): void {
  const reply = (ok: boolean, message: string) => {
    if (!ok) log("warn", message);
    send(ws, { t: "vault_result", ok, message });
  };
  if (state.syncing) return reply(false, "A sync is in progress. Try again when it finishes.");
  if (typeof requested !== "string" || !requested.trim()) return reply(false, "Enter a folder path.");
  const p = path.resolve(requested.trim().replace(/^"|"$/g, ""));
  let isDir = false;
  try {
    isDir = fs.statSync(p).isDirectory();
  } catch {
    /* not there */
  }
  if (!isDir) return reply(false, `That folder doesn't exist: ${p}`);

  const looksLikeVault = fs.existsSync(path.join(p, ".obsidian"));
  cfg.vaultPath = p;
  ledger = loadLedger(p);
  writeJson(configFile, { ...readJson<Record<string, unknown>>(configFile, {}), vaultPath: p });
  log("info", `Vault changed to ${p}`);
  if (!looksLikeVault) log("warn", "There's no .obsidian folder in it. Is this the right folder?");
  reply(true, looksLikeVault ? "Vault changed." : "Vault changed, but there's no .obsidian folder there. Check it's the right folder.");
  pushStatus();
}

// ---------------------------------------------------------------- folders you can see, and the AI Assistant
const folders = createFolders({
  store: appStore,
  dataDir,
  rootDir: path.join(opts.docsDir ?? path.join(os.homedir(), "Documents"), "Atelier Bridge"),
  configFile,
  log,
  recentLog: () => recentLogs.map((l) => `${l.time} ${l.level} ${l.text}`),
});
const assistant = createAssistant({ configFile, store: appStore }); // all AI code is in src/ai/
const vaultIndex = createVaultIndex({ vaultPath: () => cfg.vaultPath, log }); // Files tab: notes matching a file's defining properties (read only)

// ---------------------------------------------------------------- http (UI) + websocket
const server = http.createServer((req, res) => {
  if (!LOOPBACK.has(req.socket.remoteAddress ?? "")) {
    res.writeHead(403).end("The bridge UI is only available on the computer running it.");
    return;
  }
  if (appStore.handle(req, res)) return;
  if (folders.handle(req, res)) return;
  if (assistant.handle(req, res)) return;
  if (vaultIndex.handle(req, res)) return;
  serveUi(req, res);
});

// The app's pages: the main menu (/), the sync page (/sync), the Dashboard Creator (/creator/) and their files.
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".woff": "font/woff", ".ttf": "font/ttf", ".otf": "font/otf",
};
function serveUi(req: http.IncomingMessage, res: http.ServerResponse): void {
  let rel = decodeURIComponent(new URL(req.url ?? "/", "http://localhost").pathname);
  if (rel === "/" ) rel = "/index.html";
  else if (rel === "/sync") rel = "/sync.html";
  else if (rel === "/assistant") rel = "/assistant.html";
  else if (rel === "/creator" ) return void res.writeHead(302, { location: "/creator/" }).end();
  if (rel.endsWith("/")) rel += "index.html";
  const file = path.resolve(uiDir, "." + rel);
  if (!file.startsWith(path.resolve(uiDir) + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404).end("Not found");
    return;
  }
  let body: Buffer | string = fs.readFileSync(file);
  // The creator page is the same file as the online version. Its connection to this app (storage, Back button)
  // is added here, as one script tag, so the file itself can be swapped for a newer copy at any time.
  if (rel === "/creator/index.html") {
    const html = body.toString("utf8"), tag = '<script src="/creator/bridge-host.js"></script>';
    body = /<head(\s[^>]*)?>/i.test(html) ? html.replace(/<head(\s[^>]*)?>/i, (h) => h + tag) : tag + html; // before any of the page's own scripts
  }
  res.writeHead(200, { "content-type": TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream", "cache-control": "no-store" }).end(body);
}

const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 * 1024 });
server.on("upgrade", (req, socket, head) => {
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit("connection", ws, req));
});

wss.on("connection", (ws, req) => {
  const remote = req.socket.remoteAddress ?? "";
  let role: Role | null = null;
  const helloTimer = setTimeout(() => {
    if (!role) ws.close(4001, "hello timeout");
  }, 5000);

  ws.on("message", async (data) => {
    try {
      let msg: ClientMsg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return send(ws, { t: "error", message: "Not valid JSON." });
      }

      // ---- first message must be hello
      if (!role) {
        if (msg.t !== "hello") return ws.close(4002, "expected hello");
        clearTimeout(helloTimer);
        if (msg.role === "ui") {
          if (!LOOPBACK.has(remote)) return ws.close(4003, "ui is local only");
        } else if (!tokenOk(msg.token)) {
          log("warn", `Rejected a ${msg.role} connection from ${remote}: bad token.`);
          send(ws, { t: "error", message: "Bad token." });
          return ws.close(4003, "bad token");
        }
        role = msg.role;
        if (role === "console") {
          if (state.phone && state.phone !== ws) state.phone.close(4000, "replaced by a newer connection");
          state.phone = ws;
          state.phoneName = msg.name ?? "phone";
          log("info", `Phone connected (${state.phoneName}).`);
          send(ws, { t: "welcome" });
          send(ws, { t: "projects", projects });
        } else if (role === "endpoint") {
          // turned off on the Sync page: refuse it. The plugin keeps retrying (at most every 30 s), so it comes back by itself once turned on.
          if (cfg.pluginOff) return ws.close(4004, "turned off in the Atelier Bridge");
          if (state.plugin && state.plugin !== ws) state.plugin.close(4000, "replaced by a newer connection");
          state.plugin = ws;
          log("info", "Obsidian plugin connected.");
          send(ws, { t: "welcome" });
        } else if (role === "ui") {
          state.uis.add(ws);
          send(ws, { t: "welcome" });
          for (const line of recentLogs) send(ws, { t: "log", line });
        } else {
          return ws.close(4002, "unknown role");
        }
        return pushStatus();
      }

      // ---- role-specific messages
      if (role === "endpoint" && msg.t === "projects") {
        projects = Array.isArray(msg.projects) ? msg.projects : [];
        writeJson(projectsFile, projects);
        log("info", `Plugin sent ${projects.length} projects.`);
        send(state.phone, { t: "projects", projects });
        pushStatus();
      } else if (role === "console" && msg.t === "inbox") {
        if (!state.syncing) return log("warn", "Phone sent an inbox nobody asked for; ignoring.");
        await handleInbox(Array.isArray(msg.entries) ? msg.entries : []);
      } else if (role === "ui" && msg.t === "sync") {
        startSync();
      } else if (role === "ui" && msg.t === "set_vault") {
        changeVault(ws, msg.path);
      } else if (role === "ui" && msg.t === "set_plugin") {
        cfg.pluginOff = !msg.on;
        writeJson(configFile, { ...readJson<Record<string, unknown>>(configFile, {}), pluginOff: cfg.pluginOff });
        if (cfg.pluginOff && state.plugin) state.plugin.close(4004, "turned off in the Atelier Bridge");
        log("info", cfg.pluginOff ? "Obsidian plugin turned off: it can't connect until you press Connect." : "Obsidian plugin allowed again: it reconnects on its next try (within 30 seconds).");
        pushStatus();
      } else if (role === "ui" && msg.t === "set_preview") {
        state.preview = !!msg.value;
        log("info", state.preview ? "Preview mode ON (nothing will be written)." : "Preview mode OFF: syncs will write to the vault.");
        pushStatus();
      }
    } catch (e) {
      log("error", `Unexpected error: ${e instanceof Error ? e.message : String(e)}`);
    }
  });

  ws.on("close", () => {
    clearTimeout(helloTimer);
    if (ws === state.phone) {
      state.phone = null;
      log("info", "Phone disconnected.");
      if (state.syncing) endSync();
    }
    if (ws === state.plugin) {
      state.plugin = null;
      log("info", "Obsidian plugin disconnected.");
    }
    state.uis.delete(ws);
    pushStatus();
  });
});

server.on("error", (e: NodeJS.ErrnoException) => {
  log("error", e.code === "EADDRINUSE" ? `Port ${cfg.port} is already in use. Is another bridge running?` : `Server error: ${e.message}`);
});

server.listen(cfg.port, "0.0.0.0", () => {
  console.log("");
  console.log("  Atelier Bridge");
  console.log(`  Vault:    ${cfg.vaultPath}`);
  console.log(`  UI:       http://localhost:${cfg.port}`);
  console.log(`  Phone:    ${lanAddresses().join("  or  ") || "(no LAN address found)"}`);
  console.log(`  Token:    ${cfg.token}`);
  console.log(`  Mode:     ${cfg.preview ? "PREVIEW (nothing is written until you turn it off)" : "WRITING to the vault"}`);
  console.log("");
});

return {
  cfg,
  stop() {
    folders.stop();
    for (const c of wss.clients) c.terminate();
    wss.close();
    server.close();
  },
};
}
