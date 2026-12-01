import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-route-guard";
import { fetchAllRows } from "@/lib/paging";
import { createServiceRoleClient } from "@/lib/supabase-server";

// Only what the spot editor shows. Leaves out `raw_data` and `location`, which
// are large and unused there.
const COLUMNS =
  "id,latitude,longitude,parking_type,street_name,from_street,to_street,time_limit_minutes,cost_per_hour,notes,source_type,confidence_score,created_at";

// GET /api/admin/spots - list all parking spots, newest first
export async function GET(req: NextRequest) {
  const unauthorized = await requireAdmin(req);
  if (unauthorized) return unauthorized;

  const supabase = createServiceRoleClient();

  const { rows, error } = await fetchAllRows((from, to) =>
    supabase
      .from("parking_spots")
      .select(COLUMNS)
      .order("created_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, to),
  );

  if (error) {
    console.error("[admin/spots] Could not list spots", (error as { code?: string }).code);
    return NextResponse.json({ error: "Could not load spots." }, { status: 500 });
  }
  return NextResponse.json(rows);
}
