import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Stand-in for the Supabase client. `pages` is what consecutive range requests
// return for the spot list; `updated` is what an update reports back.
const db = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  rpc: vi.fn(),
  pages: [] as { data: unknown[] | null; error: { code: string } | null }[],
  ranges: [] as [number, number][],
  selectedColumns: "",
  update: vi.fn(),
  updated: { data: [{ id: "spot" }] as unknown[] | null, error: null as { code: string } | null },
}));

vi.mock("@/lib/admin-route-guard", () => ({ requireAdmin: db.requireAdmin }));
vi.mock("@/lib/supabase-server", () => ({
  createServiceRoleClient: () => ({
    rpc: db.rpc,
    from: () => ({
      select: (columns: string) => {
        db.selectedColumns = columns;
        const query = {
          order: () => query,
          range: async (from: number, to: number) => {
            db.ranges.push([from, to]);
            return db.pages.shift() ?? { data: [], error: null };
          },
        };
        return query;
      },
      update: (values: unknown) => {
        db.update(values);
        return { eq: () => ({ select: async () => db.updated }) };
      },
    }),
  }),
}));

import { GET } from "@/app/api/admin/spots/route";
import { DELETE, PATCH, readSpotPatch } from "@/app/api/admin/spots/[id]/route";

const id = "20000000-0000-0000-0000-000000000002";
const params = { params: Promise.resolve({ id }) };

function patch(body: string) {
  return PATCH(new NextRequest(`http://localhost/api/admin/spots/${id}`, { method: "PATCH", body }), params);
}

function remove() {
  return DELETE(new NextRequest(`http://localhost/api/admin/spots/${id}`, { method: "DELETE" }), params);
}

beforeEach(() => {
  vi.resetAllMocks();
  db.requireAdmin.mockResolvedValue(null);
  db.rpc.mockResolvedValue({ data: true, error: null });
  db.pages = [];
  db.ranges = [];
  db.updated = { data: [{ id }], error: null };
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("readSpotPatch", () => {
  it("keeps valid fields and turns empty text into null", () => {
    expect(readSpotPatch({ parking_type: "paid", street_name: "  Queen St ", notes: "", cost_per_hour: 2.5 }))
      .toEqual({ patch: { parking_type: "paid", street_name: "Queen St", notes: null, cost_per_hour: 2.5 } });
  });

  it("lets a number be cleared with null or an empty string", () => {
    expect(readSpotPatch({ time_limit_minutes: null, cost_per_hour: "" }))
      .toEqual({ patch: { time_limit_minutes: null, cost_per_hour: null } });
  });

  it("ignores fields that are not editable", () => {
    expect(readSpotPatch({ latitude: 0, longitude: 0, schedule: {}, notes: "ok" })).toEqual({ patch: { notes: "ok" } });
  });

  it.each([
    ["an unknown parking type", { parking_type: "valet" }],
    ["a negative time limit", { time_limit_minutes: -5 }],
    ["a fractional time limit", { time_limit_minutes: 1.5 }],
    ["a time limit sent as text", { time_limit_minutes: "120" }],
    ["a negative cost", { cost_per_hour: -1 }],
    ["a cost that is not a number", { cost_per_hour: Number.NaN }],
    ["a street name that is not text", { street_name: 42 }],
    ["text that is far too long", { notes: "x".repeat(501) }],
    ["nothing editable", { latitude: 1 }],
    ["an array", []],
  ])("rejects %s", (_label, body) => {
    expect(readSpotPatch(body)).toHaveProperty("error");
  });
});

describe("PATCH /api/admin/spots/[id]", () => {
  it("writes only the checked fields", async () => {
    const result = await patch(JSON.stringify({ parking_type: "free", latitude: 1 }));

    expect(result.status).toBe(200);
    expect(db.update).toHaveBeenCalledWith({ parking_type: "free" });
  });

  it.each([
    ["a body that is not JSON", "{"],
    ["a value the database would refuse", JSON.stringify({ time_limit_minutes: 0 })],
  ])("returns 400 for %s without touching the database", async (_label, body) => {
    expect((await patch(body)).status).toBe(400);
    expect(db.update).not.toHaveBeenCalled();
  });

  it("returns 404 when the spot is gone", async () => {
    db.updated = { data: [], error: null };
    expect((await patch(JSON.stringify({ notes: "x" }))).status).toBe(404);
  });

  it("returns a generic 500 when the update fails", async () => {
    db.updated = { data: null, error: { code: "23514" } };
    const result = await patch(JSON.stringify({ notes: "x" }));

    expect(result.status).toBe(500);
    expect(await result.json()).toEqual({ error: "Could not save this spot." });
  });
});

describe("DELETE /api/admin/spots/[id]", () => {
  it("deletes through the one database function", async () => {
    expect((await remove()).status).toBe(200);
    expect(db.rpc).toHaveBeenCalledWith("delete_parking_spot", { p_spot_id: id });
  });

  it("returns 404 when there was no such spot", async () => {
    db.rpc.mockResolvedValue({ data: false, error: null });
    expect((await remove()).status).toBe(404);
  });

  it("returns a generic 500 when the function fails", async () => {
    db.rpc.mockResolvedValue({ data: null, error: { code: "23503", message: "violates foreign key constraint" } });
    const result = await remove();

    expect(result.status).toBe(500);
    expect(await result.json()).toEqual({ error: "Could not delete this spot." });
  });

  it("does nothing for a signed-out request", async () => {
    db.requireAdmin.mockResolvedValue(new Response(null, { status: 401 }));

    expect((await remove()).status).toBe(401);
    expect(db.rpc).not.toHaveBeenCalled();
  });
});

describe("GET /api/admin/spots", () => {
  const list = () => GET(new NextRequest("http://localhost/api/admin/spots"));

  it("reads past the first 1,000 rows", async () => {
    const full = Array.from({ length: 1000 }, (_, i) => ({ id: `a${i}` }));
    db.pages = [{ data: full, error: null }, { data: [{ id: "last" }], error: null }];

    const result = await list();

    expect(await result.json()).toHaveLength(1001);
    expect(db.ranges).toEqual([[0, 999], [1000, 1999]]);
  });

  it("does not ask for the large columns the editor never shows", async () => {
    await list();

    expect(db.selectedColumns).not.toContain("*");
    expect(db.selectedColumns).not.toContain("raw_data");
  });

  it("returns a generic 500 rather than a partial list", async () => {
    db.pages = [{ data: Array.from({ length: 1000 }, () => ({})), error: null }, { data: null, error: { code: "57014" } }];
    const result = await list();

    expect(result.status).toBe(500);
    expect(await result.json()).toEqual({ error: "Could not load spots." });
  });
});
