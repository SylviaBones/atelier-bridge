# Atelier Bridge

The laptop-side hub. The phone app (a `console`) and the Atelier Dashboard plugin (an `endpoint`)
connect to it; you press **Sync** in its web page, and it writes notes and media into your vault.

## Run it (Windows 11)

1. Install Node 20 or newer.
2. In this folder: `npm install`
3. Copy `config.example.json` to `config.json` and set `vaultPath`
   (backslashes doubled in JSON, e.g. `"C:\\Users\\you\\Vaults\\MyVault"`).
4. `npm start`, then open http://localhost:8765
   (or run it as a desktop app, below)
5. First time only: allow Node through Windows Firewall (private networks) so the phone can reach it.

`preview` is **true** by default: Sync only logs what it would write. Untick "Preview only" in the page,
or set `"preview": false`, when you're ready.

## Try it without a phone

In separate terminals: `npm run fake-plugin`, `npm run fake-phone`, then press Sync in the page.

## What lands in the vault

- Notes: `x. Organize/Sync/<title>.md` with `type`, `stage: TGT`, `tags` (project idTag first), `pmLink`, `created`, `source`, `link`
- Images: `y. Reference/Media/Images/<note name> N.<ext>`, videos in `.../Videos`, embedded with `![[...]]`
- Existing files are never overwritten (a counter is added). Re-sent entries are recognised by id (`data/ledger.json`) and not duplicated.

## Protocol

See `src/protocol.ts`. Everything is JSON over one WebSocket; the first message is `hello` with a role.
The phone connects out and the laptop asks it for its inbox (`request_inbox`), so Android never needs to accept inbound connections.

## Known limits (deliberate, for now)

- Attachments travel as base64 inside one message (cap 256 MB per message). Fine for photos; big videos will want chunked upload later.
- Pairing is token-only: no QR code yet. The UI page is reachable only from the laptop itself.
- Preview toggle is not saved between runs.

## As a desktop app (Electron)

- `npm run app` builds and opens the bridge in its own window. On first launch it asks you to pick your vault folder.
- Its config and data live in `%APPDATA%\\Atelier Bridge` (not in this folder), so your `config.json` here is only for `npm start`.
- `npm run dist` makes a Windows installer in `dist/`.
- Not yet: system-tray icon, start-with-Windows, auto-update.
