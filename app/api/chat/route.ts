import { type NextRequest } from "next/server";
import { streamRagResponse, type ChatMessage } from "@/lib/rag";
import {
  MAX_BODY_BYTES,
  MAX_HISTORY_CHARS,
  MAX_HISTORY_ITEMS,
  MAX_MESSAGE_CHARS,
  clientKey,
  isSameOrigin,
  jsonError,
  softRateLimit,
} from "@/lib/chat-guard";

export const runtime = "nodejs";
export const maxDuration = 30;

const BUSY = "The demo is busy right now. Please try again in a moment.";

function cleanHistory(raw: unknown): ChatMessage[] {
  if (!Array.isArray(raw)) return [];
  const out: ChatMessage[] = [];
  for (const item of raw.slice(-MAX_HISTORY_ITEMS)) {
    const m = item as { role?: unknown; content?: unknown };
    if ((m?.role !== "user" && m?.role !== "assistant") || typeof m.content !== "string") continue;
    const content = m.content.trim().slice(0, MAX_HISTORY_CHARS);
    if (content) out.push({ role: m.role, content });
  }
  return out;
}

export async function POST(req: NextRequest) {
  if (!isSameOrigin(req)) return jsonError("Requests must come from this site.", 403);

  const wait = softRateLimit(clientKey(req));
  if (wait > 0) {
    return jsonError("Too many messages. Please wait a minute and try again.", 429, {
      "Retry-After": String(wait),
    });
  }

  if (!process.env.GEMINI_API_KEY) return jsonError("The demo is not available right now.", 503);

  const length = Number(req.headers.get("content-length") ?? 0);
  if (length > MAX_BODY_BYTES) return jsonError("That message is too large.", 413);

  let body: { message?: unknown; history?: unknown };
  try {
    const text = await req.text();
    if (text.length > MAX_BODY_BYTES) return jsonError("That message is too large.", 413);
    body = JSON.parse(text);
  } catch {
    return jsonError("Invalid request.", 400);
  }

  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!message) return jsonError("Please type a message.", 400);
  if (message.length > MAX_MESSAGE_CHARS) {
    return jsonError(`Please keep messages under ${MAX_MESSAGE_CHARS} characters.`, 400);
  }

  try {
    const result = await streamRagResponse(message, cleanHistory(body.history));
    return result.toTextStreamResponse();
  } catch (err) {
    const detail = err instanceof Error ? err.message.toLowerCase() : "";
    if (detail.includes("429") || detail.includes("quota") || detail.includes("rate")) {
      return jsonError(BUSY, 429, { "Retry-After": "30" });
    }
    console.error("chat route failed");
    return jsonError("Something went wrong. Please try again.", 500);
  }
}
