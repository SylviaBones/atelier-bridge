// Helpers › AI Assistant, the server side. Everything AI lives in src/ai/, and nothing else in the app
// depends on it: with the switch off (the default) these routes answer "off" and no AI code runs.
//
// Routes (local to this computer, like the rest of the app):
//   GET  /api/ai          settings and status (the API key itself is never sent to the page)
//   PUT  /api/ai          change settings
//   GET  /api/ai/models   models the chosen provider offers
//   POST /api/ai/chat     { messages, share?: { dashboard } } -> the answer, streamed as plain text
// Chats themselves are saved by the page in the app's store (collection "chats").
import type http from "node:http";
import type { AppStore } from "../appStore";
import { readJson, writeJson } from "../store";
import { summarizeLayout, type Layout } from "../summary";
import { AI_DEFAULTS, CLAUDE_MODELS, localModels, streamClaude, streamLocal, type AiSettings, type ChatMsg } from "./providers";

const SYSTEM = `You are the AI Assistant inside Atelier Bridge, the desktop hub of Sylvia's Atelier system:
an Obsidian vault with the Atelier plugin, the Project Manager plugin (PM), the Atelier Capture phone app,
and a Dashboard Creator where dashboards are built from sections > blocks > cards > bits.
Common note types: TRC (tracker), POA (plan of action), GI (general info), IB (inspo board), WP (waypoint), PM projects and tasks.
You can only read what is shared with you in this chat. You can't change files, notes or dashboards:
when a change would help, describe it plainly, step by step, so Sylvia can make it.
Answer in plain, friendly language, short by default, and say when you're unsure.`;

export function createAssistant(opts: { configFile: string; store: AppStore }) {
  const { configFile, store } = opts;
  const cfg = () => readJson<Record<string, any>>(configFile, {});
  const settings = (): AiSettings => ({ ...AI_DEFAULTS, ...(cfg().ai ?? {}) });
  const offline = () => cfg().offline === true;
  const save = (patch: Partial<AiSettings>) => {
    const c = cfg();
    writeJson(configFile, { ...c, ai: { ...AI_DEFAULTS, ...(c.ai ?? {}), ...patch } });
  };
  const publicView = () => {
    const s = settings();
    return {
      enabled: s.enabled,
      provider: s.provider,
      baseUrl: s.baseUrl,
      model: s.model,
      claudeModel: s.claudeModel,
      claudeModels: CLAUDE_MODELS,
      hasKey: !!s.claudeKey,
      offline: offline(),
    };
  };

  const json = (res: http.ServerResponse, code: number, v: unknown) =>
    res.writeHead(code, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }).end(JSON.stringify(v));
  const body = (req: http.IncomingMessage) =>
    new Promise<string>((ok, fail) => {
      let s = "";
      req.on("data", (b) => {
        s += b;
        if (s.length > 4_000_000) fail(new Error("Too large"));
      });
      req.on("end", () => ok(s));
      req.on("error", fail);
    });

  function contextFor(share: { dashboard?: string } | undefined): string {
    if (!share?.dashboard) return "";
    const L = store.list("layouts").map((d) => d.data as Layout).find((l) => l?.name === share.dashboard);
    return L ? `\n\nShared with you: the dashboard "${L.name}" as it is saved right now.\n\n${summarizeLayout(L)}` : "";
  }

  function handle(req: http.IncomingMessage, res: http.ServerResponse): boolean {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== "/api/ai" && !url.pathname.startsWith("/api/ai/")) return false;
    const m = req.method ?? "GET";
    (async () => {
      try {
        if (url.pathname === "/api/ai" && m === "GET") return json(res, 200, publicView());
        if (url.pathname === "/api/ai" && m === "PUT") {
          const p = JSON.parse((await body(req)) || "{}");
          const patch: Partial<AiSettings> = {};
          if (typeof p.enabled === "boolean") patch.enabled = p.enabled;
          if (p.provider === "local" || p.provider === "claude") patch.provider = p.provider;
          if (typeof p.baseUrl === "string" && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(p.baseUrl.trim())) patch.baseUrl = p.baseUrl.trim();
          else if (typeof p.baseUrl === "string") return json(res, 400, { error: "The local server address has to be on this computer (localhost)." });
          if (typeof p.model === "string") patch.model = p.model.trim();
          if (typeof p.claudeModel === "string" && p.claudeModel.trim()) patch.claudeModel = p.claudeModel.trim();
          if (typeof p.claudeKey === "string") patch.claudeKey = p.claudeKey.trim(); // "" removes it
          save(patch);
          return json(res, 200, publicView());
        }
        if (url.pathname === "/api/ai/models" && m === "GET") {
          const s = settings();
          if (s.provider === "claude") return json(res, 200, { models: CLAUDE_MODELS });
          try {
            return json(res, 200, { models: await localModels(s) });
          } catch {
            return json(res, 200, { models: [], error: `Can't reach the local server at ${s.baseUrl}. In LM Studio, open the Developer tab and switch on Start server.` });
          }
        }
        if (url.pathname === "/api/ai/chat" && m === "POST") {
          const s = settings();
          if (!s.enabled) return json(res, 403, { error: "The AI Assistant is switched off." });
          if (s.provider === "claude" && offline()) return json(res, 403, { error: "Offline only is on, so Claude (online) can't be used. The local model still works." });
          const p = JSON.parse((await body(req)) || "{}");
          const messages: ChatMsg[] = (Array.isArray(p.messages) ? p.messages : [])
            .filter((x: any) => (x?.role === "user" || x?.role === "assistant") && typeof x.content === "string" && x.content.trim())
            .slice(-40)
            .map((x: any) => ({ role: x.role, content: x.content }));
          if (!messages.length || messages[messages.length - 1].role !== "user") return json(res, 400, { error: "Nothing to answer." });
          const ctrl = new AbortController();
          res.on("close", () => ctrl.abort()); // the page stopped listening (Stop button, closed window)
          res.writeHead(200, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-provider": s.provider });
          const args = { system: SYSTEM + contextFor(p.share), messages, signal: ctrl.signal, onText: (t: string) => res.write(t) };
          try {
            await (s.provider === "claude" ? streamClaude(s, args) : streamLocal(s, args));
          } catch (e) {
            if (!ctrl.signal.aborted) {
              const msg = e instanceof Error ? e.message : String(e);
              const hint = s.provider === "local" && /fetch failed|ECONNREFUSED/i.test(msg)
                ? `Can't reach LM Studio at ${s.baseUrl}. Open LM Studio, load a model, and switch on Start server in the Developer tab.`
                : msg;
              res.write(`\n\n⚠ ${hint}`);
            }
          }
          return res.end();
        }
        json(res, 404, { error: "Not found" });
      } catch (e) {
        if (!res.headersSent) json(res, 400, { error: e instanceof Error ? e.message : String(e) });
        else res.end();
      }
    })();
    return true;
  }
  return { handle };
}
