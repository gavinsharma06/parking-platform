import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

// Stand-in for the Supabase client: one list query, one count per status, and
// the storage call that signs photo URLs.
const db = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  rows: [] as { id: string; image_path: string }[],
  listError: null as { code: string } | null,
  counts: { pending_review: 0, approved: 0, rejected: 0 } as Record<string, number>,
  list: { status: null as string | null, range: null as [number, number] | null, columns: "" },
  sign: vi.fn(),
}));

vi.mock("@/lib/admin-route-guard", () => ({ requireAdmin: db.requireAdmin }));
vi.mock("@/lib/supabase-server", () => ({
  createServiceRoleClient: () => ({
    from: () => ({
      select: (columns: string, options?: { head?: boolean }) => {
        if (options?.head) {
          return { eq: async (_column: string, status: string) => ({ count: db.counts[status], error: null }) };
        }
        db.list.columns = columns;
        const query = {
          order: () => query,
          range: (from: number, to: number) => { db.list.range = [from, to]; return query; },
          eq: (_column: string, status: string) => { db.list.status = status; return query; },
          then: (resolve: (value: unknown) => void) =>
            resolve({ data: db.listError ? null : db.rows, error: db.listError }),
        };
        return query;
      },
    }),
    storage: { from: () => ({ createSignedUrls: db.sign }) },
  }),
}));

import { GET } from "@/app/api/admin/submissions/route";

const list = (query = "") => GET(new NextRequest(`http://localhost/api/admin/submissions${query}`));

beforeEach(() => {
  vi.resetAllMocks();
  db.requireAdmin.mockResolvedValue(null);
  db.rows = [{ id: "1", image_path: "a.jpg" }, { id: "2", image_path: "b.jpg" }];
  db.listError = null;
  db.counts = { pending_review: 7, approved: 3, rejected: 1 };
  db.list = { status: null, range: null, columns: "" };
  db.sign.mockResolvedValue({
    data: [{ path: "a.jpg", signedUrl: "https://signed/a" }, { path: "b.jpg", signedUrl: null, error: "missing" }],
    error: null,
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("GET /api/admin/submissions", () => {
  it("lists the first page of pending submissions by default", async () => {
    const result = await list();

    expect(result.status).toBe(200);
    expect(db.list.status).toBe("pending_review");
    expect(db.list.range).toEqual([0, 49]);
  });

  it("returns the count for every status and whether more rows follow", async () => {
    const body = await (await list()).json();

    expect(body.counts).toEqual({ all: 11, pending_review: 7, approved: 3, rejected: 1 });
    expect(body.hasMore).toBe(true); // 2 of 7 pending shown
  });

  it("reports no more rows on the last page", async () => {
    expect((await (await list("?status=pending_review&offset=5")).json()).hasMore).toBe(false);
  });

  it("applies the requested status, offset and limit", async () => {
    await list("?status=approved&offset=20&limit=10");

    expect(db.list.status).toBe("approved");
    expect(db.list.range).toEqual([20, 29]);
  });

  it("does not filter by status for all, and caps the page size", async () => {
    await list("?status=all&limit=5000");

    expect(db.list.status).toBeNull();
    expect(db.list.range).toEqual([0, 99]);
  });

  it("signs every photo on the page with one storage request", async () => {
    const body = await (await list()).json();

    expect(db.sign).toHaveBeenCalledTimes(1);
    expect(db.sign).toHaveBeenCalledWith(["a.jpg", "b.jpg"], 3600);
    expect(body.submissions.map((s: { image_url: string | null }) => s.image_url)).toEqual(["https://signed/a", null]);
  });

  it("makes no storage request for an empty page", async () => {
    db.rows = [];

    expect((await (await list()).json()).submissions).toEqual([]);
    expect(db.sign).not.toHaveBeenCalled();
  });

  it("returns 400 for an unknown status", async () => {
    expect((await list("?status=deleted")).status).toBe(400);
  });

  it("returns a generic 500 when the query fails", async () => {
    db.listError = { code: "57014" };
    const result = await list();

    expect(result.status).toBe(500);
    expect(await result.json()).toEqual({ error: "Could not load submissions." });
  });
});
