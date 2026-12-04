import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  describeAccuracy,
  GPS_ACCURACY_WARN_METRES,
  isPoorAccuracy,
  LocationError,
  LOCATION_TIMEOUT_MS,
  MAX_FIX_AGE_MS,
  pickBestFix,
  roundAccuracy,
  startLocationWatch,
  toLocationFix,
} from "../geolocation";
import type { LocationFix } from "../geolocation";

const NOW = 1_800_000_000_000;

function fix(accuracy: number | null, ageMs = 0, overrides: Partial<LocationFix> = {}): LocationFix {
  return { latitude: 44.6427, longitude: -63.5782, accuracy, receivedAt: NOW - ageMs, ...overrides };
}

function position(accuracy: number, latitude = 44.6427, longitude = -63.5782): GeolocationPosition {
  return { coords: { latitude, longitude, accuracy }, timestamp: 0 } as GeolocationPosition;
}

// Stand-in for navigator.geolocation that the test drives by hand.
function fakeGeolocation() {
  let onFix: PositionCallback | null = null;
  let onError: PositionErrorCallback | null = null;
  const geolocation = {
    watchPosition: vi.fn((success: PositionCallback, error?: PositionErrorCallback | null, options?: PositionOptions) => {
      onFix = success;
      onError = error ?? null;
      void options;
      return 7;
    }),
    clearWatch: vi.fn(),
  };
  return {
    geolocation: geolocation as unknown as Geolocation,
    watchPosition: geolocation.watchPosition,
    clearWatch: geolocation.clearWatch,
    report: (accuracy: number, latitude?: number, longitude?: number) => onFix?.(position(accuracy, latitude, longitude)),
    fail: (code: number) => onError?.({ code } as GeolocationPositionError),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

// ─── Pure helpers ─────────────────────────────────────────────────────────────

describe("toLocationFix", () => {
  it("keeps the coordinates, accuracy and arrival time", () => {
    expect(toLocationFix(position(8.4))).toEqual({ latitude: 44.6427, longitude: -63.5782, accuracy: 8.4, receivedAt: NOW });
  });

  it.each([NaN, -1, Infinity])("treats an accuracy of %s as unknown", (accuracy) => {
    expect(toLocationFix(position(accuracy)).accuracy).toBeNull();
  });
});

describe("isPoorAccuracy", () => {
  it("accepts a reading at the threshold and warns just above it", () => {
    expect(isPoorAccuracy(GPS_ACCURACY_WARN_METRES)).toBe(false);
    expect(isPoorAccuracy(GPS_ACCURACY_WARN_METRES + 0.1)).toBe(true);
  });

  it("warns when the accuracy is unknown", () => {
    expect(isPoorAccuracy(null)).toBe(true);
  });
});

describe("describeAccuracy and roundAccuracy", () => {
  it.each([
    [8.4, "about 8 m"],
    [0.3, "about 1 m"],
    [64.6, "about 65 m"],
    [1240, "about 1.2 km"],
    [null, "unknown"],
  ])("describes %s as %s", (accuracy, text) => {
    expect(describeAccuracy(accuracy)).toBe(text);
  });

  it("rounds to one decimal place for storage", () => {
    expect(roundAccuracy(8.4567)).toBe(8.5);
    expect(roundAccuracy(null)).toBeNull();
  });
});

describe("pickBestFix", () => {
  it("returns null when there are no readings", () => {
    expect(pickBestFix([], NOW)).toBeNull();
  });

  it("prefers the most accurate recent reading", () => {
    expect(pickBestFix([fix(40, 3000), fix(6, 2000), fix(15, 0)], NOW)?.accuracy).toBe(6);
  });

  it("ignores an accurate reading from before the person walked to the sign", () => {
    const stale = fix(4, MAX_FIX_AGE_MS + 1);
    expect(pickBestFix([stale, fix(30, 1000)], NOW)?.accuracy).toBe(30);
    expect(pickBestFix([stale], NOW)).toBeNull();
  });

  it("prefers any known accuracy over an unknown one", () => {
    expect(pickBestFix([fix(null, 0), fix(90, 5000)], NOW)?.accuracy).toBe(90);
    expect(pickBestFix([fix(null, 0)], NOW)?.accuracy).toBeNull();
  });

  it("takes the newest of two equally accurate readings", () => {
    const older = fix(10, 4000, { latitude: 1 });
    const newer = fix(10, 1000, { latitude: 2 });
    expect(pickBestFix([newer, older], NOW)?.latitude).toBe(2);
    expect(pickBestFix([older, newer], NOW)?.latitude).toBe(2);
  });
});

// ─── startLocationWatch ───────────────────────────────────────────────────────

describe("startLocationWatch", () => {
  it("asks for high accuracy and no cached position", () => {
    const fake = fakeGeolocation();
    startLocationWatch(fake.geolocation);

    expect(fake.watchPosition.mock.calls[0][2]).toEqual({
      enableHighAccuracy: true, maximumAge: 0, timeout: LOCATION_TIMEOUT_MS,
    });
  });

  it("resolves at once when a good reading arrived while the camera was open", async () => {
    const fake = fakeGeolocation();
    const watch = startLocationWatch(fake.geolocation);
    fake.report(120);
    fake.report(9);

    await expect(watch.settle()).resolves.toMatchObject({ accuracy: 9 });
  });

  it("waits for a better reading instead of taking a coarse first one", async () => {
    const fake = fakeGeolocation();
    const watch = startLocationWatch(fake.geolocation);
    fake.report(800);

    let settled: LocationFix | null = null;
    void watch.settle().then((result) => { settled = result; });
    await vi.advanceTimersByTimeAsync(2000);
    expect(settled).toBeNull();

    fake.report(12);
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toMatchObject({ accuracy: 12 });
  });

  it("returns the best coarse reading when nothing better arrives in time", async () => {
    const fake = fakeGeolocation();
    const watch = startLocationWatch(fake.geolocation);

    const settling = watch.settle({ timeoutMs: 5000 });
    fake.report(140);
    await vi.advanceTimersByTimeAsync(2000);
    fake.report(60);
    await vi.advanceTimersByTimeAsync(3000);

    await expect(settling).resolves.toMatchObject({ accuracy: 60 });
  });

  it("keeps a coarse reading that was fresh at capture if no other reading arrives", async () => {
    const fake = fakeGeolocation();
    const watch = startLocationWatch(fake.geolocation);
    fake.report(60);

    const settling = watch.settle();
    const result = expect(settling).resolves.toMatchObject({ accuracy: 60 });
    await vi.advanceTimersByTimeAsync(LOCATION_TIMEOUT_MS);

    await result;
  });

  it("does not fall back to a reading that was already stale at capture", async () => {
    const fake = fakeGeolocation();
    const watch = startLocationWatch(fake.geolocation);
    fake.report(60);
    await vi.advanceTimersByTimeAsync(MAX_FIX_AGE_MS + 1);

    const result = expect(watch.settle()).rejects.toMatchObject({ reason: "unavailable" });
    await vi.advanceTimersByTimeAsync(LOCATION_TIMEOUT_MS);

    await result;
  });

  it("rejects straight away when permission is denied", async () => {
    const fake = fakeGeolocation();
    const watch = startLocationWatch(fake.geolocation);
    const outcome = watch.settle().catch((error: unknown) => error);

    fake.fail(1);

    const error = await outcome;
    expect(error).toBeInstanceOf(LocationError);
    expect((error as LocationError).reason).toBe("denied");
  });

  it("rejects a settle that starts after permission was already denied", async () => {
    const fake = fakeGeolocation();
    const watch = startLocationWatch(fake.geolocation);
    fake.fail(1);

    await expect(watch.settle()).rejects.toMatchObject({ reason: "denied" });
  });

  it("keeps waiting through a timeout or position-unavailable error", async () => {
    const fake = fakeGeolocation();
    const watch = startLocationWatch(fake.geolocation);
    const settling = watch.settle();

    fake.fail(3);
    fake.fail(2);
    fake.report(10);

    await expect(settling).resolves.toMatchObject({ accuracy: 10 });
  });

  it("rejects when no reading arrives before the timeout", async () => {
    const fake = fakeGeolocation();
    const watch = startLocationWatch(fake.geolocation);
    const outcome = watch.settle().catch((error: unknown) => error);

    await vi.advanceTimersByTimeAsync(LOCATION_TIMEOUT_MS);

    expect(await outcome).toMatchObject({ reason: "unavailable" });
  });

  it("rejects when the browser has no geolocation", async () => {
    await expect(startLocationWatch(undefined).settle()).rejects.toMatchObject({ reason: "unsupported" });
  });

  it("releases the GPS when stopped, and can be stopped twice", () => {
    const fake = fakeGeolocation();
    const watch = startLocationWatch(fake.geolocation);

    watch.stop();
    watch.stop();

    expect(fake.clearWatch).toHaveBeenCalledTimes(1);
    expect(fake.clearWatch).toHaveBeenCalledWith(7);
  });
});
