import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireAdmin: vi.fn(),
  rateLimit: vi.fn(),
  isGeminiConfigured: vi.fn(),
  extract: vi.fn(),
  geminiErrorResponse: vi.fn(),
  fetchExamples: vi.fn(),
  buildPrompt: vi.fn(),
  lookup: vi.fn(),
  download: vi.fn(),
  update: vi.fn(),
  saved: vi.fn(),
  review: vi.fn(),
  insertExample: vi.fn(),
  filters: [] as [string, unknown][],
}));

vi.mock("@/lib/admin-route-guard", () => ({ requireAdmin: mocks.requireAdmin }));
vi.mock("@/lib/ai-guard", () => ({ enforceAiRateLimit: mocks.rateLimit }));
vi.mock("@/lib/gemini", () => ({
  isGeminiConfigured: mocks.isGeminiConfigured,
  extractParkingData: mocks.extract,
  geminiErrorResponse: mocks.geminiErrorResponse,
}));
vi.mock("@/lib/training-examples", () => ({
  fetchFewShotExamples: mocks.fetchExamples,
  buildPrompt: mocks.buildPrompt,
}));
vi.mock("@/lib/supabase-server", () => ({
  createServiceRoleClient: () => ({
    rpc: mocks.review,
    from: () => ({
      insert: mocks.insertExample,
      select: () => ({ eq: () => ({ maybeSingle: mocks.lookup }) }),
      update: (values: unknown) => {
        mocks.update(values);
        const query = {
          eq: (column: string, value: unknown) => {
            mocks.filters.push([column, value]);
            return query;
          },
          select: mocks.saved,
        };
        return query;
      },
    }),
    storage: { from: () => ({ download: mocks.download }) },
  }),
}));

import { POST } from "@/app/api/admin/submissions/[id]/reanalyse/route";
import { PATCH } from "@/app/api/admin/submissions/[id]/route";

const id = "10000000-0000-0000-0000-000000000001";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
const extraction = {
  rules: [], raw_text: "NO PARKING", confidence: 0.8,
  parking_type: "unknown", time_limit_minutes: null, cost_per_hour: null, schedule: null,
};

function reanalyse() {
  return POST(new NextRequest(`http://localhost/api/admin/submissions/${id}/reanalyse`, { method: "POST" }), {
    params: Promise.resolve({ id }),
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.filters.length = 0;
  mocks.requireAdmin.mockResolvedValue(null);
  mocks.rateLimit.mockResolvedValue(null);
  mocks.isGeminiConfigured.mockReturnValue(true);
  mocks.fetchExamples.mockResolvedValue([]);
  mocks.buildPrompt.mockReturnValue("PROMPT");
  mocks.extract.mockResolvedValue(extraction);
  mocks.lookup.mockResolvedValue({ data: { status: "pending_review", image_path: "submissions/a.jpg" }, error: null });
  mocks.download.mockResolvedValue({ data: new Blob([JPEG]), error: null });
  mocks.saved.mockResolvedValue({ data: [{ id }], error: null });
});

describe("submission re-analysis", () => {
  it("lets a reviewer re-analyse and approve a pending submission in the old format", async () => {
    const currentExtraction = {
      ...extraction,
      parking_type: "no_parking",
      rules: [{
        rule_type: "no_parking", is_prohibited: true, days: null, time_window: null,
        time_limit_minutes: null, cost_per_hour: null, permit_zone: null, tow_away: false,
        direction: null, raw_text: "NO PARKING",
      }],
    };
    const submission = {
      status: "pending_review",
      image_path: "submissions/a.jpg",
      extracted_data: { raw_text: "NO PARKING" } as unknown,
    };
    mocks.lookup.mockImplementation(async () => ({ data: submission, error: null }));
    mocks.extract.mockResolvedValue(currentExtraction);
    mocks.update.mockImplementation(({ extracted_data }) => { submission.extracted_data = extracted_data; });
    mocks.review.mockImplementation(async () => ({
      data: { ...submission, status: "approved", parking_spot_id: "spot-id", merged: false },
      error: null,
    }));
    mocks.insertExample.mockResolvedValue({ error: null });
    const approve = () => PATCH(new NextRequest(`http://localhost/api/admin/submissions/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ action: "approve" }),
    }), { params: Promise.resolve({ id }) });

    const legacyApproval = await approve();
    expect(legacyApproval.status).toBe(422);
    expect(await legacyApproval.json()).toEqual({ error: expect.stringContaining("Re-analyse photo with Gemini") });
    expect(mocks.review).not.toHaveBeenCalled();

    expect((await reanalyse()).status).toBe(200);
    const approval = await approve();
    expect(approval.status).toBe(200);
    expect(await approval.json()).toEqual({ ok: true, parking_spot_id: "spot-id", merged: false });
    expect(mocks.insertExample).toHaveBeenCalledWith(expect.objectContaining({ approved_extracted_data: currentExtraction }));
  });

  it("re-reads the stored photo and saves the new extraction", async () => {
    const result = await reanalyse();

    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ ok: true, extracted_data: extraction });
    expect(mocks.download).toHaveBeenCalledWith("submissions/a.jpg");
    expect(mocks.extract).toHaveBeenCalledWith(Buffer.from(JPEG).toString("base64"), "PROMPT");
    expect(mocks.update).toHaveBeenCalledWith({ extracted_data: extraction });
    expect(mocks.filters).toEqual([["id", id], ["status", "pending_review"]]);
  });

  it("blocks callers who are not admins before any other work", async () => {
    mocks.requireAdmin.mockResolvedValue(NextResponse.json({}, { status: 401 }));

    expect((await reanalyse()).status).toBe(401);
    expect(mocks.rateLimit).not.toHaveBeenCalled();
    expect(mocks.lookup).not.toHaveBeenCalled();
  });

  it("stops at the rate limit before loading the submission", async () => {
    mocks.rateLimit.mockResolvedValue(NextResponse.json({}, { status: 429 }));

    expect((await reanalyse()).status).toBe(429);
    expect(mocks.rateLimit).toHaveBeenCalledWith(expect.anything(), "reanalyse");
    expect(mocks.lookup).not.toHaveBeenCalled();
    expect(mocks.extract).not.toHaveBeenCalled();
  });

  it("returns 503 when Gemini is not configured", async () => {
    mocks.isGeminiConfigured.mockReturnValue(false);

    expect((await reanalyse()).status).toBe(503);
    expect(mocks.lookup).not.toHaveBeenCalled();
  });

  it("returns 404 for a submission that does not exist", async () => {
    mocks.lookup.mockResolvedValue({ data: null, error: null });

    expect((await reanalyse()).status).toBe(404);
    expect(mocks.extract).not.toHaveBeenCalled();
  });

  it.each(["approved", "rejected"])("leaves an %s submission untouched", async (status) => {
    mocks.lookup.mockResolvedValue({ data: { status, image_path: "submissions/a.jpg" }, error: null });

    expect((await reanalyse()).status).toBe(409);
    expect(mocks.download).not.toHaveBeenCalled();
    expect(mocks.extract).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("returns 502 when the photo cannot be downloaded", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      mocks.download.mockResolvedValue({ data: null, error: { message: "Object not found" } });
      expect((await reanalyse()).status).toBe(502);
      expect(mocks.extract).not.toHaveBeenCalled();
    } finally {
      errorLog.mockRestore();
    }
  });

  it("refuses a photo over the AI image size limit", async () => {
    const saved = process.env.AI_MAX_IMAGE_BYTES;
    process.env.AI_MAX_IMAGE_BYTES = "4";
    try {
      expect((await reanalyse()).status).toBe(413);
      expect(mocks.extract).not.toHaveBeenCalled();
    } finally {
      if (saved === undefined) delete process.env.AI_MAX_IMAGE_BYTES;
      else process.env.AI_MAX_IMAGE_BYTES = saved;
    }
  });

  it("refuses a stored photo that is not a JPEG", async () => {
    mocks.download.mockResolvedValue({ data: new Blob([PNG]), error: null });

    expect((await reanalyse()).status).toBe(422);
    expect(mocks.extract).not.toHaveBeenCalled();
  });

  it("keeps the old extraction when Gemini fails", async () => {
    mocks.extract.mockRejectedValue(new Error("quota"));
    mocks.geminiErrorResponse.mockReturnValue({ status: 502, body: { error: "Gemini API error: quota" } });

    const result = await reanalyse();

    expect(result.status).toBe(502);
    expect(await result.json()).toEqual({ error: "Gemini API error: quota" });
    expect(mocks.update).not.toHaveBeenCalled();
  });

  it("returns 409 when the submission was reviewed while Gemini was reading", async () => {
    mocks.saved.mockResolvedValue({ data: [], error: null });

    expect((await reanalyse()).status).toBe(409);
  });

  it("returns 500 when the new extraction cannot be saved", async () => {
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      mocks.saved.mockResolvedValue({ data: null, error: { code: "08006" } });
      expect((await reanalyse()).status).toBe(500);
    } finally {
      errorLog.mockRestore();
    }
  });
});
