import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Stand-in for the Supabase client: one parking spot row plus the review RPC.
const db = vi.hoisted(() => ({
  spot: null as { latitude: number; longitude: number; street_name: string | null } | null,
  spotError: null as { code: string } | null,
  updates: [] as { values: unknown; filters: [string, string, unknown][] }[],
  updateError: null as { code: string } | null,
  rpc: vi.fn(),
  insert: vi.fn(),
  requireAdmin: vi.fn(),
}));

function fakeClient() {
  return {
    rpc: db.rpc,
    from: (table: string) => {
      if (table !== "parking_spots") {
        return {
          insert: db.insert,
          // The approve route checks the stored extraction before reviewing.
          select: () => ({
            eq: () => ({ maybeSingle: async () => ({ data: { extracted_data: null }, error: null }) }),
          }),
        };
      }
      return {
        select: () => ({
          eq: () => ({ maybeSingle: async () => ({ data: db.spot, error: db.spotError }) }),
        }),
        update: (values: { street_name: string }) => {
          const update = { values, filters: [] as [string, string, unknown][] };
          db.updates.push(update);
          const query = {
            eq: (column: string, value: unknown) => {
              update.filters.push(["eq", column, value]);
              return query;
            },
            is: async (column: string, value: unknown) => {
              update.filters.push(["is", column, value]);
              // Behave like the real filter: only an empty name is replaced.
              if (!db.updateError && db.spot && db.spot.street_name === null) db.spot.street_name = values.street_name;
              return { error: db.updateError };
            },
          };
          return query;
        },
      };
    },
  };
}

vi.mock("@/lib/admin-route-guard", () => ({ requireAdmin: db.requireAdmin }));
vi.mock("@/lib/supabase-server", () => ({ createServiceRoleClient: fakeClient }));

import type { SupabaseClient } from "@supabase/supabase-js";
import { PATCH } from "@/app/api/admin/submissions/[id]/route";
import { fillStreetName, reverseGeocodeStreet } from "../street-name";

const SPOT_ID = "20000000-0000-0000-0000-000000000002";
const SUBMISSION_ID = "10000000-0000-0000-0000-000000000001";
const ENV_VARS = ["NEXT_PUBLIC_MAPBOX_TOKEN", "MAPBOX_SERVER_TOKEN"];
const saved: Record<string, string | undefined> = {};
const fetchMock = vi.fn();

/** A Mapbox reverse geocoding response for an address on Spring Garden Road. */
function mapboxAddress(overrides: Record<string, unknown> = {}) {
  return Response.json({
    features: [{
      text: "Spring Garden Road",
      address: "5670",
      place_name: "5670 Spring Garden Road, Halifax, Nova Scotia B3J 1H6, Canada",
      ...overrides,
    }],
  });
}

function client(): SupabaseClient {
  return fakeClient() as unknown as SupabaseClient;
}

function approve() {
  return PATCH(
    new NextRequest(`http://localhost/api/admin/submissions/${SUBMISSION_ID}`, {
      method: "PATCH",
      body: JSON.stringify({ action: "approve" }),
    }),
    { params: Promise.resolve({ id: SUBMISSION_ID }) },
  );
}

beforeEach(() => {
  for (const name of ENV_VARS) {
    saved[name] = process.env[name];
    delete process.env[name];
  }
  process.env.NEXT_PUBLIC_MAPBOX_TOKEN = "pk.test-public-token";

  db.spot = { latitude: 44.6427, longitude: -63.5782, street_name: null };
  db.spotError = null;
  db.updates.length = 0;
  db.updateError = null;
  db.rpc.mockReset().mockResolvedValue({
    data: { status: "approved", parking_spot_id: SPOT_ID, merged: false, image_path: "a.jpg", extracted_data: null },
    error: null,
  });
  db.insert.mockReset().mockResolvedValue({ error: null });
  db.requireAdmin.mockReset().mockResolvedValue(null);

  fetchMock.mockReset().mockImplementation(async () => mapboxAddress());
  vi.stubGlobal("fetch", fetchMock);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  for (const name of ENV_VARS) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ─── reverseGeocodeStreet ─────────────────────────────────────────────────────

describe("reverseGeocodeStreet", () => {
  it("returns the street without the house number", async () => {
    expect(await reverseGeocodeStreet(44.6427, -63.5782)).toBe("Spring Garden Road");
  });

  it("asks Mapbox for one address at longitude,latitude", async () => {
    await reverseGeocodeStreet(44.6427, -63.5782);

    const url = new URL(fetchMock.mock.calls[0][0] as string);
    expect(url.origin + url.pathname).toBe("https://api.mapbox.com/geocoding/v5/mapbox.places/-63.5782,44.6427.json");
    expect(url.searchParams.get("types")).toBe("address");
    expect(url.searchParams.get("limit")).toBe("1");
    expect(url.searchParams.get("access_token")).toBe("pk.test-public-token");
  });

  it("prefers the server token when one is set", async () => {
    process.env.MAPBOX_SERVER_TOKEN = "sk.test-server-token";
    await reverseGeocodeStreet(44.6427, -63.5782);

    expect(new URL(fetchMock.mock.calls[0][0] as string).searchParams.get("access_token")).toBe("sk.test-server-token");
  });

  it("falls back to the first part of the place name, minus the number", async () => {
    fetchMock.mockImplementation(async () => mapboxAddress({ text: undefined }));
    expect(await reverseGeocodeStreet(44.6427, -63.5782)).toBe("Spring Garden Road");
  });

  it.each([
    ["no address at that point", async () => Response.json({ features: [] })],
    ["an unexpected body", async () => Response.json(null)],
    ["a refused token", async () => Response.json({ message: "Forbidden" }, { status: 403 })],
    ["a network failure", async () => { throw new Error("offline"); }],
  ])("returns null for %s", async (_label, respond) => {
    fetchMock.mockImplementation(respond);
    expect(await reverseGeocodeStreet(44.6427, -63.5782)).toBeNull();
  });

  it("returns null without calling Mapbox when no token is configured", async () => {
    delete process.env.NEXT_PUBLIC_MAPBOX_TOKEN;

    expect(await reverseGeocodeStreet(44.6427, -63.5782)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("never logs the token", async () => {
    fetchMock.mockImplementation(async () => Response.json({}, { status: 401 }));
    await reverseGeocodeStreet(44.6427, -63.5782);

    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain("pk.test-public-token");
  });
});

// ─── fillStreetName ───────────────────────────────────────────────────────────

describe("fillStreetName", () => {
  it("stores the street on a spot that has none", async () => {
    await fillStreetName(client(), SPOT_ID);

    expect(db.updates).toEqual([{
      values: { street_name: "Spring Garden Road" },
      filters: [["eq", "id", SPOT_ID], ["is", "street_name", null]],
    }]);
  });

  it("leaves a spot that already has a street name alone", async () => {
    db.spot!.street_name = "Barrington St";
    await fillStreetName(client(), SPOT_ID);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.updates).toHaveLength(0);
  });

  it("does nothing when the spot cannot be loaded", async () => {
    db.spot = null;
    db.spotError = { code: "08006" };
    await fillStreetName(client(), SPOT_ID);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.updates).toHaveLength(0);
  });

  it("does not write when Mapbox has no street", async () => {
    fetchMock.mockImplementation(async () => Response.json({ features: [] }));
    await fillStreetName(client(), SPOT_ID);

    expect(db.updates).toHaveLength(0);
  });

  it("does not throw when the save fails", async () => {
    db.updateError = { code: "23514" };
    await expect(fillStreetName(client(), SPOT_ID)).resolves.toBeUndefined();
  });
});

// ─── Approving a submission ───────────────────────────────────────────────────

describe("approving a submission", () => {
  it("gives the new spot the street name for its address", async () => {
    const result = await approve();

    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ ok: true, parking_spot_id: SPOT_ID, merged: false });
    expect(db.spot!.street_name).toBe("Spring Garden Road");
  });

  it("keeps the existing name when merging into a spot that has one", async () => {
    db.spot!.street_name = "Barrington St";
    db.rpc.mockResolvedValue({
      data: { status: "approved", parking_spot_id: SPOT_ID, merged: true, image_path: "a.jpg", extracted_data: null },
      error: null,
    });

    const result = await approve();

    expect(result.status).toBe(200);
    expect(db.spot!.street_name).toBe("Barrington St");
    expect(db.updates).toHaveLength(0);
  });

  it("still approves when the lookup fails", async () => {
    fetchMock.mockImplementation(async () => { throw new Error("offline"); });

    const result = await approve();

    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ ok: true, parking_spot_id: SPOT_ID, merged: false });
    expect(db.spot!.street_name).toBeNull();
  });

  it("still approves when no Mapbox token is configured", async () => {
    delete process.env.NEXT_PUBLIC_MAPBOX_TOKEN;

    expect((await approve()).status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.spot!.street_name).toBeNull();
  });

  it("does not look up a street for a rejected submission", async () => {
    db.rpc.mockResolvedValue({ data: { status: "rejected" }, error: null });

    expect((await approve()).status).toBe(200);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
