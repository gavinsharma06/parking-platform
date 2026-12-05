import { NextRequest, NextResponse } from "next/server";
import { extractParkingData, geminiErrorResponse, isGeminiConfigured } from "@/lib/gemini";
import { generateAnswer } from "@/lib/parking-answer";
import { buildPrompt, fetchFewShotExamples } from "@/lib/training-examples";
import { isHalifaxLocation, OUTSIDE_SERVICE_AREA_MESSAGE } from "@/lib/validation";
import { enforceAiRateLimit, enforcePublicAiBudget, readImageRequest } from "@/lib/ai-guard";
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

  // ── Location is optional, but if sent it must be inside the service area ───
  // Checked before the AI call so an out-of-area request costs nothing.
  const location = readCoordinates(payload.body);
  if (!location && ("latitude" in payload.body || "longitude" in payload.body)) {
    return NextResponse.json({ error: "Send both latitude and longitude as valid coordinates." }, { status: 400 });
  }
  if (location && !isHalifaxLocation(location.latitude, location.longitude)) {
    return NextResponse.json({ error: OUTSIDE_SERVICE_AREA_MESSAGE }, { status: 422 });
  }

  const overBudget = await enforcePublicAiBudget(req);
  if (overBudget) return overBudget;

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
  // Only when a location was sent. Non-fatal: the user still gets their answer
  // when the save fails.
  if (location) {
    await saveSignSubmission({
      imageBase64: base64Data,
      ...location,
      deviceMetadata: { source: "quick_check", capturedAt: new Date().toISOString() },
      extracted: parsed,
    });
  }

  return NextResponse.json({ answer, can_park, rules: parsed.rules, confidence: parsed.confidence });
}
