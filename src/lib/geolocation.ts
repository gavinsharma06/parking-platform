// ─── Location capture for sign photos (browser) ───────────────────────────────
// A phone's first GPS fix is often coarse and improves over a few seconds. So
// the location is watched from the moment the camera opens, and the most
// accurate recent reading is used when the photo is taken.

/** Above this the pin may land on a neighbouring sign; approvals merge within 15 m. */
export const GPS_ACCURACY_WARN_METRES = 25;

/** A reading older than this may be from before the person walked to the sign. */
export const MAX_FIX_AGE_MS = 10_000;

/** Longest wait for a usable reading after the photo is taken. */
export const LOCATION_TIMEOUT_MS = 15_000;

export type LocationFix = {
  latitude: number;
  longitude: number;
  /** Radius in metres the true position is within, or null when the device did not say. */
  accuracy: number | null;
  /** When this reading arrived, in ms since the epoch. */
  receivedAt: number;
};

export type LocationErrorReason = "denied" | "unavailable" | "unsupported";

export class LocationError extends Error {
  constructor(public readonly reason: LocationErrorReason) {
    super(`Location ${reason}`);
    this.name = "LocationError";
  }
}

export function toLocationFix(position: GeolocationPosition, receivedAt: number = Date.now()): LocationFix {
  const { latitude, longitude, accuracy } = position.coords;
  return {
    latitude,
    longitude,
    accuracy: typeof accuracy === "number" && Number.isFinite(accuracy) && accuracy >= 0 ? accuracy : null,
    receivedAt,
  };
}

/** True when the reading is too coarse to trust, or its accuracy is unknown. */
export function isPoorAccuracy(accuracy: number | null): boolean {
  return accuracy === null || accuracy > GPS_ACCURACY_WARN_METRES;
}

/** Accuracy as stored with a submission: metres to one decimal place. */
export function roundAccuracy(accuracy: number | null): number | null {
  return accuracy === null ? null : Math.round(accuracy * 10) / 10;
}

/** "about 8 m", "about 1.2 km", or "unknown". */
export function describeAccuracy(accuracy: number | null): string {
  if (accuracy === null) return "unknown";
  if (accuracy >= 1000) return `about ${(accuracy / 1000).toFixed(1)} km`;
  return `about ${Math.max(1, Math.round(accuracy))} m`;
}

/**
 * Most accurate reading no older than `maxAgeMs`. A reading with unknown
 * accuracy only wins when nothing else is recent. Ties go to the newest.
 */
export function pickBestFix(
  fixes: readonly LocationFix[],
  now: number = Date.now(),
  maxAgeMs: number = MAX_FIX_AGE_MS,
): LocationFix | null {
  let best: LocationFix | null = null;

  for (const fix of fixes) {
    if (now - fix.receivedAt > maxAgeMs) continue;
    if (best === null) { best = fix; continue; }

    const a = fix.accuracy ?? Infinity;
    const b = best.accuracy ?? Infinity;
    if (a < b || (a === b && fix.receivedAt >= best.receivedAt)) best = fix;
  }

  return best;
}

export type LocationWatch = {
  /**
   * Resolves with the best recent reading: at once if one is already within
   * `goodEnoughMetres`, otherwise when one arrives or `timeoutMs` passes. After
   * the timeout a coarse reading is still returned so the caller can warn.
   * Rejects with LocationError when permission is denied or nothing arrived.
   */
  settle(options?: { goodEnoughMetres?: number; timeoutMs?: number }): Promise<LocationFix>;
  /** Stops watching. Safe to call more than once. */
  stop(): void;
};

/** Starts watching the device position. Call `stop()` when done to release the GPS. */
export function startLocationWatch(
  geolocation: Geolocation | undefined = globalThis.navigator?.geolocation,
): LocationWatch {
  const fixes: LocationFix[] = [];
  const listeners = new Set<() => void>();
  let denied = false;
  let watchId: number | null = null;

  const notify = () => listeners.forEach((listener) => listener());

  if (geolocation) {
    watchId = geolocation.watchPosition(
      (position) => {
        fixes.push(toLocationFix(position));
        notify();
      },
      (error) => {
        // Timeouts and "position unavailable" are retried by the watch itself.
        if (error.code === 1) {
          denied = true;
          notify();
        }
      },
      { enableHighAccuracy: true, maximumAge: 0, timeout: LOCATION_TIMEOUT_MS },
    );
  }

  return {
    settle({ goodEnoughMetres = GPS_ACCURACY_WARN_METRES, timeoutMs = LOCATION_TIMEOUT_MS } = {}) {
      return new Promise<LocationFix>((resolve, reject) => {
        if (!geolocation) { reject(new LocationError("unsupported")); return; }

        let timer: ReturnType<typeof setTimeout> | null = null;
        const fixAtCapture = pickBestFix(fixes);

        const finish = (outcome: LocationFix | LocationError) => {
          if (timer !== null) clearTimeout(timer);
          listeners.delete(check);
          if (outcome instanceof LocationError) reject(outcome);
          else resolve(outcome);
        };

        function check() {
          if (denied) { finish(new LocationError("denied")); return; }
          const best = pickBestFix(fixes);
          if (best && best.accuracy !== null && best.accuracy <= goodEnoughMetres) finish(best);
        }

        listeners.add(check);
        timer = setTimeout(() => finish(pickBestFix(fixes) ?? fixAtCapture ?? new LocationError("unavailable")), timeoutMs);
        check();
      });
    },

    stop() {
      if (geolocation && watchId !== null) geolocation.clearWatch(watchId);
      watchId = null;
      listeners.clear();
    },
  };
}
