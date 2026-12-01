import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const db = vi.hoisted(() => ({ rpc: vi.fn(), insert: vi.fn(), lookup: vi.fn(), requireAdmin: vi.fn() }));
vi.mock("@/lib/admin-route-guard", () => ({ requireAdmin: db.requireAdmin }));
vi.mock("@/lib/supabase-server", () => ({
  createServiceRoleClient: () => ({
    rpc: db.rpc,
    from: () => ({
      insert: db.insert,
      select: () => ({ eq: () => ({ maybeSingle: db.lookup }) }),
    }),
  }),
}));

import { PATCH } from "@/app/api/admin/submissions/[id]/route";

const id = "10000000-0000-0000-0000-000000000001";
const paidRule = {
  rule_type: "paid", is_prohibited: false, days: [1, 2, 3, 4, 5], time_window: { start: "08:00", end: "18:00" },
  time_limit_minutes: 120, cost_per_hour: 2, permit_zone: null, tow_away: false, direction: "both", raw_text: "PAY ZONE",
};
const extraction = {
  rules: [paidRule], raw_text: "PAY ZONE", confidence: 0.9,
  parking_type: "paid", time_limit_minutes: 120, cost_per_hour: 2, schedule: null,
};
const approval = { status: "approved", parking_spot_id: "spot-id", merged: true, image_path: "test.jpg", extracted_data: extraction };

function review(body: string) {
  return PATCH(new NextRequest(`http://localhost/api/admin/submissions/${id}`, { method: "PATCH", body }), {
    params: Promise.resolve({ id }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  db.requireAdmin.mockResolvedValue(null);
  db.rpc.mockResolvedValue({ data: approval, error: null });
  db.insert.mockResolvedValue({ error: null });
  db.lookup.mockResolvedValue({ data: { extracted_data: extraction }, error: null });
});

describe("submission review", () => {
  it("blocks unauthenticated reviews before calling the database", async () => {
    db.requireAdmin.mockResolvedValue(NextResponse.json({}, { status: 401 }));
    expect((await review('{"action":"approve"}')).status).toBe(401);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it.each(["{", "null", '{"action":"other"}'])("rejects an invalid body %s", async (body) => {
    expect((await review(body)).status).toBe(400);
    expect(db.rpc).not.toHaveBeenCalled();
  });

  it("returns the spot from the transaction and records the training example", async () => {
    const result = await review('{"action":"approve","reviewer_notes":" checked "}');
    expect(db.rpc).toHaveBeenCalledWith("review_sign_submission", {
      p_submission_id: id, p_action: "approve", p_reviewer_notes: "checked",
    });
    expect(await result.json()).toEqual({ ok: true, parking_spot_id: "spot-id", merged: true });
    expect(db.insert).toHaveBeenCalledWith({
      submission_id: id, image_path: "test.jpg", raw_text: "PAY ZONE", approved_extracted_data: extraction,
    });
  });

  it("returns 409 when the submission was already reviewed", async () => {
    db.rpc.mockResolvedValue({ data: null, error: null });
    expect((await review('{"action":"approve"}')).status).toBe(409);
    expect(db.insert).not.toHaveBeenCalled();
  });

  it.each([
    ["an unknown rule type", { ...extraction, rules: [{ ...paidRule, rule_type: "valet" }] }],
    ["a rule missing fields", { ...extraction, rules: [{ rule_type: "paid" }] }],
    ["a bad clock time", { ...extraction, rules: [{ ...paidRule, time_window: { start: "8am", end: "18:00" } }] }],
    ["a day outside 0-6", { ...extraction, rules: [{ ...paidRule, days: [7] }] }],
    ["rules that are not a list", { ...extraction, rules: "free everywhere" }],
    ["a non-numeric time limit", { ...extraction, time_limit_minutes: "120" }],
    ["a non-object payload", "free"],
  ])("refuses to approve an extraction with %s", async (_label, extracted_data) => {
    db.lookup.mockResolvedValue({ data: { extracted_data }, error: null });

    const result = await review('{"action":"approve"}');

    expect(result.status).toBe(422);
    expect(db.rpc).not.toHaveBeenCalled();
    expect(db.insert).not.toHaveBeenCalled();
  });

  it("still lets a malformed submission be rejected, without loading it", async () => {
    db.lookup.mockResolvedValue({ data: { extracted_data: "free" }, error: null });
    db.rpc.mockResolvedValue({ data: { status: "rejected" }, error: null });

    expect((await review('{"action":"reject"}')).status).toBe(200);
    expect(db.lookup).not.toHaveBeenCalled();
  });

  it("returns 500 without reviewing when the submission cannot be loaded", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      db.lookup.mockResolvedValue({ data: null, error: { code: "08006" } });
      expect((await review('{"action":"approve"}')).status).toBe(500);
      expect(db.rpc).not.toHaveBeenCalled();
    } finally {
      errorLog.mockRestore();
    }
  });

  it("leaves a missing submission to the transaction, which reports 409", async () => {
    db.lookup.mockResolvedValue({ data: null, error: null });
    db.rpc.mockResolvedValue({ data: null, error: null });
    expect((await review('{"action":"approve"}')).status).toBe(409);
  });

  it("does not record a rejected submission or an empty extraction", async () => {
    db.lookup.mockResolvedValue({ data: { extracted_data: null }, error: null });
    db.rpc.mockResolvedValueOnce({ data: { status: "rejected" }, error: null });
    db.rpc.mockResolvedValueOnce({ data: { ...approval, extracted_data: null }, error: null });
    expect((await review('{"action":"reject"}')).status).toBe(200);
    expect((await review('{"action":"approve"}')).status).toBe(200);
    expect(db.insert).not.toHaveBeenCalled();
  });

  it("logs a failed training write without undoing the review", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      db.insert.mockResolvedValue({ error: { code: "23505" } });
      expect((await review('{"action":"approve"}')).status).toBe(200);
      expect(errorLog).toHaveBeenCalledWith(expect.stringContaining(id), "23505");
    } finally {
      errorLog.mockRestore();
    }
  });
});
