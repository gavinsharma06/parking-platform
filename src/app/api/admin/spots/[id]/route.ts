import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin-route-guard";
import { createServiceRoleClient } from "@/lib/supabase-server";

const PARKING_TYPES = ["free", "paid", "permit", "accessible", "unknown"];
const TEXT_FIELDS = ["street_name", "from_street", "to_street", "notes"] as const;
const MAX_TEXT_LENGTH = 500;

type SpotPatch = Record<string, string | number | null>;

/**
 * Checks an edit from the admin form. Returns the columns to write, or a
 * message saying what is wrong. Latitude and longitude are not editable, so a
 * spot cannot drift on the map by accident.
 */
export function readSpotPatch(body: unknown): { patch: SpotPatch } | { error: string } {
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return { error: "Body must be a JSON object." };
  }
  const input = body as Record<string, unknown>;
  const patch: SpotPatch = {};

  if ("parking_type" in input) {
    if (typeof input.parking_type !== "string" || !PARKING_TYPES.includes(input.parking_type)) {
      return { error: "Parking type is not one of the allowed values." };
    }
    patch.parking_type = input.parking_type;
  }

  for (const field of TEXT_FIELDS) {
    if (!(field in input)) continue;
    const value = input[field];
    if (value !== null && typeof value !== "string") return { error: `${field} must be text.` };
    const text = typeof value === "string" ? value.trim() : "";
    if (text.length > MAX_TEXT_LENGTH) return { error: `${field} is too long.` };
    patch[field] = text || null;
  }

  if ("time_limit_minutes" in input) {
    const value = input.time_limit_minutes === "" ? null : input.time_limit_minutes;
    if (value !== null && !(typeof value === "number" && Number.isSafeInteger(value) && value > 0)) {
      return { error: "Time limit must be a whole number of minutes above zero, or empty." };
    }
    patch.time_limit_minutes = value;
  }

  if ("cost_per_hour" in input) {
    const value = input.cost_per_hour === "" ? null : input.cost_per_hour;
    if (value !== null && !(typeof value === "number" && Number.isFinite(value) && value >= 0 && value < 1000)) {
      return { error: "Cost per hour must be a number from 0 to 999.99, or empty." };
    }
    patch.cost_per_hour = value;
  }

  if (Object.keys(patch).length === 0) return { error: "No valid fields to update" };
  return { patch };
}

// PATCH /api/admin/spots/[id] - edit a spot's attributes
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const unauthorized = await requireAdmin(req);
  if (unauthorized) return unauthorized;

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Body must be JSON" }, { status: 400 });
  }

  const result = readSpotPatch(body);
  if ("error" in result) return NextResponse.json({ error: result.error }, { status: 400 });

  const { id } = await params;
  const supabase = createServiceRoleClient();

  const { data, error } = await supabase
    .from("parking_spots")
    .update(result.patch)
    .eq("id", id)
    .select("id");

  if (error) {
    console.error(`[admin/spots] Could not update ${id}`, error.code);
    return NextResponse.json({ error: "Could not save this spot." }, { status: 500 });
  }
  if (!data || data.length === 0) {
    return NextResponse.json({ error: "This spot no longer exists." }, { status: 404 });
  }
  return NextResponse.json({ ok: true });
}

// DELETE /api/admin/spots/[id] - remove a spot from the map
//
// The delete_parking_spot database function does all of this in one
// transaction, so a failure leaves everything as it was:
//   - submissions that produced the spot go back to pending review
//   - their training examples are removed
//   - the spot is deleted; reports cascade, and the audit history is kept
// Sign photos stay in storage because the submissions still point at them.
export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const unauthorized = await requireAdmin(req);
  if (unauthorized) return unauthorized;

  const { id } = await params;
  const supabase = createServiceRoleClient();

  const { data: deleted, error } = await supabase.rpc("delete_parking_spot", { p_spot_id: id });

  if (error) {
    console.error(`[admin/spots] Could not delete ${id}`, error.code);
    return NextResponse.json({ error: "Could not delete this spot." }, { status: 500 });
  }
  if (deleted !== true) {
    return NextResponse.json({ error: "This spot no longer exists." }, { status: 404 });
  }

  return NextResponse.json({ ok: true });
}
