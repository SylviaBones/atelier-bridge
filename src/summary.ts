// Plain-text summaries of what the app holds. Used for two things:
// - the "Shared with Claude" folder (summary.md), and
// - the AI Assistant, when you share a dashboard with it.
// They describe; they never change anything.

type Block = Record<string, any>;
type Section = { name?: string; span?: number; tabs?: string[]; blocks?: Block[]; note?: { text?: string } | null };
export type Layout = { name?: string; theme?: string; project?: string; workOn?: string; widgets?: Section[]; updatedAt?: string };

const clip = (s: unknown, n = 160) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
};

/** What one block shows, in a few words. */
function blockLine(b: Block): string {
  const bits: string[] = [b.kind || "block"];
  if (b.name) bits.push(`"${clip(b.name, 40)}"`);
  if (b.text) bits.push(clip(b.text, 120));
  if (Array.isArray(b.items) && b.items.length) {
    const items = b.items.map((i: any) => (typeof i === "string" ? i : i?.title ?? i?.value ?? "")).filter(Boolean);
    bits.push(`[${items.slice(0, 8).map((i: string) => clip(i, 50)).join(" | ")}${items.length > 8 ? ` | +${items.length - 8} more` : ""}]`);
  }
  if (b.value != null && b.max != null) bits.push(`${b.value}/${b.max}`);
  if (b.note) bits.push(`(${clip(b.note, 60)})`);
  const src = b.source;
  if (src && (src.from || src.what)) {
    const also = Array.isArray(src.also) ? src.also.map((a: any) => `${a.from ?? ""}.${a.what ?? ""}`).join(", ") : "";
    bits.push(`← ${src.from ?? "?"}${src.what ? "." + src.what : ""}${also ? ` (+ ${also})` : ""}${src.ready ? ` [${src.ready}]` : ""}`);
  }
  if (b.go) bits.push(`→ ${b.go}`);
  return bits.join(" · ");
}

/** One dashboard as Markdown: sections, their blocks, and where each block's data comes from. */
export function summarizeLayout(L: Layout, maxChars = 12000): string {
  const out: string[] = [`## ${L.name ?? "Untitled"}`];
  const meta = [L.theme && `theme ${L.theme}`, L.project && `project ${L.project}`, L.workOn && `working on ${L.workOn}`].filter(Boolean);
  if (meta.length) out.push(meta.join(" · "));
  const ws = L.widgets ?? [];
  if (!ws.length) out.push("(empty: no sections yet)");
  ws.forEach((w, i) => {
    out.push(`\n### ${i + 1}. ${w.name || "Section"}${w.span ? ` (width ${w.span})` : ""}${w.tabs?.length ? ` · tabs: ${w.tabs.join(", ")}` : ""}`);
    if (w.note?.text) out.push(`Note: ${clip(w.note.text, 300)}`);
    for (const b of w.blocks ?? []) out.push(`- ${blockLine(b)}`);
  });
  let s = out.join("\n");
  if (s.length > maxChars) s = s.slice(0, maxChars) + "\n…(cut short)";
  return s;
}

/** Everything at a glance, for summary.md in the shared folder. */
export function summarizeAll(input: {
  menu: { name: string; items: { title: string; id: string }[] }[] | null;
  pages: { id: string; data: any }[];
  layouts: { id: string; data: any }[];
  themes: { id: string; data: any }[];
  tokens: { id: string; data: any }[];
  assets: { id: string; name?: string; type?: string; size?: number }[];
  log: string[];
  at: Date;
}): string {
  const { menu, pages, layouts, themes, tokens, assets, log, at } = input;
  const lines: string[] = [
    "# Atelier Bridge snapshot",
    `Written ${at.toISOString()} by the app because "Share with Claude" is on. Turning it off empties this folder.`,
    "",
    "## Menu and pages",
  ];
  const pageOf = Object.fromEntries(pages.map((p) => [p.id, p.data]));
  const layoutNames = new Set(layouts.map((l) => l.data?.name));
  for (const g of menu ?? []) {
    lines.push(`- **${g.name}**: ` + g.items.map((it) => {
      const p = pageOf[it.id];
      return p?.layout ? `${it.title} (page → "${p.layout}"${layoutNames.has(p.layout) ? "" : ", layout missing"})` : it.title;
    }).join(", "));
  }
  if (!menu) lines.push("(the menu hasn't been edited, so it's the default from the Concept Layout)");
  lines.push("", `## Dashboards (${layouts.length})`);
  for (const l of layouts) {
    const d = l.data ?? {};
    const blocks = (d.widgets ?? []).flatMap((w: any) => w.blocks ?? []);
    const wired = blocks.filter((b: any) => b.source?.on || b.source?.from).length;
    lines.push(`- ${d.name ?? l.id}: ${(d.widgets ?? []).length} sections, ${blocks.length} blocks, ${wired} connected · theme ${d.theme ?? "default"}`);
  }
  lines.push("", `## Themes (${themes.length})`, ...themes.map((t) => `- ${t.data?.label ?? t.id} (${t.id})`));
  lines.push("", `## Tokens (${tokens.length})`, ...tokens.map((t) => `- {${t.data?.name ?? t.id}} ← ${t.data?.from ?? "?"}.${t.data?.what ?? "?"}${t.data?.fmt ? ` as ${t.data.fmt}` : ""}`));
  lines.push("", `## Pictures and fonts (${assets.length}, listed only, not copied)`, ...assets.map((a) => `- ${a.name || a.id} · ${a.type ?? "?"} · ${Math.round((a.size ?? 0) / 1024)} KB`));
  lines.push("", "## Recent log", ...(log.length ? log.map((l) => `    ${l}`) : ["(nothing yet)"]));
  lines.push("", "Each dashboard is described in full in the dashboards/ folder, and store/ holds the raw files.");
  return lines.join("\n");
}
