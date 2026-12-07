// Pretends to be the Android app. Usage: npm run fake-phone -- [--config path] [--port 8765]
// It connects, lists the projects it receives, and when the bridge asks for the inbox it sends two test entries.
import path from "node:path";
import { WebSocket } from "ws";
import { loadConfig } from "../src/config";
import type { ClientMsg, Entry, Project, ServerMsg } from "../src/protocol";

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i > -1 ? process.argv[i + 1] : undefined;
};
const cfg = loadConfig(path.resolve(arg("--config") ?? "config.json"));
const url = `ws://localhost:${arg("--port") ?? cfg.port}`;

// a 1x1 red PNG
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==";

let projects: Project[] = [];
const outbox = new Set<string>();

const inbox = (): Entry[] => {
  const proj = projects.find((p) => p.idTag) ?? projects[0];
  return [
    {
      id: "test-thot-1",
      title: "Lamp idea: stained glass base",
      description: "Saw this on a feed. Love the colour blocking. Try with scrap glass.",
      tags: ["inspo", "#lighting", "needs follow up"],
      type: "thot",
      stage: "TGT",
      projectKey: proj?.key,
      idTag: proj?.idTag,
      source: "instagram",
      link: "https://example.com/post/123",
      createdAt: new Date().toISOString().slice(0, 16),
      attachments: [{ name: "IMG_0042.JPG", kind: "image", dataBase64: PNG }],
    },
    {
      id: "test-thot-2",
      title: "Video: kiln firing tips?",
      description: "Link only, no download.",
      tags: ["video"],
      type: "thot",
      stage: "TGT",
      link: "https://example.com/watch?v=abc",
      source: "youtube",
      createdAt: new Date().toISOString().slice(0, 16),
      attachments: [],
    },
  ];
};

const ws = new WebSocket(url);
const send = (m: ClientMsg) => ws.send(JSON.stringify(m));

ws.on("open", () => send({ t: "hello", role: "console", token: cfg.token, name: "fake-phone" }));
ws.on("message", (data) => {
  const m = JSON.parse(data.toString()) as ServerMsg;
  switch (m.t) {
    case "welcome":
      console.log("connected");
      break;
    case "projects":
      projects = m.projects;
      console.log(`received ${projects.length} projects:`, projects.map((p) => `${p.title} [${p.idTag ?? "no idTag"}]`).join(", "));
      break;
    case "request_inbox":
      console.log("bridge asked for the inbox; sending 2 entries");
      send({ t: "inbox", entries: inbox() });
      break;
    case "ack":
      console.log(`ack ${m.id}: ${m.status}${m.path ? " -> " + m.path : ""}${m.error ? " (" + m.error + ")" : ""}`);
      if (m.status === "written") outbox.add(m.id); // only a real "written" moves an entry to the outbox
      break;
    case "error":
      console.log("bridge error:", m.message);
      break;
  }
});
ws.on("close", (code, reason) => {
  console.log(`closed ${code} ${reason}`);
  process.exit(0);
});
