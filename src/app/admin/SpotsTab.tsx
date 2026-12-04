"use client";

import { useEffect, useState, useCallback } from "react";

type ParkingSpot = {
  id: string;
  latitude: number;
  longitude: number;
  parking_type: "free" | "paid" | "permit" | "accessible" | "unknown";
  street_name: string | null;
  from_street: string | null;
  to_street: string | null;
  time_limit_minutes: number | null;
  cost_per_hour: number | null;
  notes: string | null;
  source_type: string | null;
  confidence_score: number | null;
  created_at: string;
};

type EditDraft = Partial<Omit<ParkingSpot, "id" | "latitude" | "longitude" | "created_at" | "source_type" | "confidence_score">>;

const SPOT_TYPE_DOT: Record<string, string> = {
  free:       "bg-green-500",
  paid:       "bg-blue-600",
  permit:     "bg-amber-500",
  accessible: "bg-sky-500",
  unknown:    "bg-gray-400",
};

const PARKING_TYPES = ["free", "paid", "permit", "accessible", "unknown"] as const;

// ─── Spot editor row ──────────────────────────────────────────────────────────

function SpotRow({ spot, onSaved, onDeleted }: { spot: ParkingSpot; onSaved: () => void; onDeleted: () => void }) {
  const [editing, setEditing]       = useState(false);
  const [saving, setSaving]         = useState(false);
  const [deleting, setDeleting]     = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  const [draft, setDraft]           = useState<EditDraft>({});
  const [error, setError]           = useState<string | null>(null);

  function startEdit() {
    setDraft({
      parking_type:       spot.parking_type,
      street_name:        spot.street_name ?? "",
      from_street:        spot.from_street ?? "",
      to_street:          spot.to_street ?? "",
      time_limit_minutes: spot.time_limit_minutes ?? undefined,
      cost_per_hour:      spot.cost_per_hour ?? undefined,
      notes:              spot.notes ?? "",
    });
    setEditing(true);
    setError(null);
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/spots/${spot.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      if (!res.ok) throw new Error((await res.json()).error ?? "Save failed");
      setEditing(false);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setSaving(false);
    }
  }

  async function deleteSpot() {
    setDeleting(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/spots/${spot.id}`, { method: "DELETE" });
      if (!res.ok) {
        const body = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
        const msg = body.error ?? "Delete failed";
        console.error("[deleteSpot] server error:", msg);
        throw new Error(msg);
      }
      onDeleted();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Delete failed");
      setDeleting(false);
      // keep confirmDel open so the error is visible
    }
  }

  const mapsUrl = `https://www.google.com/maps?q=${spot.latitude},${spot.longitude}`;

  return (
    <div className="rounded-2xl border border-gray-200 bg-white shadow-sm overflow-hidden">
      {/* Header */}
      <div className="flex items-center gap-3 px-5 py-4">
        <span className={`h-3 w-3 flex-shrink-0 rounded-full ${SPOT_TYPE_DOT[spot.parking_type] ?? "bg-gray-400"}`} />
        <div className="flex-1 min-w-0">
          <p className="text-sm font-semibold text-gray-800 truncate">
            {spot.street_name ?? "Unknown street"}
            {spot.from_street && spot.to_street && (
              <span className="font-normal text-gray-400"> · {spot.from_street} → {spot.to_street}</span>
            )}
          </p>
          <p className="text-xs text-gray-400 mt-0.5">
            {spot.parking_type}
            {spot.time_limit_minutes ? ` · ${spot.time_limit_minutes} min` : ""}
            {spot.cost_per_hour != null ? ` · $${spot.cost_per_hour}/hr` : ""}{" · "}
            <a href={mapsUrl} target="_blank" rel="noreferrer" className="text-indigo-500 hover:underline">
              {spot.latitude.toFixed(5)}, {spot.longitude.toFixed(5)} ↗
            </a>
          </p>
        </div>
        {!editing && !confirmDel && (
          <div className="flex gap-2 flex-shrink-0">
            <button onClick={startEdit} className="rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-medium text-gray-600 hover:bg-gray-50 transition-colors">
              Edit
            </button>
            <button onClick={() => setConfirmDel(true)} className="rounded-lg border border-red-200 px-3 py-1.5 text-xs font-medium text-red-600 hover:bg-red-50 transition-colors">
              Delete
            </button>
          </div>
        )}
      </div>

      {/* Delete confirmation */}
      {confirmDel && (
        <div className="border-t border-red-100 bg-red-50 px-5 py-4">
          <p className="text-sm font-semibold text-red-800 mb-1">Delete this marker?</p>
          <p className="text-xs text-red-600 mb-3">
            Removes it from the map immediately. Any linked submissions go back to pending review, and their photos are kept.
          </p>
          {error && <p className="mb-2 text-xs text-red-700">{error}</p>}
          <div className="flex gap-2">
            <button disabled={deleting} onClick={deleteSpot} className="rounded-lg bg-red-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50 transition-colors">
              {deleting ? "Deleting…" : "Yes, delete"}
            </button>
            <button disabled={deleting} onClick={() => { setConfirmDel(false); setError(null); }} className="rounded-lg border border-gray-200 px-4 py-1.5 text-xs font-medium text-gray-600 hover:bg-gray-50 transition-colors">
              Cancel
            </button>
          </div>
        </div>
      )}

      {/* Edit form */}
      {editing && (
        <div className="border-t border-gray-100 px-5 py-5 space-y-4">
          <p className="text-xs font-semibold uppercase tracking-wider text-gray-400">Edit Spot</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs text-gray-500">Parking type</label>
              <select
                value={draft.parking_type ?? spot.parking_type}
                onChange={(e) => setDraft((d) => ({ ...d, parking_type: e.target.value as ParkingSpot["parking_type"] }))}
                className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-700 focus:border-indigo-400 focus:outline-none"
              >
                {PARKING_TYPES.map((t) => <option key={t} value={t}>{t.charAt(0).toUpperCase() + t.slice(1)}</option>)}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs text-gray-500">Street name</label>
              <input type="text" value={draft.street_name ?? ""} onChange={(e) => setDraft((d) => ({ ...d, street_name: e.target.value }))} placeholder="e.g. Spring Garden Rd" className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-700 placeholder-gray-400 focus:border-indigo-400 focus:outline-none" />
            </div>
            <div>
              <label className="mb-1 block text-xs text-gray-500">From street</label>
              <input type="text" value={draft.from_street ?? ""} onChange={(e) => setDraft((d) => ({ ...d, from_street: e.target.value }))} placeholder="e.g. Queen St" className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-700 placeholder-gray-400 focus:border-indigo-400 focus:outline-none" />
            </div>
            <div>
              <label className="mb-1 block text-xs text-gray-500">To street</label>
              <input type="text" value={draft.to_street ?? ""} onChange={(e) => setDraft((d) => ({ ...d, to_street: e.target.value }))} placeholder="e.g. Park St" className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-700 placeholder-gray-400 focus:border-indigo-400 focus:outline-none" />
            </div>
            <div>
              <label className="mb-1 block text-xs text-gray-500">Time limit (minutes)</label>
              <input type="number" min={0} value={draft.time_limit_minutes ?? ""} onChange={(e) => setDraft((d) => ({ ...d, time_limit_minutes: e.target.value === "" ? null : parseInt(e.target.value, 10) }))} placeholder="e.g. 120" className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-700 placeholder-gray-400 focus:border-indigo-400 focus:outline-none" />
            </div>
            <div>
              <label className="mb-1 block text-xs text-gray-500">Cost per hour ($)</label>
              <input type="number" min={0} step={0.25} value={draft.cost_per_hour ?? ""} onChange={(e) => setDraft((d) => ({ ...d, cost_per_hour: e.target.value === "" ? null : parseFloat(e.target.value) }))} placeholder="e.g. 2.50" className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-700 placeholder-gray-400 focus:border-indigo-400 focus:outline-none" />
            </div>
          </div>
          <div>
            <label className="mb-1 block text-xs text-gray-500">Notes</label>
            <textarea rows={2} value={draft.notes ?? ""} onChange={(e) => setDraft((d) => ({ ...d, notes: e.target.value }))} placeholder="Any additional info about this spot…" className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-700 placeholder-gray-400 focus:border-indigo-400 focus:outline-none" />
          </div>
          {error && <p className="text-xs text-red-600">{error}</p>}
          <div className="flex gap-3 pt-1">
            <button disabled={saving} onClick={save} className="rounded-xl bg-indigo-600 px-5 py-2 text-sm font-semibold text-white hover:bg-indigo-700 disabled:opacity-50 transition-colors">
              {saving ? "Saving…" : "Save changes"}
            </button>
            <button disabled={saving} onClick={() => { setEditing(false); setDraft({}); setError(null); }} className="rounded-xl border border-gray-200 px-5 py-2 text-sm font-medium text-gray-600 hover:bg-gray-50 transition-colors">
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Spots tab ────────────────────────────────────────────────────────────────

export default function SpotsTab() {
  const [spots, setSpots]           = useState<ParkingSpot[]>([]);
  const [loading, setLoading]       = useState(true);
  const [search, setSearch]         = useState("");
  const [typeFilter, setTypeFilter] = useState<string>("all");
  const [error, setError]           = useState<string | null>(null);

  const load = useCallback((signal?: AbortSignal) => {
    return fetch("/api/admin/spots", { signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(await res.text());
        const data = await res.json();
        if (!signal?.aborted) setSpots(data);
      })
      .catch((e: unknown) => {
        if (!signal?.aborted) setError(e instanceof Error ? e.message : "Failed to load spots");
      })
      .finally(() => {
        if (!signal?.aborted) setLoading(false);
      });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  async function reload() {
    setLoading(true);
    setError(null);
    await load();
  }

  const filtered = spots.filter((s) => {
    const matchType   = typeFilter === "all" || s.parking_type === typeFilter;
    const q           = search.toLowerCase();
    const matchSearch = !q || s.street_name?.toLowerCase().includes(q) || s.parking_type.includes(q) || s.notes?.toLowerCase().includes(q) || s.id.includes(q);
    return matchType && matchSearch;
  });

  const typeCounts = PARKING_TYPES.reduce<Record<string, number>>((acc, t) => {
    acc[t] = spots.filter((s) => s.parking_type === t).length;
    return acc;
  }, {});

  return (
    <div>
      <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-center">
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search by street, type, notes…"
          className="flex-1 rounded-xl border border-gray-200 px-4 py-2 text-sm text-gray-700 placeholder-gray-400 focus:border-indigo-400 focus:outline-none"
        />
        <div className="flex gap-2 flex-wrap">
          <button onClick={() => setTypeFilter("all")} className={`rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${typeFilter === "all" ? "bg-gray-800 text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"}`}>
            All ({spots.length})
          </button>
          {PARKING_TYPES.map((t) => (
            <button key={t} onClick={() => setTypeFilter(t)} className={`rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${typeFilter === t ? "bg-gray-800 text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"}`}>
              {t} ({typeCounts[t] ?? 0})
            </button>
          ))}
        </div>
        <button onClick={reload} className="rounded-full border border-gray-200 px-4 py-1.5 text-sm text-gray-500 hover:bg-gray-50 flex-shrink-0">Refresh</button>
      </div>

      {error && <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}

      {loading ? (
        <div className="py-20 text-center text-gray-400">Loading spots…</div>
      ) : filtered.length === 0 ? (
        <div className="py-20 text-center text-gray-400">{spots.length === 0 ? "No spots in the database yet." : "No spots match your search."}</div>
      ) : (
        <div className="space-y-3">
          {filtered.map((spot) => (
            <SpotRow
              key={spot.id}
              spot={spot}
              onSaved={reload}
              onDeleted={() => setSpots((prev) => prev.filter((s) => s.id !== spot.id))}
            />
          ))}
        </div>
      )}
    </div>
  );
}
