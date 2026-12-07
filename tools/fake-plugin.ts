// Pretends to be the Atelier Dashboard plugin: pushes a sample project list. Usage: npm run fake-plugin -- [--config path]
import path from "node:path";
import { WebSocket } from "ws";
import { loadConfig } from "../src/config";
import type { ClientMsg, Project, ServerMsg } from "../src/protocol";

const i = process.argv.indexOf("--config");
const cfg = loadConfig(path.resolve(i > -1 ? process.argv[i + 1] : "config.json"));

const projects: Project[] = [
  {
    key: "Projects Manager/ADM/Travel Journal/Travel Journal.md",
    title: "Travel Journal",
    idTag: "travel-journal",
    parentPath: "Projects Manager/ADM/ADM.md",
    color: "#8b72be",
    icon: "lucide-notebook-pen",
  },
  {
    key: "Projects Manager/ADM/Obsidian/Obsidian.md",
    title: "Obsidian",
    idTag: "obsidian-plugins",
    parentPath: "Projects Manager/ADM/ADM.md",
  },
];

const ws = new WebSocket(`ws://localhost:${cfg.port}`);
const send = (m: ClientMsg) => ws.send(JSON.stringify(m));
ws.on("open", () => send({ t: "hello", role: "endpoint", token: cfg.token }));
ws.on("message", (data) => {
  const m = JSON.parse(data.toString()) as ServerMsg;
  if (m.t === "welcome") {
    send({ t: "projects", projects });
    console.log(`sent ${projects.length} projects; staying connected (Ctrl+C to quit)`);
  }
});
ws.on("close", () => process.exit(0));
