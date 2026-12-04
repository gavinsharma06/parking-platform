import type { SupabaseClient } from "@supabase/supabase-js";

// ─── Street name for a parking spot ───────────────────────────────────────────
// Looked up once when a submission is approved and stored on the spot, so the
// map never has to call Mapbox when someone taps a spot.

const LOOKUP_TIMEOUT_MS = 3_000;
const MAX_STREET_NAME_LENGTH = 120;

function getMapboxToken(): string | null {
  return process.env.MAPBOX_SERVER_TOKEN?.trim() || null;
}

/**
 * Street the coordinates are on, without the house number, or null when
 * Mapbox has no address there or cannot be reached. Never throws.
 */
export async function reverseGeocodeStreet(latitude: number, longitude: number): Promise<string | null> {
  const token = getMapboxToken();
  if (!token || !Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;

  try {
    const url = new URL("https://api.mapbox.com/search/geocode/v6/reverse");
    url.search = new URLSearchParams({
      longitude: String(longitude),
      latitude: String(latitude),
      types: "address",
      limit: "1",
      permanent: "true",
      access_token: token,
    }).toString();
    const res = await fetch(url.toString(), { signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS) });
    if (!res.ok) {
      // Status only: the request URL carries the token.
      console.error("[street-name] Mapbox lookup failed with status", res.status);
      return null;
    }

    const data = await res.json() as {
      features?: { properties?: { context?: {
        street?: { name?: unknown };
        address?: { street_name?: unknown };
      } } }[];
    } | null;
    const context = data?.features?.[0]?.properties?.context;
    const street = context?.street?.name ?? context?.address?.street_name;
    return typeof street === "string" ? street.trim().slice(0, MAX_STREET_NAME_LENGTH) || null : null;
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
