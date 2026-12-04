// ─── Reading a whole table through the Supabase API ───────────────────────────
// The API returns at most 1,000 rows per request by default and gives no error
// when it cuts a result short, so a table that grows past that would silently
// lose rows. This asks for consecutive ranges until one comes back short.

export const PAGE_ROWS = 1000;

/** Stops a runaway loop if a query ignores its range. 50,000 rows is far beyond the map's needs. */
const MAX_PAGES = 50;

type PageResult<T> = { data: T[] | null; error: unknown };

/**
 * Calls `fetchPage(from, to)` with inclusive row ranges until every row has
 * been read. The query must have a stable order, or rows can repeat or be
 * skipped between pages.
 *
 * On an error it returns the error and no rows, never a partial list.
 */
export async function fetchAllRows<T>(
  fetchPage: (from: number, to: number) => PromiseLike<PageResult<T>>,
  pageRows: number = PAGE_ROWS,
): Promise<{ rows: T[]; error: unknown }> {
  const rows: T[] = [];

  for (let page = 0; page < MAX_PAGES; page++) {
    const from = page * pageRows;
    const { data, error } = await fetchPage(from, from + pageRows - 1);
    if (error) return { rows: [], error };

    rows.push(...(data ?? []));
    if (!data || data.length < pageRows) break;
  }

  return { rows, error: null };
}
