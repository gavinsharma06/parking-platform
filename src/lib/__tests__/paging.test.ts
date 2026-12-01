import { describe, expect, it, vi } from "vitest";

import { fetchAllRows } from "../paging";

function pagesOf(sizes: number[]) {
  let next = 0;
  return vi.fn(async (from: number, to: number) => {
    const size = sizes[next++] ?? 0;
    return { data: Array.from({ length: size }, (_, i) => ({ row: from + i, to })), error: null };
  });
}

describe("fetchAllRows", () => {
  it("makes one request when the first page is not full", async () => {
    const fetchPage = pagesOf([3]);
    const { rows, error } = await fetchAllRows(fetchPage, 10);

    expect(error).toBeNull();
    expect(rows).toHaveLength(3);
    expect(fetchPage).toHaveBeenCalledTimes(1);
    expect(fetchPage).toHaveBeenCalledWith(0, 9);
  });

  it("keeps asking for the next range until a page comes back short", async () => {
    const fetchPage = pagesOf([10, 10, 4]);
    const { rows } = await fetchAllRows(fetchPage, 10);

    expect(rows.map((r) => r.row)).toEqual(Array.from({ length: 24 }, (_, i) => i));
    expect(fetchPage.mock.calls).toEqual([[0, 9], [10, 19], [20, 29]]);
  });

  it("asks once more when the last page is exactly full", async () => {
    const fetchPage = pagesOf([10, 0]);

    expect((await fetchAllRows(fetchPage, 10)).rows).toHaveLength(10);
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it("returns the error and no rows, never a partial list", async () => {
    const failure = { code: "57014" };
    const fetchPage = vi
      .fn()
      .mockResolvedValueOnce({ data: Array.from({ length: 10 }, () => ({})), error: null })
      .mockResolvedValueOnce({ data: null, error: failure });

    expect(await fetchAllRows(fetchPage, 10)).toEqual({ rows: [], error: failure });
  });

  it("stops if a query keeps returning full pages forever", async () => {
    const fetchPage = vi.fn(async () => ({ data: [{}], error: null }));

    await fetchAllRows(fetchPage, 1);

    expect(fetchPage).toHaveBeenCalledTimes(50);
  });
});
