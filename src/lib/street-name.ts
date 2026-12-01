import type { SupabaseClient } from "@supabase/supabase-js";

// ─── Street name for a parking spot ───────────────────────────────────────────
// Looked up once when a submission is approved and stored on the spot, so the
// map never has to call Mapbox when someone taps a spot.

const LOOKUP_TIMEOUT_MS = 3_000;
const MAX_STREET_NAME_LENGTH = 120;

/**
 * Token for server-side Mapbox calls. A public token restricted to the site's
 * URLs is refused when called from a server, so MAPBOX_SERVER_TOKEN can hold an
 * unrestricted one. It falls back to the public map token.
 */
function getMapboxToken(): string | null {
  return process.env.MAPBOX_SERVER_TOKEN?.trim() || process.env.NEXT_PUBLIC_MAPBOX_TOKEN?.trim() || null;
}

/**
 * Street the coordinates are on, without the house number, or null when
 * Mapbox has no address there or cannot be reached. Never throws.
 */
export async function reverseGeocodeStreet(latitude: number, longitude: number): Promise<string | null> {
  const token = getMapboxToken();
  if (!token || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;

  try {
    const res = await fetch(
      `https://api.mapbox.com/geocoding/v5/mapbox.places/${longitude},${latitude}.json` +
        `?types=address&limit=1&access_token=${encodeURIComponent(token)}`,
      { signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS) },
    );
    if (!res.ok) {
      // Status only: the request URL carries the token.
      console.error("[street-name] Mapbox lookup failed with status", res.status);
      return null;
    }

    const data: unknown = await res.json();
    const feature = (data as { features?: unknown[] } | null)?.features?.[0] as
      | { text?: unknown; place_name?: unknown }
      | undefined;

    // For an address result `text` is the street and `place_name` starts with
    // the house number, so prefer `text`.
    const street =
      typeof feature?.text === "string" && feature.text.trim()
        ? feature.text
        : typeof feature?.place_name === "string"
          ? feature.place_name.split(",")[0].replace(/^\d+[A-Za-z]?\s+/, "")
          : "";

    return street.trim().slice(0, MAX_STREET_NAME_LENGTH) || null;
  } catch {
    console.error("[street-name] Mapbox lookup could not be completed");
    return null;
  }
}

/**
 * Gives the spot a street name if it has none. A spot that already has one,
 * for example an imported spot or one an admin named, is left alone.
 *
 * Never throws and never blocks an approval: on any failure the name stays
 * empty and an admin can still type one in the spot editor.
 */
export async function fillStreetName(supabase: SupabaseClient, spotId: string): Promise<void> {
  if (!getMapboxToken()) return;

  try {
    const { data: spot, error } = await supabase
      .from("parking_spots")
      .select("latitude, longitude, street_name")
      .eq("id", spotId)
      .maybeSingle();

    if (error || !spot || spot.street_name) return;

    const street = await reverseGeocodeStreet(spot.latitude, spot.longitude);
    if (!street) return;

    // The null filter keeps a name that was set while the lookup was running.
    const { error: updateError } = await supabase
      .from("parking_spots")
      .update({ street_name: street })
      .eq("id", spotId)
      .is("street_name", null);

    if (updateError) console.error(`[street-name] Could not save the street name for ${spotId}`, updateError.code);
  } catch {
    console.error(`[street-name] Could not look up the street name for ${spotId}`);
  }
}
