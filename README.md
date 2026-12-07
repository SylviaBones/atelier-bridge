# Atelier Bridge

The desktop hub of Atelier. It opens on a **main menu** (Apps, Places, Nodes, Messages, Vault, Library, Helpers,
Game, System). Each menu item is a page you design in the **Dashboard Creator**, which lives inside the app.
It also links the phone app (Atelier Capture), the Atelier plugin in Obsidian, and your vault.
Everything runs and saves on your computer; the only thing that ever uses the internet is the update check,
and Settings › Updates › "Offline only" turns that off.

## Install it (Windows)

1. Open the repository's **Releases** page on GitHub and download `Atelier Bridge Setup <version>.exe`.
2. Run it. Windows may warn that the publisher is unknown (the app isn't code-signed): choose **More info › Run anyway**. It puts a sparkle **Atelier Bridge** icon on the desktop and in the Start menu.
3. On first start it asks for your Obsidian vault folder.
4. To bring in what you made in the online Dashboard Creator: there, press the download-arrow button
   ("Download a backup") in the top bar, then in the app go to System › Settings › Backup › Import a backup.

The app updates itself: when a new release is on GitHub it downloads it and offers "Restart and update".

## Using it

- **Pages.** Pick any menu item. An empty page shows **✦ Create page** (top right): it opens the creator on a
  new layout named after the page. Save it, press **← Menu**, and the page shows it, live. **✎ Edit page** opens it again.
- **Edit menu** (top right) renames, adds, removes and reorders groups and items. A renamed item keeps its page.
- **Apps › Dashboard Creator** opens the creator on its own. **Apps › Atelier Bridge** (also Vault › Sync & Inbox)
  is the phone sync page.
- **System › Settings**: vault, updates (and Offline only), backup and import, where the app keeps its data.
- **Helpers › AI Assistant**: chat with a local model through LM Studio (or Ollama), or optionally Claude with your own
  API key. Off until you switch it on. It reads only the dashboard you share with it and never changes anything.
  All AI code lives in `src/ai/`.

## Where things are kept

`%APPDATA%\Atelier Bridge`: `config.json` (vault, port, phone token, offline), `data/store/<collection>/<id>.json`
(menu, pages, layouts, tokens, themes, working copies of files), `data/assets` (pictures and fonts).
These are plain files: the backup button bundles them, and they never go to GitHub.

`Documents\Atelier Bridge` holds two folders you can see: `Backups` (automatic dated backups, always on) and
`Shared with Claude` (a readable copy of your menu, pages and dashboards, only while Settings › Share with Claude is on;
switching it off empties it; AI chats are never copied there).

## Making a new version (for maintainers)

1. Change `version` in `package.json` in a pull request, and merge it.
2. GitHub › Actions › **Release** › Run workflow. It builds the installer on Windows and publishes the release.
3. Installed apps pick it up on their next start.

`ui/creator/index.html` is a copy of the online Dashboard Creator. To update it, replace the file with the newest
copy; `ui/creator/bridge-host.js` connects it to the app (storage, ← Menu, page modes) without changing it.

---

## The original bridge (phone sync), for development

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
- `npm run dist` makes a Windows installer in `release/` (no publishing).
- Not yet: system-tray icon, start-with-Windows.
