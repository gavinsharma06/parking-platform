import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ lookup: vi.fn() }));
vi.mock("../supabase-server", () => ({
  createServiceRoleClient: () => ({
    from: () => ({
      select: () => ({ order: () => ({ limit: () => ({ abortSignal: db.lookup }) }) }),
    }),
  }),
}));

import { clearFewShotCache, fetchFewShotExamples } from "../training-examples";

const ENV_VARS = ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SECRET_KEY"];
const saved: Record<string, string | undefined> = {};
const example = { raw_text: "NO PARKING", approved_extracted_data: { rules: [] } };
const MINUTE = 60_000;

beforeEach(() => {
  for (const name of ENV_VARS) saved[name] = process.env[name];
  process.env.NEXT_PUBLIC_SUPABASE_URL = "http://127.0.0.1:54321";
  process.env.SUPABASE_SECRET_KEY = "test-secret-key";
  clearFewShotCache();
  db.lookup.mockReset().mockResolvedValue({ data: [example], error: null });
});

afterEach(() => {
  for (const name of ENV_VARS) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

describe("fetchFewShotExamples cache", () => {
  it("asks the database once for calls a few minutes apart", async () => {
    const first = await fetchFewShotExamples(5, 0);
    const second = await fetchFewShotExamples(5, 4 * MINUTE);

    expect(first).toEqual([example]);
    expect(second).toEqual([example]);
    expect(db.lookup).toHaveBeenCalledTimes(1);
  });

  it("asks again once the cached examples are older than five minutes", async () => {
    await fetchFewShotExamples(5, 0);
    await fetchFewShotExamples(5, 5 * MINUTE + 1);

    expect(db.lookup).toHaveBeenCalledTimes(2);
  });

  it("does not reuse a result fetched with a different limit", async () => {
    await fetchFewShotExamples(5, 0);
    await fetchFewShotExamples(3, 1);

    expect(db.lookup).toHaveBeenCalledTimes(2);
  });

  it("does not cache a failed lookup", async () => {
    db.lookup.mockResolvedValueOnce({ data: null, error: { code: "57014" } });

    expect(await fetchFewShotExamples(5, 0)).toEqual([]);
    expect(await fetchFewShotExamples(5, 1)).toEqual([example]);
    expect(db.lookup).toHaveBeenCalledTimes(2);
  });
});
