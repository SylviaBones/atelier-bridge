# Adding the bridge endpoint to Atelier Dashboard

You sent the compiled `main.js`, so these edits are written against its structure. Apply them to the
matching `src/*.ts` files. This has NOT been run inside Obsidian yet; test it in CrossForge first.

1. Copy `bridge.ts` into the plugin's `src/` folder (next to `pm.ts` and `util.ts`).

## 2. `src/settings.ts`

Add to the settings interface and to `DEFAULT_SETTINGS`:

```ts
bridgeEnabled: false,
bridgeUrl: "ws://localhost:8765",
bridgeToken: "",
```

## 3. `src/main.ts`

```ts
import { BridgeClient } from "./bridge";

// in the class:
bridge!: BridgeClient;

// in onload(), after loadSettings():
this.bridge = new BridgeClient(this.app, () => this.settings);
this.app.workspace.onLayoutReady(() => this.bridge.start());
this.registerEvent(this.app.metadataCache.on("changed", () => this.bridge.pushProjects()));

// in onunload():
this.bridge.stop();

// in saveSettings(), after saving:
this.bridge.start();
```

## 4. Settings tab (in `display()`, e.g. above "Layout content")

```ts
new Setting(containerEl).setName("Bridge").setHeading();
new Setting(containerEl)
  .setName("Connect to the Atelier Bridge")
  .setDesc("Sends your project list (with idTags) to the bridge so the phone can pick projects. Desktop only.")
  .addToggle((t) => t.setValue(s.bridgeEnabled).onChange(async (v) => { s.bridgeEnabled = v; await this.plugin.saveSettings(); }));
new Setting(containerEl)
  .setName("Bridge address")
  .setDesc("Where the bridge is listening, e.g. ws://localhost:8765")
  .addText((t) => t.setValue(s.bridgeUrl).onChange(async (v) => { s.bridgeUrl = v.trim(); await this.plugin.saveSettings(); }));
new Setting(containerEl)
  .setName("Bridge token")
  .setDesc("Printed by the bridge when it starts (also shown in its web page).")
  .addText((t) => { t.inputEl.type = "password"; t.setValue(s.bridgeToken).onChange(async (v) => { s.bridgeToken = v.trim(); await this.plugin.saveSettings(); }); });
```

## What it sends

For each non-archived PM project: `key` (the PM path, which becomes `pmLink` on synced notes), `title`,
`idTag` (read from the project's TRC note via `teamMembers`), plus `parentPath`, `color`, `icon`.
A project whose TRC has no `idTag` is still sent, just without one.

## Heads-up about `type`

The dashboard's hub cards match a page's `type` property (PM, POA, MOC, IB, TRC). Synced notes use
`type: thot`, which matches none of those, so they appear under Project Files (via `pmLink`) but won't
light up a hub card. If you want a Thots card later, add `{ "type": "thot", ... }` to the Hub cards setting.
