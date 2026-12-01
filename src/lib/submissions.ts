import { supabase } from "./supabase";
import { isHalifaxLocation } from "./validation";
import type { ExtractedParkingData } from "@/lib/parking-rules";

export async function uploadSignSubmission({
  imageBlob,
  latitude,
  longitude,
  deviceMetadata,
  extractedData,
}: {
  imageBlob: Blob;
  latitude: number;
  longitude: number;
  deviceMetadata: Record<string, string>;
  extractedData?: ExtractedParkingData;
}): Promise<void> {
  // Reject submissions outside Halifax/HRM bounds immediately
  if (!isHalifaxLocation(latitude, longitude)) {
    throw new Error("Location is outside the Halifax Regional Municipality area.");
  }

  const storagePath = `submissions/${Date.now()}-${crypto.randomUUID()}.jpg`;

  const { error: storageError } = await supabase.storage
    .from("parking-signs")
    .upload(storagePath, imageBlob, {
      contentType: "image/jpeg",
      upsert: false,
    });

  if (storageError) throw storageError;

  const { error: dbError } = await supabase.from("sign_submissions").insert({
    image_path: storagePath,
    latitude,
    longitude,
    device_metadata: deviceMetadata,
    // Supplied by the browser, so it is untrusted. Decision for beta (#53):
    // admin review stays the check, and the approve route validates the shape
    // before any rules are published. Admins can also have the server re-read
    // the photo (POST /api/admin/submissions/[id]/reanalyse). Long term the
    // server should store the extraction itself, as /api/can-i-park does.
    extracted_data: extractedData ?? null,
  });

  if (dbError) {
    await supabase.storage.from("parking-signs").remove([storagePath]).catch(() => {});
    throw dbError;
  }
}
