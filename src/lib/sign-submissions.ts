import { createServiceRoleClient } from "@/lib/supabase-server";
import type { ExtractedParkingData } from "@/lib/parking-rules";

// ─── Server-side writer for sign_submissions ──────────────────────────────────
// Server only: uses the service role, which bypasses row level security. The
// public key can no longer insert submissions or upload photos, so every row
// and photo comes through here.

const SIGN_PHOTO_BUCKET = "parking-signs";

export type Coordinates = { latitude: number; longitude: number };

/** Reads `latitude` and `longitude` from an untrusted JSON body. */
export function readCoordinates(body: Record<string, unknown>): Coordinates | null {
  const { latitude, longitude } = body;
  if (typeof latitude !== "number" || !Number.isFinite(latitude)) return null;
  if (typeof longitude !== "number" || !Number.isFinite(longitude)) return null;
  if (latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;
  return { latitude, longitude };
}

/** Largest GPS accuracy radius worth storing; anything above is not a real reading. */
const MAX_GPS_ACCURACY_METRES = 100_000;

/**
 * Reads the optional `accuracy` (metres) a browser reports with its location.
 * Returns it rounded to one decimal place, or null when absent or not sane.
 */
export function readGpsAccuracy(body: Record<string, unknown>): number | null {
  const { accuracy } = body;
  if (typeof accuracy !== "number" || !Number.isFinite(accuracy)) return null;
  if (accuracy < 0 || accuracy > MAX_GPS_ACCURACY_METRES) return null;
  return Math.round(accuracy * 10) / 10;
}

export type SaveSubmissionResult = { ok: true } | { ok: false; reason: string };

/**
 * Uploads the photo to the private bucket and inserts the pending submission.
 *
 * `extracted` must be the server's own reading of this photo (or null when the
 * sign could not be read). Never pass rules that came from the request.
 * Callers check the location with `isHalifaxLocation` first.
 *
 * Never throws. `reason` is safe to log: it holds no sign text.
 */
export async function saveSignSubmission({
  imageBase64,
  latitude,
  longitude,
  deviceMetadata,
  extracted,
}: Coordinates & {
  imageBase64: string;
  deviceMetadata: Record<string, string | number>;
  extracted: ExtractedParkingData | null;
}): Promise<SaveSubmissionResult> {
  try {
    const supabase = createServiceRoleClient();
    const storagePath = `submissions/${Date.now()}-${crypto.randomUUID()}.jpg`;

    const { error: storageError } = await supabase.storage
      .from(SIGN_PHOTO_BUCKET)
      .upload(storagePath, Buffer.from(imageBase64, "base64"), {
        contentType: "image/jpeg",
        upsert: false,
      });

    if (storageError) return { ok: false, reason: `photo upload failed: ${storageError.message}` };

    const { error: dbError } = await supabase.from("sign_submissions").insert({
      image_path:      storagePath,
      latitude,
      longitude,
      device_metadata: deviceMetadata,
      extracted_data:  extracted,
    });

    if (dbError) {
      // Do not leave a photo behind that no submission points to.
      await supabase.storage.from(SIGN_PHOTO_BUCKET).remove([storagePath]).catch(() => {});
      return { ok: false, reason: `insert failed: ${dbError.code}` };
    }

    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) };
  }
}
