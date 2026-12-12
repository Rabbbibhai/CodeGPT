import {
  ProviderError,
  httpError,
  readSse,
  type ProviderEvent,
  type ProviderRequest,
  type Usage,
} from "./types";

/* eslint-disable @typescript-eslint/no-explicit-any */

export async function* streamGemini(req: ProviderRequest): AsyncGenerator<ProviderEvent> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new ProviderError("gemini", "auth", "GEMINI_API_KEY is not configured");

  const system = req.messages
    .filter((m) => m.role === "system")
    .map((m) => m.content)
    .join("\n\n");
  const contents = req.messages
    .filter((m) => m.role !== "system")
    .map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));

  let res: Response;
  try {
    res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(req.model)}:streamGenerateContent?alt=sse`,
      {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({
          ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
          contents,
        }),
        signal: req.signal,
      },
    );
  } catch (e) {
    if (req.signal?.aborted) throw e;
    throw new ProviderError("gemini", "temporary", "Could not reach Gemini");
  }
  if (!res.ok) throw await httpError("gemini", res);

  let usage: Usage | undefined;
  for await (const data of readSse(res)) {
    let json: any;
    try {
      json = JSON.parse(data);
    } catch {
      continue;
    }
    const parts: any[] = json?.candidates?.[0]?.content?.parts ?? [];
    for (const p of parts) {
      if (typeof p?.text === "string" && p.text && !p.thought) yield { type: "delta", text: p.text };
    }
    const u = json?.usageMetadata;
    if (u) usage = { tokensIn: u.promptTokenCount ?? 0, tokensOut: u.candidatesTokenCount ?? 0 };
  }
  if (usage) yield { type: "usage", usage };
}

/** Groq exposes an OpenAI-compatible API. Used for openai/gpt-oss-120b. */
export async function* streamGroq(req: ProviderRequest): AsyncGenerator<ProviderEvent> {
  const key = process.env.GROQ_API_KEY;
  if (!key) throw new ProviderError("groq", "auth", "GROQ_API_KEY is not configured");

  const body: Record<string, unknown> = { model: req.model, messages: req.messages, stream: true };
  // Keep reasoning short on gpt-oss models to save free-tier tokens and latency.
  if (req.model.startsWith("openai/gpt-oss")) body.reasoning_effort = "low";

  let res: Response;
  try {
    res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
      body: JSON.stringify(body),
      signal: req.signal,
    });
  } catch (e) {
    if (req.signal?.aborted) throw e;
    throw new ProviderError("groq", "temporary", "Could not reach Groq");
  }
  if (!res.ok) throw await httpError("groq", res);

  let usage: Usage | undefined;
  for await (const data of readSse(res)) {
    if (data === "[DONE]") break;
    let json: any;
    try {
      json = JSON.parse(data);
    } catch {
      continue;
    }
    const text = json?.choices?.[0]?.delta?.content;
    if (typeof text === "string" && text) yield { type: "delta", text };
    const u = json?.x_groq?.usage ?? json?.usage;
    if (u) usage = { tokensIn: u.prompt_tokens ?? 0, tokensOut: u.completion_tokens ?? 0 };
  }
  if (usage) yield { type: "usage", usage };
}
