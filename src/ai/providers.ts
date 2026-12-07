// The AI Assistant's "plugs". Each provider takes the same chat and streams text back.
// - local:  any OpenAI-style server on this computer. LM Studio (http://localhost:1234/v1) and
//           Ollama (http://localhost:11434/v1) both work. Nothing leaves the laptop.
// - claude: Anthropic's API. Needs internet and an API key; off unless you choose it.
// Adding a provider = one more function with the same shape.
import Anthropic from "@anthropic-ai/sdk";

export type ChatMsg = { role: "user" | "assistant"; content: string };
export type StreamArgs = { system: string; messages: ChatMsg[]; signal: AbortSignal; onText: (t: string) => void };

export interface AiSettings {
  enabled: boolean;
  provider: "local" | "claude";
  baseUrl: string; // local server address, ending in /v1
  model: string; // local model id; empty = whatever is loaded first
  claudeModel: string;
  claudeKey: string;
}
export const AI_DEFAULTS: AiSettings = {
  enabled: false,
  provider: "local",
  baseUrl: "http://localhost:1234/v1",
  model: "",
  claudeModel: "claude-opus-5-5",
  claudeKey: "",
};
export const CLAUDE_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];

const trimSlash = (u: string) => u.replace(/\/+$/, "");

/** Models the local server has (LM Studio lists downloaded ones; the loaded one answers). */
export async function localModels(s: AiSettings, signal?: AbortSignal): Promise<string[]> {
  const r = await fetch(trimSlash(s.baseUrl) + "/models", { signal: signal ?? AbortSignal.timeout(4000) });
  if (!r.ok) throw new Error(`The local server answered ${r.status}`);
  const j = (await r.json()) as { data?: { id: string }[] };
  return (j.data ?? []).map((m) => m.id).filter((id) => !/embed/i.test(id));
}

export async function streamLocal(s: AiSettings, a: StreamArgs): Promise<void> {
  let model = s.model;
  if (!model) model = (await localModels(s, a.signal))[0] ?? "";
  if (!model) throw new Error("No model is loaded in LM Studio yet. Load one (for example Qwen3 8B) and try again.");
  const r = await fetch(trimSlash(s.baseUrl) + "/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model, stream: true, messages: [{ role: "system", content: a.system }, ...a.messages] }),
    signal: a.signal,
  });
  if (!r.ok || !r.body) throw new Error(`The local server answered ${r.status}: ${(await r.text().catch(() => "")).slice(0, 200)}`);
  // Server-sent events: lines of "data: {json}", ending with "data: [DONE]".
  const dec = new TextDecoder();
  let buf = "";
  for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
    buf += dec.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data === "[DONE]") return;
      try {
        const t = JSON.parse(data)?.choices?.[0]?.delta?.content;
        if (t) a.onText(t);
      } catch {
        /* a partial line; the next chunk completes it */
      }
    }
  }
}

export async function streamClaude(s: AiSettings, a: StreamArgs): Promise<void> {
  if (!s.claudeKey) throw new Error("Add your Anthropic API key in the assistant's settings first.");
  const client = new Anthropic({ apiKey: s.claudeKey });
  const model = s.claudeModel || AI_DEFAULTS.claudeModel;
  // If Claude declines a request for safety reasons, "fallbacks: default" lets the API finish it on another
  // Claude model instead of stopping (Haiku has no fallback).
  const fallback = /haiku/.test(model) ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const };
  const stream = client.beta.messages.stream(
    {
      model,
      max_tokens: 16000,
      system: a.system,
      messages: a.messages,
      output_config: { effort: "low" }, // a chat partner, not a long job
      ...fallback,
    },
    { signal: a.signal },
  );
  stream.on("text", (t) => a.onText(t));
  const msg = await stream.finalMessage();
  if (msg.stop_reason === "refusal") a.onText("\n\n(Claude declined to answer this one.)");
  if (msg.stop_reason === "max_tokens") a.onText("\n\n(The answer was cut off at its length limit.)");
}
