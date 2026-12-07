// src/bridge.ts for the Atelier Dashboard plugin.
// Connects OUT to the Atelier Bridge as an "endpoint" and pushes the PM project list
// (with each project's idTag, read from its TRC note). Uses the browser WebSocket that
// Obsidian already has, so no new dependencies and the manifest can stay isDesktopOnly: false.
import { App, Notice, Platform, debounce } from "obsidian";
import { getPMProjects, pmAvailable } from "./pm";
import { asList, parseLink } from "./util";

export interface BridgeSettings {
  bridgeEnabled: boolean;
  bridgeUrl: string; // e.g. ws://localhost:8765
  bridgeToken: string;
}

export interface BridgeProject {
  key: string; // the PM map key (= project path); becomes pmLink on synced notes
  title: string;
  idTag?: string; // from the TRC note's `idTag` property; becomes a frontmatter tag
  parentPath?: string;
  color?: string;
  icon?: string;
}

/** Every non-archived PM project, with its idTag resolved through teamMembers -> TRC note. */
export function collectProjects(app: App): BridgeProject[] {
  return getPMProjects(app).map((p: any) => {
    let idTag: string | undefined;
    for (const raw of asList(p.teamMembers)) {
      const { link } = parseLink(raw);
      const trc = app.metadataCache.getFirstLinkpathDest(link, p.path);
      if (!trc) continue;
      const v = app.metadataCache.getFileCache(trc)?.frontmatter?.idTag;
      const s = Array.isArray(v) ? v[0] : v;
      if (typeof s === "string" && s.trim()) {
        idTag = s.trim().replace(/^#/, "");
        break;
      }
    }
    return {
      key: p.path,
      title: p.title,
      idTag,
      parentPath: p.parentPath ?? undefined,
      color: p.color ?? undefined,
      icon: p.icon ?? undefined,
    };
  });
}

export class BridgeClient {
  private ws: WebSocket | null = null;
  private retry = 0;
  private timer: number | null = null;
  private stopped = true;

  constructor(
    private app: App,
    private getSettings: () => BridgeSettings,
    private onState: (connected: boolean) => void = () => {}
  ) {}

  /** Call after layout is ready. Does nothing on mobile or when the bridge is switched off. */
  start(): void {
    this.stop();
    if (!Platform.isDesktopApp || !this.getSettings().bridgeEnabled) return;
    this.stopped = false;
    this.connect();
  }

  stop(): void {
    this.stopped = true;
    if (this.timer != null) window.clearTimeout(this.timer);
    this.timer = null;
    const ws = this.ws;
    this.ws = null;
    ws?.close();
  }

  /** Call when notes/frontmatter change; sends at most once every couple of seconds. */
  pushProjects = debounce(() => this.sendProjects(), 2000, true);

  private sendProjects(): void {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    if (!pmAvailable(this.app)) return; // Project Manager not loaded yet: don't wipe the phone's list
    this.ws.send(JSON.stringify({ t: "projects", projects: collectProjects(this.app) }));
  }

  private connect(): void {
    const s = this.getSettings();
    if (!s.bridgeToken) return;
    let ws: WebSocket;
    try {
      ws = new WebSocket(s.bridgeUrl);
    } catch (e) {
      console.warn("Atelier bridge: bad URL", e);
      return;
    }
    this.ws = ws;
    ws.onopen = () => ws.send(JSON.stringify({ t: "hello", role: "endpoint", token: s.bridgeToken }));
    ws.onmessage = (ev) => {
      try {
        if (JSON.parse(String(ev.data)).t === "welcome") {
          this.retry = 0;
          this.onState(true);
          this.sendProjects();
        }
      } catch {
        /* ignore malformed frames */
      }
    };
    ws.onclose = (ev) => {
      if (this.ws === ws) this.ws = null;
      this.onState(false);
      if (this.stopped) return;
      if (ev.code === 4003) {
        new Notice("Atelier bridge rejected the token. Check the bridge settings.");
        return; // wrong token: retrying won't help
      }
      const delay = Math.min(30_000, 1000 * 2 ** this.retry++);
      this.timer = window.setTimeout(() => this.connect(), delay);
    };
    ws.onerror = () => ws.close();
  }
}
