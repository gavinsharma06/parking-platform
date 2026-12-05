import { NextRequest, NextResponse } from "next/server";
import { enforceAiRateLimit, enforcePublicAiBudget, readImageRequest } from "@/lib/ai-guard";
import { extractParkingData, isGeminiConfigured } from "@/lib/gemini";
import { readCoordinates, readGpsAccuracy, saveSignSubmission } from "@/lib/sign-submissions";
import { buildPrompt, fetchFewShotExamples } from "@/lib/training-examples";
import { isHalifaxLocation, OUTSIDE_SERVICE_AREA_MESSAGE } from "@/lib/validation";
import type { ExtractedParkingData } from "@/lib/parking-rules";

// ─── Manual sign submission ───────────────────────────────────────────────────
// The browser sends only the photo and where it was taken. The server reads the
// sign, stores the photo and creates the pending submission, so the rules an
// admin reviews always come from this photo. An optional `accuracy` in metres
// is stored with the location. Anything else in the body, such as an
// `extracted_data` field, is ignored.

const MAX_USER_AGENT_LENGTH = 300;

export async function POST(req: NextRequest) {
  // ── Rate limiting (before the body is read or any AI call is made) ─────────
  const limited = await enforceAiRateLimit(req, "submit-sign");
  if (limited) return limited;

  // ── Parse request body (size-capped; data URI prefix stripped) ─────────────
  const payload = await readImageRequest(req);
  if (!payload.ok) return payload.response;

  // ── Location (checked before the AI call so a bad one never costs one) ─────
  const location = readCoordinates(payload.body);
  if (!location) {
    return NextResponse.json(
      { error: "Body must include numeric `latitude` and `longitude` fields." },
      { status: 400 },
    );
  }
  if (!isHalifaxLocation(location.latitude, location.longitude)) {
    return NextResponse.json({ error: OUTSIDE_SERVICE_AREA_MESSAGE }, { status: 422 });
  }

  // ── Read the sign ──────────────────────────────────────────────────────────
  // A failed reading does not block the submission: the photo still goes to
  // review without rules, as it did when the browser ran this step.
  let extracted: ExtractedParkingData | null = null;
  if (isGeminiConfigured()) {
    const overBudget = await enforcePublicAiBudget(req);
    if (overBudget) return overBudget;

    try {
      const examples = await fetchFewShotExamples(5);
      extracted = await extractParkingData(payload.imageBase64, buildPrompt(examples));
    } catch (err) {
      // Log the error type only; the message can contain sign text.
      console.error("[submit-sign] Could not read the sign:", err instanceof Error ? err.name : "unknown error");
    }
  } else {
    console.error("[submit-sign] GEMINI_API_KEY is not set. Saving the submission without rules.");
  }

  // ── Store the photo and the pending submission ─────────────────────────────
  const gpsAccuracy = readGpsAccuracy(payload.body);
  const saved = await saveSignSubmission({
    imageBase64: payload.imageBase64,
    ...location,
    deviceMetadata: {
      source:     "manual_submit",
      userAgent:  (req.headers.get("user-agent") ?? "").slice(0, MAX_USER_AGENT_LENGTH),
      capturedAt: new Date().toISOString(),
      ...(gpsAccuracy !== null ? { gpsAccuracyMetres: gpsAccuracy } : {}),
    },
    extracted,
  });

  if (!saved.ok) {
    console.error("[submit-sign] Could not save the submission:", saved.reason);
    return NextResponse.json(
      { error: "Could not save your submission. Please try again." },
      { status: 500 },
    );
  }

  return NextResponse.json({ ok: true, extracted_data: extracted });
}
