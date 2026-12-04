import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-route-guard";
import { createServiceRoleClient } from "@/lib/supabase-server";

const STATUSES = ["pending_review", "approved", "rejected"] as const;
type Status = (typeof STATUSES)[number];

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 100;
const SIGNED_URL_SECONDS = 3600;

const COLUMNS =
  "id,image_path,latitude,longitude,device_metadata,extracted_data,status,reviewer_notes,submitted_at,parking_spot_id";

function readInt(raw: string | null, fallback: number, max: number): number {
  const value = Number(raw);
  return raw !== null && Number.isInteger(value) && value >= 0 ? Math.min(value, max) : fallback;
}

// GET /api/admin/submissions?status=pending_review&offset=0&limit=50
//
// Returns one page of one status, newest first, with a signed photo URL for
// each row, the number of submissions in every status, and whether more rows
// follow. `status=all` lists every status.
export async function GET(req: NextRequest) {
  const unauthorized = await requireAdmin(req);
  if (unauthorized) return unauthorized;

  const query = req.nextUrl.searchParams;
  const requested = query.get("status") ?? "pending_review";
  if (requested !== "all" && !STATUSES.includes(requested as Status)) {
    return NextResponse.json({ error: "Unknown status" }, { status: 400 });
  }
  const offset = readInt(query.get("offset"), 0, Number.MAX_SAFE_INTEGER);
  const limit = Math.max(1, readInt(query.get("limit"), DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE));

  const supabase = createServiceRoleClient();

  let page = supabase
    .from("sign_submissions")
    .select(COLUMNS)
    .order("submitted_at", { ascending: false })
    .order("id", { ascending: false })
    .range(offset, offset + limit - 1);
  if (requested !== "all") page = page.eq("status", requested);

  const [list, ...totals] = await Promise.all([
    page,
    ...STATUSES.map((status) =>
      supabase.from("sign_submissions").select("id", { count: "exact", head: true }).eq("status", status),
    ),
  ]);

  const failed = list.error ?? totals.find((total) => total.error)?.error;
  if (failed) {
    console.error("[admin/submissions] Could not list submissions", failed.code);
    return NextResponse.json({ error: "Could not load submissions." }, { status: 500 });
  }

  const counts = { all: 0, pending_review: 0, approved: 0, rejected: 0 };
  STATUSES.forEach((status, index) => {
    counts[status] = totals[index].count ?? 0;
    counts.all += counts[status];
  });

  // One storage request signs every photo on the page.
  const rows = list.data ?? [];
  const urls = new Map<string, string>();
  if (rows.length > 0) {
    const { data: signed, error: signError } = await supabase.storage
      .from("parking-signs")
      .createSignedUrls(rows.map((row) => row.image_path), SIGNED_URL_SECONDS);

    if (signError) console.error("[admin/submissions] Could not sign photo URLs");
    for (const entry of signed ?? []) {
      if (entry.path && entry.signedUrl) urls.set(entry.path, entry.signedUrl);
    }
  }

  return NextResponse.json({
    submissions: rows.map((row) => ({ ...row, image_url: urls.get(row.image_path) ?? null })),
    counts,
    hasMore: offset + rows.length < counts[requested as keyof typeof counts],
  });
}
