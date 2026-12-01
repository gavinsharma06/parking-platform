import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-route-guard";
import { enforceAiRateLimit } from "@/lib/ai-guard";
import { getAiLimits, isJpegBase64 } from "@/lib/ai-limits";
import { extractParkingData, geminiErrorResponse, isGeminiConfigured } from "@/lib/gemini";
import { createServiceRoleClient } from "@/lib/supabase-server";
import { buildPrompt, fetchFewShotExamples } from "@/lib/training-examples";
import type { ExtractedParkingData } from "@/lib/parking-rules";

// ─── Re-read a pending submission's photo on the server ───────────────────────
// Replaces the stored extracted_data with a fresh server-side extraction in
// the current rule format. Useful for submissions saved before the server did
// the extraction itself. Only pending submissions change.

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const unauthorized = await requireAdmin(request);
  if (unauthorized) return unauthorized;

  // Rate limit before any database, storage or AI work.
  const limited = await enforceAiRateLimit(request, "reanalyse");
  if (limited) return limited;

  if (!isGeminiConfigured()) {
    return NextResponse.json({ error: "GEMINI_API_KEY is not set." }, { status: 503 });
  }

  const { id } = await params;
  const supabase = createServiceRoleClient();

  const { data: submission, error: lookupError } = await supabase
    .from("sign_submissions")
    .select("status, image_path")
    .eq("id", id)
    .maybeSingle();

  if (lookupError) {
    console.error(`[admin/reanalyse] Could not load ${id}`, lookupError.code);
    return NextResponse.json({ error: "Could not load this submission." }, { status: 500 });
  }
  if (!submission) {
    return NextResponse.json({ error: "Submission not found." }, { status: 404 });
  }
  if (submission.status !== "pending_review") {
    return NextResponse.json({ error: "Only pending submissions can be re-analysed." }, { status: 409 });
  }

  const { data: photo, error: downloadError } = await supabase.storage
    .from("parking-signs")
    .download(submission.image_path);

  if (downloadError || !photo) {
    console.error(`[admin/reanalyse] Could not download the photo for ${id}`);
    return NextResponse.json({ error: "The photo for this submission could not be loaded." }, { status: 502 });
  }
  if (photo.size > getAiLimits().maxImageBytes) {
    return NextResponse.json({ error: "The photo is too large to re-analyse." }, { status: 413 });
  }

  const imageBase64 = Buffer.from(await photo.arrayBuffer()).toString("base64");
  if (!isJpegBase64(imageBase64)) {
    return NextResponse.json({ error: "The photo is not a JPEG and cannot be re-analysed." }, { status: 422 });
  }

  let extracted: ExtractedParkingData;
  try {
    const examples = await fetchFewShotExamples(5);
    extracted = await extractParkingData(imageBase64, buildPrompt(examples));
  } catch (err) {
    const { status, body } = geminiErrorResponse(err);
    return NextResponse.json(body, { status });
  }

  // The status filter keeps a submission reviewed in the meantime untouched.
  const { data: updated, error: updateError } = await supabase
    .from("sign_submissions")
    .update({ extracted_data: extracted })
    .eq("id", id)
    .eq("status", "pending_review")
    .select("id");

  if (updateError) {
    console.error(`[admin/reanalyse] Could not save ${id}`, updateError.code);
    return NextResponse.json({ error: "Could not save the new extraction." }, { status: 500 });
  }
  if (!updated || updated.length === 0) {
    return NextResponse.json({ error: "This submission was reviewed before the new extraction was saved." }, { status: 409 });
  }

  return NextResponse.json({ ok: true, extracted_data: extracted });
}
