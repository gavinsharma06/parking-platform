import { isHalifaxLocation, OUTSIDE_SERVICE_AREA_MESSAGE } from "./validation";
import { parseExtractedParkingData } from "@/lib/parking-rules";
import type { ExtractedParkingData } from "@/lib/parking-rules";

// ─── Browser side of the manual submit flow ───────────────────────────────────
// The browser sends the photo, coordinates and GPS accuracy only. `/api/submit-sign` reads
// the sign, stores the photo and creates the pending submission.

/** A failure with a message that can be shown to the person submitting. */
export class SubmissionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SubmissionError";
  }
}

/**
 * Submits a captured sign photo. Returns the rules the server read from it and
 * stored, or null when the photo was saved but the sign could not be read.
 *
 * Throws SubmissionError when the server refuses the submission. A network
 * failure surfaces as the error `fetch` throws.
 */
export async function submitSign({
  imageBase64,
  latitude,
  longitude,
  accuracy = null,
}: {
  imageBase64: string;
  latitude: number;
  longitude: number;
  /** GPS accuracy radius in metres, when the device reported one. */
  accuracy?: number | null;
}): Promise<ExtractedParkingData | null> {
  // The server checks this too; checking here saves the upload.
  if (!isHalifaxLocation(latitude, longitude)) {
    throw new SubmissionError(OUTSIDE_SERVICE_AREA_MESSAGE);
  }

  const res = await fetch("/api/submit-sign", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      image: imageBase64,
      latitude,
      longitude,
      ...(accuracy !== null ? { accuracy } : {}),
    }),
  });

  const data: { error?: unknown; extracted_data?: unknown } | null = await res.json().catch(() => null);

  if (!res.ok) {
    throw new SubmissionError(
      typeof data?.error === "string" ? data.error : "Upload failed. Please try again.",
    );
  }

  return parseExtractedParkingData(data?.extracted_data);
}
