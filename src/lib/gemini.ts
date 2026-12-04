import { GoogleGenAI, ThinkingLevel } from "@google/genai";

import { parseExtractedParkingData } from "./parking-rules";
import type { ExtractedParkingData } from "./parking-rules";

// ─── Gemini configuration ─────────────────────────────────────────────────────
// The only place a model name appears. Every setting has a default and an env
// override, so the model can be changed in Vercel without a code change when
// Google retires or renames one.

const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";

/** Structured extraction needs little reasoning; low keeps latency and cost down. */
const DEFAULT_THINKING_LEVEL = ThinkingLevel.LOW;

const DEFAULT_TIMEOUT_MS = 30_000;

const THINKING_LEVELS: Record<string, ThinkingLevel> = {
  minimal: ThinkingLevel.MINIMAL,
  low:     ThinkingLevel.LOW,
  medium:  ThinkingLevel.MEDIUM,
  high:    ThinkingLevel.HIGH,
};

export type GeminiConfig = {
  model: string;
  thinkingLevel: ThinkingLevel;
  timeoutMs: number;
};

export function getGeminiConfig(): GeminiConfig {
  const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;

  const level = process.env.GEMINI_THINKING_LEVEL?.trim().toLowerCase();
  const thinkingLevel = (level && THINKING_LEVELS[level]) || DEFAULT_THINKING_LEVEL;

  const timeout = Number(process.env.GEMINI_TIMEOUT_MS?.trim());
  const timeoutMs = Number.isInteger(timeout) && timeout > 0 ? timeout : DEFAULT_TIMEOUT_MS;

  return { model, thinkingLevel, timeoutMs };
}

// ─── Client ───────────────────────────────────────────────────────────────────

export class GeminiNotConfiguredError extends Error {
  constructor() {
    super("GEMINI_API_KEY is not set. Add it to .env.");
    this.name = "GeminiNotConfiguredError";
  }
}

export function isGeminiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY?.trim());
}

let cachedClient: { key: string; client: GoogleGenAI } | null = null;

/**
 * Returns a shared client, created on first use so the module can be imported
 * at build time without the key. Throws GeminiNotConfiguredError if it is missing.
 */
export function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) throw new GeminiNotConfiguredError();

  const { timeoutMs } = getGeminiConfig();
  const key = `${apiKey}|${timeoutMs}`;

  if (!cachedClient || cachedClient.key !== key) {
    cachedClient = {
      key,
      client: new GoogleGenAI({ apiKey, httpOptions: { timeout: timeoutMs } }),
    };
  }

  return cachedClient.client;
}

// ─── Sign extraction ──────────────────────────────────────────────────────────

export const SIGN_IMAGE_MIME_TYPE = "image/jpeg";

/** The model call itself failed (network, quota, retired model, timeout). */
export class GeminiRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "GeminiRequestError";
  }
}

/** The model answered, but not with the JSON structure the prompt asks for. */
export class GeminiResponseError extends Error {
  constructor(public readonly raw: string) {
    super("Gemini returned unparseable JSON");
    this.name = "GeminiResponseError";
  }
}

/** Parses the model's text into parking data. Throws GeminiResponseError if it cannot. */
export function parseSignResponse(text: string): ExtractedParkingData {
  const raw = text.trim();
  // Strip accidental markdown fences if the model ignores the instruction
  const clean = raw.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");

  let parsed: unknown;
  try {
    parsed = JSON.parse(clean);
  } catch {
    throw new GeminiResponseError(raw);
  }

  const data = parseExtractedParkingData(parsed);
  if (!data) throw new GeminiResponseError(raw);
  return data;
}

/**
 * Sends a sign photo and prompt to the configured model and returns the
 * extracted rules.
 *
 * Throws GeminiNotConfiguredError, GeminiRequestError or GeminiResponseError.
 */
export async function extractParkingData(
  imageBase64: string,
  prompt: string,
): Promise<ExtractedParkingData> {
  const client = getGeminiClient();
  const { model, thinkingLevel } = getGeminiConfig();

  let text: string;
  try {
    const result = await client.models.generateContent({
      model,
      contents: [
        { inlineData: { mimeType: SIGN_IMAGE_MIME_TYPE, data: imageBase64 } },
        { text: prompt },
      ],
      // JSON mode: the model answers with a JSON document, not prose or a
      // fenced block. The shape is still checked by parseSignResponse.
      config: { thinkingConfig: { thinkingLevel }, responseMimeType: "application/json" },
    });
    text = result.text ?? "";
  } catch (err) {
    throw new GeminiRequestError(err instanceof Error ? err.message : String(err));
  }

  return parseSignResponse(text);
}

export const SIGN_READER_UNAVAILABLE = "Sign reading is not available right now. Please try again later.";

/**
 * HTTP status and JSON body a route should return for an extraction failure.
 *
 * The body is safe to show to anyone. The provider's own error text (model
 * names, quota and key details) is logged here and never sent to the browser,
 * and the model's raw answer is not logged because it can contain sign text.
 */
export function geminiErrorResponse(err: unknown): {
  status: number;
  body: { error: string };
} {
  if (err instanceof GeminiNotConfiguredError) {
    console.error("[gemini] GEMINI_API_KEY is not set.");
    return { status: 503, body: { error: SIGN_READER_UNAVAILABLE } };
  }
  if (err instanceof GeminiResponseError) {
    console.error("[gemini] The model's answer was not valid parking data.");
    return { status: 502, body: { error: "We could not read this sign. Try again with a clearer, closer photo." } };
  }
  console.error("[gemini] Request failed:", err instanceof Error ? err.message : String(err));
  return { status: 502, body: { error: SIGN_READER_UNAVAILABLE } };
}
