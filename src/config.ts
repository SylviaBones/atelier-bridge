import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export interface Config {
  vaultPath: string;
  port: number;
  token: string;
  syncFolder: string;
  imageFolder: string;
  videoFolder: string;
  /** When true the bridge only reports what it would write. Safe default. */
  preview: boolean;
  /** When true the Obsidian plugin is turned away (the Disconnect button on the Sync page). */
  pluginOff?: boolean;
}

const DEFAULTS: Config = {
  vaultPath: "",
  port: 8765,
  token: "",
  syncFolder: "x. Organize/Sync",
  imageFolder: "y. Reference/Media/Images",
  videoFolder: "y. Reference/Media/Videos",
  preview: true,
};

export function loadConfig(file: string): Config {
  let raw: Partial<Config> = {};
  if (fs.existsSync(file)) raw = JSON.parse(fs.readFileSync(file, "utf8"));
  const cfg: Config = { ...DEFAULTS, ...raw };
  if (!cfg.vaultPath) throw new Error(`No vaultPath set. Copy config.example.json to ${path.basename(file)} and edit it.`);
  if (!fs.existsSync(cfg.vaultPath) || !fs.statSync(cfg.vaultPath).isDirectory()) {
    throw new Error(`vaultPath does not exist or is not a folder: ${cfg.vaultPath}`);
  }
  if (!cfg.token) {
    cfg.token = crypto.randomBytes(12).toString("hex");
    fs.writeFileSync(file, JSON.stringify({ ...raw, ...cfg }, null, 2));
  }
  return cfg;
}
