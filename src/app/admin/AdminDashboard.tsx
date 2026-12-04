"use client";

import { useState } from "react";
import { useAdminUser } from "@/lib/use-admin-user";
import SubmissionsTab from "./SubmissionsTab";
import SpotsTab from "./SpotsTab";

// ─── Root dashboard ───────────────────────────────────────────────────────────

export default function AdminDashboard() {
  const [tab, setTab]           = useState<"submissions" | "spots">("submissions");
  const adminUser = useAdminUser();

  async function handleLogout() {
    await fetch("/api/admin/auth", { method: "DELETE" });
    window.location.href = "/admin/login";
  }

  return (
    <div>
      <div className="mb-6 flex items-end justify-between border-b border-gray-200">
        <div className="flex gap-1">
          {(["submissions", "spots"] as const).map((t) => (
            <button
              key={t}
              onClick={() => setTab(t)}
              className={`px-5 py-2.5 text-sm font-medium transition-colors border-b-2 -mb-px ${
                tab === t ? "border-indigo-600 text-indigo-600" : "border-transparent text-gray-500 hover:text-gray-700"
              }`}
            >
              {t === "submissions" ? "📷 Submissions" : "📍 Live Spots"}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-3 pb-2">
          {adminUser && (
            <span className="rounded-full bg-indigo-100 px-3 py-1 text-xs font-medium text-indigo-700 capitalize">
              {adminUser}
            </span>
          )}
          <button
            onClick={handleLogout}
            className="text-xs text-red-500 hover:text-red-700 transition-colors"
          >
            Sign out
          </button>
        </div>
      </div>
      {tab === "submissions" ? <SubmissionsTab /> : <SpotsTab />}
    </div>
  );
}
