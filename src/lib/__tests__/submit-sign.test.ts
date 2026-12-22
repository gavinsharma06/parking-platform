import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest, NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  rateLimit: vi.fn(), budget: vi.fn(), configured: vi.fn(), extract: vi.fn(),
  bucket: vi.fn(), upload: vi.fn(), remove: vi.fn(), table: vi.fn(), insert: vi.fn(),
}));
vi.mock("@/lib/ai-guard", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/ai-guard")>(),
  enforceAiRateLimit: mocks.rateLimit,
  enforcePublicAiBudget: mocks.budget,
}));
vi.mock("@/lib/training-examples", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/training-examples")>(),
  fetchFewShotExamples: async () => [],
}));
vi.mock("@/lib/gemini", () => ({ isGeminiConfigured: mocks.configured, extractParkingData: mocks.extract }));
vi.mock("@/lib/supabase-server", () => ({
  createServiceRoleClient: () => ({ storage: { from: mocks.bucket }, from: mocks.table }),
}));

import { POST } from "@/app/api/submit-sign/route";
import { POST as checkParking } from "@/app/api/can-i-park/route";
import { SubmissionError, submitSign } from "@/lib/submissions";

const image = "/9j/AA==";
const halifax = { latitude: 44.6488, longitude: -63.5752 };
const toronto = { latitude: 43.6532, longitude: -79.3832 };

const paidRule = {
  rule_type: "paid", is_prohibited: false, days: [1, 2, 3, 4, 5], time_window: { start: "08:00", end: "18:00" },
  time_limit_minutes: 120, cost_per_hour: 2, permit_zone: null, tow_away: false, direction: "both", raw_text: "PAY ZONE",
};
const serverExtraction = {
  rules: [paidRule], raw_text: "PAY ZONE", confidence: 0.9,
  parking_type: "paid", time_limit_minutes: 120, cost_per_hour: 2, schedule: null,
};
// Well-formed rules that do not match the photo: what a dishonest client would send.
const forgedExtraction = {
  rules: [{ ...paidRule, rule_type: "free", time_limit_minutes: null, cost_per_hour: null, raw_text: "FREE PARKING" }],
  raw_text: "FREE PARKING", confidence: 1,
  parking_type: "free", time_limit_minutes: null, cost_per_hour: null, schedule: null,
};

function submit(body: unknown) {
  return POST(new NextRequest("http://localhost/api/submit-sign", {
    method: "POST",
    headers: { "user-agent": "vitest-browser" },
    body: JSON.stringify(body),
  }));
}

function expectNothingStored() {
  expect(mocks.upload).not.toHaveBeenCalled();
  expect(mocks.insert).not.toHaveBeenCalled();
}

let errorLog: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.resetAllMocks();
  mocks.rateLimit.mockResolvedValue(null);
  mocks.budget.mockResolvedValue(null);
  mocks.configured.mockReturnValue(true);
  mocks.extract.mockResolvedValue(serverExtraction);
  mocks.bucket.mockReturnValue({ upload: mocks.upload, remove: mocks.remove });
  mocks.upload.mockResolvedValue({ data: {}, error: null });
  mocks.remove.mockResolvedValue({ data: [], error: null });
  mocks.table.mockReturnValue({ insert: mocks.insert });
  mocks.insert.mockResolvedValue({ error: null });
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  errorLog.mockRestore();
  vi.unstubAllGlobals();
});

describe("sign submission", () => {
  it("reads the sign on the server, stores the photo and inserts the pending submission", async () => {
    const result = await submit({ image, ...halifax });

    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ ok: true, extracted_data: serverExtraction });
    expect(mocks.extract).toHaveBeenCalledWith(image, expect.stringContaining("Return a JSON object"));

    expect(mocks.bucket).toHaveBeenCalledWith("parking-signs");
    const [path, photo, options] = mocks.upload.mock.calls[0];
    expect(path).toMatch(/^submissions\/\d+-[0-9a-f-]{36}\.jpg$/);
    expect(Buffer.from(photo).toString("base64")).toBe(image);
    expect(options).toEqual({ contentType: "image/jpeg", upsert: false });

    expect(mocks.table).toHaveBeenCalledWith("sign_submissions");
    expect(mocks.insert).toHaveBeenCalledWith({
      image_path: path,
      ...halifax,
      device_metadata: { source: "manual_submit", userAgent: "vitest-browser", capturedAt: expect.any(String) },
      extracted_data: serverExtraction,
    });
  });

  it("stores the GPS accuracy the browser reports, rounded to one decimal place", async () => {
    await submit({ image, ...halifax, accuracy: 8.4567 });

    expect(mocks.insert.mock.calls[0][0].device_metadata).toEqual({
      source: "manual_submit", userAgent: "vitest-browser", capturedAt: expect.any(String), gpsAccuracyMetres: 8.5,
    });
  });

  it.each([
    ["text", "8"],
    ["a negative number", -3],
    ["an absurdly large number", 5_000_000],
    ["null", null],
  ])("leaves the GPS accuracy out when it is %s, and still saves the submission", async (_label, accuracy) => {
    expect((await submit({ image, ...halifax, accuracy })).status).toBe(200);
    expect(mocks.insert.mock.calls[0][0].device_metadata).not.toHaveProperty("gpsAccuracyMetres");
  });

  it("stops a rate limited request before the sign is read or anything is stored", async () => {
    mocks.rateLimit.mockResolvedValue(NextResponse.json({ error: "Too many requests." }, { status: 429 }));

    expect((await submit({ image, ...halifax })).status).toBe(429);
    expect(mocks.extract).not.toHaveBeenCalled();
    expectNothingStored();
  });

  it("rejects a location outside Halifax before the sign is read or anything is stored", async () => {
    const result = await submit({ image, ...toronto });

    expect(result.status).toBe(422);
    expect((await result.json()).error).toContain("outside the Halifax");
    expect(mocks.budget).not.toHaveBeenCalled();
    expect(mocks.extract).not.toHaveBeenCalled();
    expectNothingStored();
  });

  it.each([
    ["no coordinates", { image }],
    ["coordinates sent as text", { image, latitude: "44.6488", longitude: "-63.5752" }],
    ["a missing longitude", { image, latitude: 44.6488 }],
    ["a latitude that is not on the globe", { image, latitude: 500, longitude: -63.5752 }],
    ["a longitude that is not on the globe", { image, latitude: 44.6488, longitude: -763.5 }],
    ["a photo that is not a JPEG", { image: "iVBORw0KGgo=", ...halifax }],
    ["no photo", { ...halifax }],
  ])("rejects a body with %s", async (_label, body) => {
    expect((await submit(body)).status).toBe(400);
    expect(mocks.extract).not.toHaveBeenCalled();
    expectNothingStored();
  });

  it("still saves the photo for review, without rules, when Gemini fails", async () => {
    mocks.extract.mockRejectedValue(new Error("quota exceeded"));

    const result = await submit({ image, ...halifax, extracted_data: forgedExtraction });

    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ ok: true, extracted_data: null });
    expect(mocks.upload).toHaveBeenCalledTimes(1);
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ extracted_data: null }));
  });

  it("saves the photo without rules when Gemini is not configured", async () => {
    mocks.configured.mockReturnValue(false);

    expect(await (await submit({ image, ...halifax })).json()).toEqual({ ok: true, extracted_data: null });
    expect(mocks.extract).not.toHaveBeenCalled();
    expect(mocks.insert).toHaveBeenCalledWith(expect.objectContaining({ extracted_data: null }));
  });

  it("ignores extracted_data and other row fields supplied by the client", async () => {
    const result = await submit({
      image, ...halifax,
      extracted_data: forgedExtraction, extractedData: forgedExtraction,
      device_metadata: { source: "forged" }, deviceMetadata: { source: "forged" },
      image_path: "submissions/someone-elses.jpg", status: "approved", reviewer_notes: "looks fine",
    });

    expect(await result.json()).toEqual({ ok: true, extracted_data: serverExtraction });

    const row = mocks.insert.mock.calls[0][0];
    expect(Object.keys(row).sort()).toEqual(["device_metadata", "extracted_data", "image_path", "latitude", "longitude"]);
    expect(row.extracted_data).toEqual(serverExtraction);
    expect(row.device_metadata.source).toBe("manual_submit");
    expect(row.image_path).toBe(mocks.upload.mock.calls[0][0]);
    expect(JSON.stringify(row)).not.toContain("FREE PARKING");
  });

  it("returns 500 without inserting a row when the photo cannot be stored", async () => {
    mocks.upload.mockResolvedValue({ data: null, error: { message: "bucket unavailable" } });

    expect((await submit({ image, ...halifax })).status).toBe(500);
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it("removes the photo and returns 500 when the row cannot be inserted", async () => {
    mocks.insert.mockResolvedValue({ error: { code: "08006" } });

    const result = await submit({ image, ...halifax });

    expect(result.status).toBe(500);
    expect(await result.json()).toEqual({ error: "Could not save your submission. Please try again." });
    expect(mocks.remove).toHaveBeenCalledWith([mocks.upload.mock.calls[0][0]]);
  });
});

describe("quick check submission", () => {
  function check(body: unknown) {
    return checkParking(new NextRequest("http://localhost/api/can-i-park", { method: "POST", body: JSON.stringify(body) }));
  }

  it("saves the checked photo through the same writer, with the server's extraction", async () => {
    const result = await check({ image, ...halifax, extracted_data: forgedExtraction });
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ saved: true, rules: serverExtraction.rules });

    expect(mocks.insert).toHaveBeenCalledWith({
      image_path: mocks.upload.mock.calls[0][0],
      ...halifax,
      device_metadata: { source: "quick_check", capturedAt: expect.any(String) },
      extracted_data: serverExtraction,
    });
  });

  it("answers without a location and stores nothing", async () => {
    const result = await check({ image });
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ saved: false, rules: serverExtraction.rules });
    expectNothingStored();
  });

  it.each([
    { latitude: 500, longitude: -63.5752 },
    { latitude: 44.6488 },
    { latitude: "44.6488", longitude: -63.5752 },
  ])("rejects invalid coordinates before reading or saving the photo", async (coordinates) => {
    expect((await check({ image, ...coordinates })).status).toBe(400);
    expect(mocks.extract).not.toHaveBeenCalled();
    expectNothingStored();
  });

  it("refuses a location outside Halifax before the sign is read or anything is stored", async () => {
    const result = await check({ image, ...toronto });

    expect(result.status).toBe(422);
    expect((await result.json()).error).toContain("outside the Halifax");
    expect(mocks.budget).not.toHaveBeenCalled();
    expect(mocks.extract).not.toHaveBeenCalled();
    expectNothingStored();
  });

  it("rejects both photo routes when the shared budget is exhausted", async () => {
    mocks.budget.mockResolvedValue(NextResponse.json({}, { status: 429 }));

    expect((await check({ image, ...halifax })).status).toBe(429);
    expect((await submit({ image, ...halifax })).status).toBe(429);
    expect(mocks.extract).not.toHaveBeenCalled();
    expectNothingStored();
  });

  it("returns the answer and reports that no photo was saved when storage fails", async () => {
    mocks.upload.mockResolvedValue({ data: null, error: { message: "bucket unavailable" } });

    const result = await check({ image, ...halifax });
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ saved: false, rules: serverExtraction.rules });
    expect(mocks.insert).not.toHaveBeenCalled();
  });

  it("returns the answer and reports that no photo was saved when the insert fails", async () => {
    mocks.insert.mockResolvedValue({ error: { code: "08006" } });

    const result = await check({ image, ...halifax });
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ saved: false, rules: serverExtraction.rules });
    expect(mocks.remove).toHaveBeenCalledWith([mocks.upload.mock.calls[0][0]]);
  });
});

describe("submitSign (browser helper)", () => {
  function stubFetch(status: number, body: unknown) {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status }));
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("sends only the photo and coordinates, and returns the rules the server stored", async () => {
    const fetchMock = stubFetch(200, { ok: true, extracted_data: serverExtraction });

    expect(await submitSign({ imageBase64: image, ...halifax })).toEqual(serverExtraction);

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/submit-sign");
    expect(JSON.parse(init.body)).toEqual({ image, ...halifax });
  });

  it("sends the captured GPS accuracy to the server submission route", async () => {
    const fetchMock = stubFetch(200, { ok: true, extracted_data: serverExtraction });

    await submitSign({ imageBase64: image, ...halifax, accuracy: 60.4 });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/submit-sign");
    expect(JSON.parse(init.body)).toEqual({ image, ...halifax, accuracy: 60.4 });
  });

  it("returns null when the server saved the photo but could not read the sign", async () => {
    stubFetch(200, { ok: true, extracted_data: null });
    expect(await submitSign({ imageBase64: image, ...halifax })).toBeNull();
  });

  it("surfaces the server's message when the submission is refused", async () => {
    stubFetch(429, { error: "Too many requests. Please wait a moment before trying again." });

    await expect(submitSign({ imageBase64: image, ...halifax })).rejects.toThrow(
      new SubmissionError("Too many requests. Please wait a moment before trying again."),
    );
  });

  it("does not upload a photo taken outside Halifax", async () => {
    const fetchMock = stubFetch(200, {});

    await expect(submitSign({ imageBase64: image, ...toronto })).rejects.toBeInstanceOf(SubmissionError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
