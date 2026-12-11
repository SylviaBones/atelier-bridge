// Messages exchanged over the bridge's WebSocket. Everything is JSON, one message per frame.
// Every connection starts with a "hello" that names its role; the bridge answers "welcome".

export type Role = "ui" | "console" | "endpoint";

export interface Attachment {
  name: string; // original filename, only used for its extension
  kind: "image" | "video";
  dataBase64: string;
}

/** One captured item on the phone. */
export interface Entry {
  id: string; // stable, generated on the phone; lets the bridge ignore a re-sent entry
  title: string; // becomes the note filename
  description: string;
  tags: string[]; // the user's own tags (idTag is added separately)
  type: string; // "thot" | "daily" | ...
  stage: string; // "TGT" ...
  projectKey?: string; // PM project key -> frontmatter pmLink
  idTag?: string; // project's idTag -> added to frontmatter tags
  source?: string; // app it was shared from
  link?: string; // url that was shared
  createdAt: string; // ISO, local time
  attachments: Attachment[];
}

/** A PM project as the phone needs to see it. */
export interface Project {
  key: string; // PM map key, e.g. "Projects Manager/ADM/Travel Journal/Travel Journal.md"
  title: string;
  idTag?: string; // read from the project's TRC note
  parentPath?: string;
  color?: string;
  icon?: string;
}

export type AckStatus = "written" | "preview" | "error";

// ---- client -> bridge ----
export type ClientMsg =
  | { t: "hello"; role: Role; token?: string; name?: string }
  | { t: "projects"; projects: Project[] } // from the plugin ("endpoint")
  | { t: "inbox"; entries: Entry[] } // from the phone ("console"), answers request_inbox
  | { t: "sync" } // from the UI
  | { t: "set_preview"; value: boolean } // from the UI
  | { t: "set_plugin"; on: boolean } // from the UI: let the Obsidian plugin connect, or disconnect it and keep it out
  | { t: "set_vault"; path: string }; // from the UI

// ---- bridge -> client ----
export type ServerMsg =
  | { t: "welcome" }
  | { t: "error"; message: string }
  | { t: "projects"; projects: Project[] } // to the phone
  | { t: "request_inbox" } // to the phone
  | { t: "ack"; id: string; status: AckStatus; path?: string; error?: string } // to the phone
  | { t: "status"; status: BridgeStatus } // to the UI
  | { t: "log"; line: LogLine } // to the UI
  | { t: "vault_result"; ok: boolean; message: string }; // to the UI

export interface BridgeStatus {
  phone: boolean;
  phoneName: string;
  plugin: boolean;
  pluginOff: boolean; // turned off on the Sync page: the plugin is refused until it is turned back on
  projectCount: number;
  syncing: boolean;
  preview: boolean;
  vaultPath: string;
  addresses: string[]; // LAN addresses the phone can reach
  port: number;
  token: string;
}

export interface LogLine {
  time: string;
  level: "info" | "warn" | "error";
  text: string;
}
