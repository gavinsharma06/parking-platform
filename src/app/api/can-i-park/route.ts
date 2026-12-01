import { NextRequest, NextResponse } from "next/server";
import { extractParkingData, geminiErrorResponse, isGeminiConfigured } from "@/lib/gemini";
import { generateAnswer } from "@/lib/parking-answer";
import { buildPrompt, fetchFewShotExamples } from "@/lib/training-examples";
import { isHalifaxLocation } from "@/lib/validation";
import { enforceAiRateLimit, readImageRequest } from "@/lib/ai-guard";
import { readCoordinates, saveSignSubmission } from "@/lib/sign-submissions";
import type { ExtractedParkingData } from "@/lib/parking-rules";

export async function POST(req: NextRequest) {
  // ── Rate limiting (before the body is read or any AI call is made) ─────────
  const limited = await enforceAiRateLimit(req, "can-i-park");
  if (limited) return limited;

  if (!isGeminiConfigured()) {
    return NextResponse.json({ error: "GEMINI_API_KEY is not set." }, { status: 503 });
  }

  // ── Parse request body (size-capped; data URI prefix stripped) ─────────────
  const payload = await readImageRequest(req);
  if (!payload.ok) return payload.response;

  const base64Data = payload.imageBase64;
  const location = readCoordinates(payload.body);

  let parsed: ExtractedParkingData;
  try {
    const examples = await fetchFewShotExamples(5);
    parsed = await extractParkingData(base64Data, buildPrompt(examples));
  } catch (err) {
    const { status, body } = geminiErrorResponse(err);
    return NextResponse.json(body, { status });
  }

  // ── Plain-language answer ──────────────────────────────────────────────────
  const { answer, can_park } = generateAnswer(parsed.rules, new Date());

  // ── Save to sign_submissions (same pipeline as manual submit) ──────────────
  // Only if we have a valid Halifax location. Non-fatal: the user still gets
  // their answer when the save fails.
  if (location && isHalifaxLocation(location.latitude, location.longitude)) {
    await saveSignSubmission({
      imageBase64: base64Data,
      ...location,
      deviceMetadata: { source: "quick_check", capturedAt: new Date().toISOString() },
      extracted: parsed,
    });
  }

  return NextResponse.json({ answer, can_park, rules: parsed.rules, confidence: parsed.confidence });
}
