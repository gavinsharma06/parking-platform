"use client";

import { useEffect, useState, useCallback } from "react";
import Image from "next/image";
import { ruleLabel, RULE_TYPE_COLOR, RULE_TYPE_LABEL } from "@/lib/parking-rules";
import type { ExtractedParkingData, ParkingRule } from "@/lib/parking-rules";
import { describeAccuracy, isPoorAccuracy } from "@/lib/geolocation";

type Submission = {
  id: string;
  image_path: string;
  image_url: string | null;
  latitude: number;
  longitude: number;
  device_metadata: { gpsAccuracyMetres?: unknown } | null;
  extracted_data: ExtractedParkingData | null;
  status: "pending_review" | "approved" | "rejected";
  reviewer_notes: string | null;
  submitted_at: string;
  parking_spot_id: string | null;
};

type Filter = "all" | Submission["status"];
type Counts = Record<Filter, number>;

/** Submissions fetched per request. More are loaded on demand. */
const PAGE_SIZE = 50;

const STATUS_BADGE: Record<string, string> = {
  pending_review: "bg-yellow-100 text-yellow-800",
  approved:       "bg-green-100 text-green-800",
  rejected:       "bg-red-100 text-red-800",
};

// ─── Submissions tab ──────────────────────────────────────────────────────────

export default function SubmissionsTab() {
  const [submissions, setSubmissions] = useState<Submission[]>([]);
  const [counts,      setCounts]      = useState<Counts>({ all: 0, pending_review: 0, approved: 0, rejected: 0 });
  const [hasMore,     setHasMore]     = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loading,     setLoading]     = useState(true);
  const [filter, setFilter] = useState<Filter>("pending_review");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [notes,    setNotes]    = useState<Record<string, string>>({});
  const [acting,   setActing]   = useState<string | null>(null);
  const [error,    setError]    = useState<string | null>(null);
  const [reanalysing, setReanalysing] = useState<string | null>(null);
  const [bulk,     setBulk]     = useState<{ current: number; total: number } | null>(null);
  const [notice,   setNotice]   = useState<string | null>(null);

  // Loads one page of the chosen status. `offset` 0 replaces the list; a
  // later offset appends to it.
  const load = useCallback((status: Filter, offset: number, signal?: AbortSignal) => {
    return fetch(`/api/admin/submissions?status=${status}&offset=${offset}&limit=${PAGE_SIZE}`, { signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(await res.text());
        const data = (await res.json()) as { submissions: Submission[]; counts: Counts; hasMore: boolean };
        if (signal?.aborted) return;
        setSubmissions((prev) => (offset === 0 ? data.submissions : [...prev, ...data.submissions]));
        setCounts(data.counts);
        setHasMore(data.hasMore);
      })
      .catch((e: unknown) => {
        if (!signal?.aborted) setError(e instanceof Error ? e.message : "Failed to load submissions");
      })
      .finally(() => {
        if (!signal?.aborted) setLoading(false);
      });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(filter, 0, controller.signal);
    return () => controller.abort();
  }, [load, filter]);

  function changeFilter(next: Filter) {
    if (next === filter) return;
    setLoading(true);
    setError(null);
    setExpanded(null);
    setFilter(next);
  }

  async function reload() {
    setLoading(true);
    setError(null);
    await load(filter, 0);
  }

  async function loadMore() {
    setLoadingMore(true);
    await load(filter, submissions.length);
    setLoadingMore(false);
  }

  async function act(id: string, action: "approve" | "reject") {
    setActing(id);
    try {
      const res = await fetch(`/api/admin/submissions/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, reviewer_notes: notes[id] ?? "" }),
      });
      if (!res.ok) {
        const body = await res.json();
        throw new Error(body.error ?? "Request failed");
      }
      const result = await res.json();
      if (result.merged) {
        alert(`Approved and merged into existing nearby spot (${result.parking_spot_id})`);
      }
      await reload();
      setExpanded(null);
    } catch (e) {
      alert(e instanceof Error ? e.message : "Action failed");
    } finally {
      setActing(null);
    }
  }

  // Has the server re-read one stored photo with Gemini and save the result.
  // `stop` marks failures that would repeat for every other submission.
  async function reanalyseOne(id: string): Promise<{ ok: true } | { ok: false; error: string; stop: boolean }> {
    setReanalysing(id);
    try {
      const res = await fetch(`/api/admin/submissions/${id}/reanalyse`, { method: "POST" });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        return {
          ok: false,
          error: body.error ?? `Request failed (HTTP ${res.status})`,
          stop: res.status === 401 || res.status === 429 || res.status === 503,
        };
      }
      setSubmissions((prev) => prev.map((s) => (s.id === id ? { ...s, extracted_data: body.extracted_data } : s)));
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : "Request failed", stop: false };
    } finally {
      setReanalysing(null);
    }
  }

  async function reanalyse(id: string) {
    setNotice(null);
    const result = await reanalyseOne(id);
    if (!result.ok) alert(result.error);
  }

  async function reanalyseAllPending() {
    const pending = submissions.filter((s) => s.status === "pending_review");
    if (pending.length === 0) return;
    const notLoaded = counts.pending_review - pending.length;
    if (!confirm(
      `Re-read ${pending.length} pending photo${pending.length === 1 ? "" : "s"} with Gemini? This replaces the rules stored with each one.` +
        (notLoaded > 0 ? ` ${notLoaded} more pending are not loaded yet. Use Load more first to include them.` : ""),
    )) return;

    setNotice(null);
    let updated = 0;
    const failures: string[] = [];

    // One at a time, so a long list stays inside the per-minute AI limit.
    for (const [index, sub] of pending.entries()) {
      setBulk({ current: index + 1, total: pending.length });
      const result = await reanalyseOne(sub.id);
      if (result.ok) {
        updated += 1;
      } else {
        failures.push(result.error);
        if (result.stop) break;
      }
    }

    setBulk(null);
    const skipped = pending.length - updated - failures.length;
    setNotice(
      `Re-analysed ${updated} of ${pending.length} pending submissions.` +
        (failures.length > 0 ? ` ${failures.length} failed. Last error: ${failures[failures.length - 1]}` : "") +
        (skipped > 0 ? ` ${skipped} not attempted.` : ""),
    );
  }

  // The server already filtered by status.
  const visible = submissions;

  return (
    <div>
      <div className="mb-6 flex gap-2 flex-wrap">
        {(["pending_review", "all", "approved", "rejected"] as const).map((f) => (
          <button
            key={f}
            onClick={() => changeFilter(f)}
            className={`rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${
              filter === f ? "bg-indigo-600 text-white" : "bg-gray-100 text-gray-600 hover:bg-gray-200"
            }`}
          >
            {f === "pending_review" ? "Pending" : f.charAt(0).toUpperCase() + f.slice(1)}
            <span className="ml-1.5 rounded-full bg-white/20 px-1.5 py-0.5 text-xs">{counts[f]}</span>
          </button>
        ))}
        <button
          onClick={reanalyseAllPending}
          disabled={bulk !== null || reanalysing !== null || acting !== null || counts.pending_review === 0}
          title="Have the server re-read every pending photo with Gemini and replace its stored rules"
          className="ml-auto rounded-full border border-indigo-200 px-4 py-1.5 text-sm text-indigo-600 hover:bg-indigo-50 disabled:opacity-50"
        >
          {bulk ? `Re-analysing ${bulk.current} of ${bulk.total}…` : "Re-analyse pending"}
        </button>
        <button onClick={reload} disabled={bulk !== null} className="rounded-full border border-gray-200 px-4 py-1.5 text-sm text-gray-500 hover:bg-gray-50 disabled:opacity-50">
          Refresh
        </button>
      </div>

      {error && <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
      {notice && <div className="mb-4 rounded-lg border border-indigo-200 bg-indigo-50 px-4 py-3 text-sm text-indigo-700">{notice}</div>}

      {loading ? (
        <div className="py-20 text-center text-gray-400">Loading submissions…</div>
      ) : visible.length === 0 ? (
        <div className="py-20 text-center text-gray-400">No {filter === "all" ? "" : filter.replace("_", " ")} submissions.</div>
      ) : (
        <div className="space-y-4">
          {visible.map((sub) => {
            const isOpen  = expanded === sub.id;
            const rules: ParkingRule[] = sub.extracted_data?.rules ?? [];
            const mapsUrl = `https://www.google.com/maps?q=${sub.latitude},${sub.longitude}`;
            const reported = sub.device_metadata?.gpsAccuracyMetres;
            const gpsAccuracy = typeof reported === "number" && Number.isFinite(reported) ? reported : null;

            // Summary chips from first rule
            const firstRule = rules[0];

            return (
              <div key={sub.id} className="rounded-2xl border border-gray-200 bg-white shadow-sm overflow-hidden">
                <button
                  className="w-full text-left px-5 py-4 flex items-start gap-4 hover:bg-gray-50 transition-colors"
                  onClick={() => setExpanded(isOpen ? null : sub.id)}
                >
                  <div className="h-16 w-16 flex-shrink-0 rounded-lg overflow-hidden bg-gray-100">
                    {sub.image_url ? (
                      <Image src={sub.image_url} alt="Parking sign" width={64} height={64} className="h-full w-full object-cover" unoptimized />
                    ) : (
                      <div className="flex h-full items-center justify-center text-gray-300 text-2xl">📷</div>
                    )}
                  </div>

                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className={`rounded-full px-2.5 py-0.5 text-xs font-semibold ${STATUS_BADGE[sub.status]}`}>
                        {sub.status.replace("_", " ")}
                      </span>
                      {rules.length > 0 ? (
                        rules.slice(0, 3).map((r, i) => (
                          <span
                            key={i}
                            className="rounded-full px-2 py-0.5 text-xs font-semibold text-white"
                            style={{ background: RULE_TYPE_COLOR[r.rule_type] }}
                          >
                            {RULE_TYPE_LABEL[r.rule_type]}
                          </span>
                        ))
                      ) : (
                        <span className="text-xs text-gray-400">No OCR data</span>
                      )}
                      {rules.length > 3 && (
                        <span className="text-xs text-gray-400">+{rules.length - 3} more</span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-gray-400 truncate">
                      {sub.latitude.toFixed(6)}, {sub.longitude.toFixed(6)} · {new Date(sub.submitted_at).toLocaleString()}
                    </p>
                    {firstRule?.time_window && (
                      <p className="text-xs text-gray-500 truncate">
                        {firstRule.time_window.start}–{firstRule.time_window.end}
                        {firstRule.days ? ` · ${firstRule.days.map((d) => ["Su","Mo","Tu","We","Th","Fr","Sa"][d]).join(",")}` : ""}
                      </p>
                    )}
                  </div>
                  <span className="text-gray-400 text-sm">{isOpen ? "▲" : "▼"}</span>
                </button>

                {isOpen && (
                  <div className="border-t border-gray-100 px-5 py-5 space-y-5">
                    <div className="grid gap-5 sm:grid-cols-2">
                      <div>
                        <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-gray-400">Photo</p>
                        {sub.image_url ? (
                          <a href={sub.image_url} target="_blank" rel="noreferrer">
                            <Image src={sub.image_url} alt="Parking sign" width={400} height={300} className="w-full rounded-xl object-contain bg-gray-50 border border-gray-100" unoptimized />
                          </a>
                        ) : (
                          <div className="flex h-40 items-center justify-center rounded-xl bg-gray-50 text-sm text-gray-400">No image available</div>
                        )}
                      </div>
                      <div className="space-y-4">
                        <div>
                          <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-gray-400">Location</p>
                          <p className="text-sm text-gray-700">
                            {sub.latitude.toFixed(6)}, {sub.longitude.toFixed(6)}
                          </p>
                          <p className={`text-xs ${gpsAccuracy !== null && isPoorAccuracy(gpsAccuracy) ? "font-semibold text-amber-700" : "text-gray-500"}`}>
                            {gpsAccuracy === null
                              ? "GPS accuracy not recorded"
                              : `GPS accurate to ${describeAccuracy(gpsAccuracy)}${isPoorAccuracy(gpsAccuracy) ? ". Check the pin before approving" : ""}`}
                          </p>
                          <a
                            href={mapsUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="mt-1 inline-block text-xs text-indigo-600 hover:underline"
                          >
                            Open in Google Maps ↗
                          </a>
                        </div>

                        {/* Structured rules */}
                        {rules.length > 0 ? (
                          <div>
                            <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-gray-400">
                              Extracted Rules ({rules.length} sign{rules.length !== 1 ? "s" : ""} detected)
                            </p>
                            <div className="space-y-2">
                              {rules.map((rule, i) => (
                                <div key={i} className="flex items-start gap-2 rounded-lg bg-gray-50 px-3 py-2">
                                  <span
                                    className="mt-0.5 h-2.5 w-2.5 shrink-0 rounded-full"
                                    style={{ background: RULE_TYPE_COLOR[rule.rule_type] }}
                                  />
                                  <div>
                                    <p className="text-xs font-semibold text-gray-800">
                                      {RULE_TYPE_LABEL[rule.rule_type]}
                                      {rule.tow_away && " (tow-away)"}
                                    </p>
                                    <p className="text-xs text-gray-500">{ruleLabel(rule)}</p>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        ) : (
                          <p className="text-sm text-gray-400">No OCR data - manual review needed</p>
                        )}

                        {/* Raw OCR text */}
                        {sub.extracted_data?.raw_text && (
                          <details className="rounded-lg border border-gray-100">
                            <summary className="cursor-pointer px-3 py-2 text-xs font-medium text-gray-600">
                              Raw OCR text
                            </summary>
                            <pre className="px-3 pb-3 text-xs text-gray-500 whitespace-pre-wrap font-mono">
                              {sub.extracted_data.raw_text}
                            </pre>
                          </details>
                        )}

                        {/* Confidence */}
                        {sub.extracted_data?.confidence != null && (
                          <p className="text-xs text-gray-400">
                            Parser confidence: {Math.round(sub.extracted_data.confidence * 100)}%
                          </p>
                        )}
                      </div>
                    </div>
                    {sub.status === "pending_review" && (
                      <div className="border-t border-gray-100 pt-4 space-y-3">
                        <div>
                          <label className="mb-1 block text-xs font-semibold uppercase tracking-wider text-gray-400">Reviewer Notes (optional)</label>
                          <textarea
                            rows={2}
                            value={notes[sub.id] ?? ""}
                            onChange={(e) => setNotes((prev) => ({ ...prev, [sub.id]: e.target.value }))}
                            placeholder="Notes before approving or rejecting…"
                            className="w-full rounded-lg border border-gray-200 px-3 py-2 text-sm text-gray-700 placeholder-gray-400 focus:border-indigo-400 focus:outline-none"
                          />
                        </div>
                        <div className="flex gap-3">
                          <button disabled={acting === sub.id || reanalysing === sub.id || bulk !== null} onClick={() => act(sub.id, "approve")} className="flex-1 rounded-xl bg-green-600 py-2.5 text-sm font-semibold text-white hover:bg-green-700 disabled:opacity-50 transition-colors">
                            {acting === sub.id ? "Saving…" : "Approve & Add to Map"}
                          </button>
                          <button disabled={acting === sub.id || reanalysing === sub.id || bulk !== null} onClick={() => act(sub.id, "reject")} className="flex-1 rounded-xl border border-red-200 bg-red-50 py-2.5 text-sm font-semibold text-red-700 hover:bg-red-100 disabled:opacity-50 transition-colors">
                            {acting === sub.id ? "Saving…" : "Reject"}
                          </button>
                        </div>
                        <button
                          disabled={acting === sub.id || reanalysing !== null || bulk !== null}
                          onClick={() => reanalyse(sub.id)}
                          className="w-full rounded-xl border border-indigo-200 py-2 text-sm font-medium text-indigo-600 hover:bg-indigo-50 disabled:opacity-50 transition-colors"
                        >
                          {reanalysing === sub.id ? "Re-reading photo…" : "Re-analyse photo with Gemini"}
                        </button>
                      </div>
                    )}

                    {sub.status !== "pending_review" && sub.reviewer_notes && (
                      <div className="border-t border-gray-100 pt-4">
                        <p className="text-xs font-semibold uppercase tracking-wider text-gray-400">Reviewer Notes</p>
                        <p className="mt-1 text-sm text-gray-600">{sub.reviewer_notes}</p>
                      </div>
                    )}
                    {sub.status === "approved" && sub.parking_spot_id && (
                      <p className="text-xs text-gray-400">Spot ID: <code className="font-mono">{sub.parking_spot_id}</code></p>
                    )}
                  </div>
                )}
              </div>
            );
          })}
          {hasMore && (
            <button
              onClick={loadMore}
              disabled={loadingMore || bulk !== null}
              className="w-full rounded-xl border border-gray-200 bg-white py-2.5 text-sm font-medium text-gray-600 hover:bg-gray-50 disabled:opacity-50"
            >
              {loadingMore ? "Loading…" : `Load more (${visible.length} of ${counts[filter]} shown)`}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
