/* Atelier Bridge host for the Dashboard Creator.
   The creator page (ui/creator/index.html) is the same file as the online version. Online it saves through the
   artifact's database; here this script stands in for that database, so everything it saves goes to files on this
   computer (see src/appStore.ts). It also adds the "← Menu" button and the page modes the main menu uses:
     /creator/                      the creator, as usual
     /creator/?page=<id>&name=<n>   opens (or starts) the layout for that menu page
     /creator/?page=<id>&view=1     shows that page's layout in Live view, for the main menu to display
*/
(function () {
  "use strict";
  const API = "/api/store/";
  const enc = encodeURIComponent;
  const q = new URLSearchParams(location.search);
  const PAGE = q.get("page"), NAME = q.get("name"), VIEW = q.get("view") === "1";
  const EMBED = window.parent !== window; // inside the main menu's pane: the menu stays beside it
  const toMenu = () => { if (EMBED) parent.postMessage({ t: "bridge-back", page: PAGE }, location.origin); else location.href = "/" + (PAGE ? "#page=" + enc(PAGE) : ""); };
  const subs = new Map(); // collection -> Set of [onNext, onError]
  const firstSnap = new Set(); // collections that have delivered their first snapshot
  let events = null;

  async function snapshot(col) {
    const r = await fetch(API + enc(col), { cache: "no-store" });
    if (!r.ok) throw Object.assign(new Error("Couldn't read " + col), { code: "unavailable" });
    const list = await r.json();
    return {
      docs: list.map((d) => ({ id: d.id, exists: true, data: () => d.data })),
      size: list.length,
      empty: !list.length,
      metadata: { fromCache: false, hasPendingWrites: false },
    };
  }
  async function refresh(col) {
    const s = subs.get(col);
    if (!s || !s.size) return;
    try {
      const snap = await snapshot(col);
      firstSnap.add(col);
      s.forEach(([next]) => next(snap));
    } catch (e) {
      s.forEach(([, err]) => err && err(e));
    }
  }
  function listen() {
    if (events) return;
    events = new EventSource(API + "events");
    events.addEventListener("change", (e) => {
      try { refresh(JSON.parse(e.data).collection); } catch (_) {}
    });
  }
  async function send(method, url, body) {
    const r = await fetch(url, body === undefined ? { method } : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!r.ok) throw Object.assign(new Error((await r.json().catch(() => ({}))).error || "Save failed"), { code: "unavailable" });
    return r.json();
  }
  function collection(col) {
    return {
      id: col,
      doc(id) {
        const url = API + enc(col) + "/" + enc(id);
        return {
          id,
          set: (data) => send("PUT", url, data),
          delete: () => send("DELETE", url),
          get: async () => {
            const d = await (await fetch(url, { cache: "no-store" })).json();
            return { id, exists: d.data != null, data: () => d.data };
          },
          update: async (patch) => {
            const d = await (await fetch(url, { cache: "no-store" })).json();
            return send("PUT", url, { ...(d.data || {}), ...patch });
          },
        };
      },
      get: () => snapshot(col),
      onSnapshot(next, err) {
        if (!subs.has(col)) subs.set(col, new Set());
        const entry = [next, err];
        subs.get(col).add(entry);
        listen();
        refresh(col);
        return () => subs.get(col).delete(entry);
      },
    };
  }
  const db = { collection };
  const assets = {
    async upload(file, opts) {
      const r = await fetch("/api/assets", {
        method: "POST",
        headers: { "content-type": (opts && opts.type) || file.type || "application/octet-stream", "x-name": enc(file.name || "") },
        body: file,
      });
      if (!r.ok) throw Object.assign(new Error("Upload failed"), { code: r.status === 400 ? "too_large" : "error" });
      return r.json();
    },
    delete: (id) => send("DELETE", "/api/assets/" + enc(id)),
  };
  window.claude = { use: async (kind) => (kind === "db" ? db : kind === "assets" ? assets : null), host: "atelier-bridge" };

  // ---- the Menu button, and the page modes
  const css = document.createElement("style");
  css.textContent = `
    #bridgeBack{position:fixed;left:10px;bottom:10px;z-index:9999;font:600 13px system-ui,sans-serif;padding:7px 14px;border-radius:999px;
      border:1px solid rgba(230,184,92,.6);background:rgba(12,6,32,.92);color:#f3ecff;cursor:pointer;text-decoration:none}
    #bridgeBack:hover{background:rgba(181,124,255,.35)}
    html.bridge-view header.top, html.bridge-view .main, html.bridge-view #bridgeBack{visibility:hidden}
    html.bridge-view #liveClose, html.bridge-view #liveFs{display:none!important}
    html.bridge-embed #bridgeBack{display:none}
    *{scrollbar-width:thin;scrollbar-color:rgba(230,184,92,.25) transparent}
    ::-webkit-scrollbar{width:3px;height:3px}::-webkit-scrollbar-thumb{background:rgba(230,184,92,.25);border-radius:3px}::-webkit-scrollbar-track{background:transparent}`;
  document.head.appendChild(css);
  if (VIEW) document.documentElement.classList.add("bridge-view");
  if (EMBED) document.documentElement.classList.add("bridge-embed");

  // the creator's own names (load, saved, openLive...) exist once its script has run
  const has = (n) => { try { return typeof eval(n) !== "undefined"; } catch (_) { return false; } };
  function whenReady(fn, tries = 0) {
    if (has("load") && has("saved") && firstSnap.has("layouts")) return setTimeout(fn, 60);
    if (tries > 150) return fn(); // 15 s: carry on with what there is
    setTimeout(() => whenReady(fn, tries + 1), 100);
  }

  window.addEventListener("DOMContentLoaded", () => {
    // The creator's own Back button: goes back through dashboards first, then to the menu.
    document.addEventListener("click", (e) => {
      const b = e.target.closest && e.target.closest("#backBtn");
      if (!b) return;
      let stack = 0; try { stack = eval("navStack").length; } catch (_) {}
      if (!stack) { e.preventDefault(); e.stopImmediatePropagation(); toMenu(); }
    }, true);
    whenReady(() => {
      /* global backState */
      try {
        const orig = backState;
        backState = function () { orig(); const bb = document.getElementById("backBtn"); if (bb && bb.disabled) { bb.disabled = false; bb.title = "Back to the menu"; } };
        backState();
      } catch (_) {}
    });
    if (!VIEW) {
      const a = document.createElement("a");
      a.id = "bridgeBack";
      a.href = "/" + (PAGE ? "#page=" + enc(PAGE) : "");
      a.addEventListener("click", (e) => { e.preventDefault(); toMenu(); });
      a.textContent = "← Menu";
      a.title = "Back to the main menu. Save first: unsaved changes stay in this window's draft.";
      document.body.appendChild(a);
    }
    if (!PAGE) return;
    whenReady(async () => {
      let page = null;
      try { page = (await (await fetch(API + "pages/" + enc(PAGE), { cache: "no-store" })).json()).data; } catch (_) {}
      const name = (page && page.layout) || NAME || (page && page.title) || PAGE;
      /* global load, saved, renderPicker, openLive, status, autoOpened */
      try { autoOpened = true; } catch (_) {}
      const doc = saved[name];
      if (doc) load(doc);
      else load({ name, kind: "dashboard", version: 5, grid: 8, rows: 8, exactH: true, widgets: [] });
      try { renderPicker(); } catch (_) {}
      if (VIEW) {
        if (doc && doc.widgets && doc.widgets.length) openLive();
        return;
      }
      // remember which layout belongs to this page, so the menu can show it
      if (!page || page.layout !== name) {
        try { await send("PUT", API + "pages/" + enc(PAGE), { ...(page || {}), id: PAGE, title: (page && page.title) || NAME || name, layout: name, createdAt: (page && page.createdAt) || Date.now() }); } catch (_) {}
      }
      try { status(doc ? `Editing the page “${name}”. Save, then ← Menu to see it.` : `New page “${name}”. Add sections, save, then ← Menu to see it.`); } catch (_) {}
    });
  });
})();
