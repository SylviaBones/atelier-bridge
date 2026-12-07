// Stands in for the Sync button: connects as the UI, presses Sync, prints the log, and exits when the sync finishes.
// Usage: npm run press-sync -- [--config path] [--preview on|off]
import path from "node:path";
import { WebSocket } from "ws";
import { loadConfig } from "../src/config";
import type { ClientMsg, ServerMsg } from "../src/protocol";

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const cfg = loadConfig(path.resolve(arg("--config") ?? "config.json"));
const preview = arg("--preview");

const ws = new WebSocket(`ws://localhost:${cfg.port}`);
const send = (m: ClientMsg) => ws.send(JSON.stringify(m));
let pressed = false;
let sawSyncing = false;

ws.on("open", () => send({ t: "hello", role: "ui" }));
ws.on("message", (data) => {
  const m = JSON.parse(data.toString()) as ServerMsg;
  if (m.t === "log" && pressed) console.log(`${m.line.level.toUpperCase()} ${m.line.text}`);
  if (m.t === "status") {
    if (!pressed) {
      if (preview) send({ t: "set_preview", value: preview === "on" });
      if (!m.status.phone) {
        console.log("no phone connected; start the fake phone first");
        process.exit(1);
      }
      pressed = true;
      send({ t: "sync" });
    } else if (m.status.syncing) sawSyncing = true;
    else if (sawSyncing) process.exit(0);
  }
});
