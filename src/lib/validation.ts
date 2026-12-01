// ─── Halifax bounding box (generous - covers HRM municipality) ────────────────
// Tight downtown: lat 44.63–44.68, lng -63.62–-63.55
// Full HRM:       lat 44.30–45.20, lng -64.50–-62.80

const HRM_BOUNDS = {
  latMin: 44.30,
  latMax: 45.20,
  lngMin: -64.50,
  lngMax: -62.80,
} as const;

export function isHalifaxLocation(lat: number, lng: number): boolean {
  return (
    lat >= HRM_BOUNDS.latMin &&
    lat <= HRM_BOUNDS.latMax &&
    lng >= HRM_BOUNDS.lngMin &&
    lng <= HRM_BOUNDS.lngMax
  );
}

/** Shown whenever a photo is refused because it was taken outside the service area. */
export const OUTSIDE_SERVICE_AREA_MESSAGE = "Location is outside the Halifax Regional Municipality area.";
