"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowLeft, CheckCircle2, FileText, Printer, ShieldAlert, ShieldCheck, Users } from "lucide-react";
import { apiFetch } from "@/lib/api";

interface HandoverData {
  generated_at_ist: string;
  shift_date_ist: string;
  generated_by: string;
  visits_today: {
    total: number;
    assigned: number;
    acknowledged: number;
    arrived: number;
    completed: number;
    cancelled: number;
    overdue_unacknowledged_count: number;
  };
  on_duty_constables: number;
  active_live_calls: Array<{
    assignment_id: string;
    assignment_code: string;
    prisoner_name: string;
    visitor_name: string;
    room_number: string;
    chunks_received: number;
    status: string;
  }>;
  overdue_unacknowledged: Array<{
    id: string;
    assignment_code: string;
    prisoner_name: string;
    constable_name: string;
    room_number: string;
    minutes_waiting: number;
  }>;
  evidence_integrity: {
    total_recordings: number;
    sha256_verified: number;
  };
  alerts_pending: {
    total: number;
    critical: number;
    high: number;
    medium: number;
    low: number;
  };
  open_cases: number;
}

export default function ShiftHandoverReportPage() {
  const [data, setData] = useState<HandoverData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    apiFetch<HandoverData>("/reports/shift-handover")
      .then((res) => {
        setData(res);
        setError("");
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load shift handover report."))
      .finally(() => setLoading(false));
  }, []);

  return (
    <div className="max-w-4xl mx-auto space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link href="/" className="text-[12.5px] text-slate-500 hover:text-slate-900 inline-flex items-center gap-1">
          <ArrowLeft className="w-4 h-4" /> Back to Overview
        </Link>
        <button
          type="button"
          onClick={() => window.print()}
          disabled={!data}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg text-[13px] font-semibold bg-gradient-to-r from-[#0F172A] to-[#1E293B] text-white disabled:opacity-50"
        >
          <Printer className="w-4 h-4 text-[#E5B84B]" /> Print / Save as PDF
        </button>
      </div>

      {error && (
        <div className="p-3.5 bg-red-50 border border-red-200 rounded-xl text-[13px] text-red-700">{error}</div>
      )}

      {loading ? (
        <div className="p360-card p-10 text-center text-[13px] text-slate-500">Generating live shift handover…</div>
      ) : data ? (
        <article className="p360-card overflow-hidden print:shadow-none print:border-slate-300">
          {/* Header */}
          <div className="p360-hero-gradient text-white px-6 py-5 print:bg-black">
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className="text-[11px] uppercase tracking-[0.14em] text-[#E5B84B] font-semibold">
                  Karnataka Prisons · Official Shift Digest
                </div>
                <h1 className="font-display text-[24px] font-bold text-white mt-1">
                  Shift Handover Report — {data.shift_date_ist}
                </h1>
                <div className="text-[12px] text-slate-300 mt-1">
                  Generated {data.generated_at_ist} by <strong>{data.generated_by}</strong>
                </div>
              </div>
              <FileText className="w-8 h-8 text-[#E5B84B] shrink-0" />
            </div>
          </div>

          <div className="p-6 space-y-6">
            {/* Top Summary Tiles */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3.5">
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-[11px] uppercase font-semibold text-slate-500">Visits Today</div>
                <div className="font-display text-[26px] font-bold text-[#0B1120] mt-1 tabular-nums">
                  {data.visits_today.total}
                </div>
                <div className="text-[11px] text-slate-500">{data.visits_today.completed} completed</div>
              </div>
              <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200">
                <div className="text-[11px] uppercase font-semibold text-slate-500">On-Duty Constables</div>
                <div className="font-display text-[26px] font-bold text-[#0B1120] mt-1 tabular-nums">
                  {data.on_duty_constables}
                </div>
                <div className="text-[11px] text-slate-500">Active shift now</div>
              </div>
              <div className="p-3.5 rounded-xl bg-red-50/70 border border-red-200">
                <div className="text-[11px] uppercase font-semibold text-red-700">Pending AI Alerts</div>
                <div className="font-display text-[26px] font-bold text-red-700 mt-1 tabular-nums">
                  {data.alerts_pending.total}
                </div>
                <div className="text-[11px] text-red-600">{data.alerts_pending.critical} critical · {data.alerts_pending.high} high</div>
              </div>
              <div className="p-3.5 rounded-xl bg-emerald-50/70 border border-emerald-200">
                <div className="text-[11px] uppercase font-semibold text-emerald-700">Evidence Integrity</div>
                <div className="font-display text-[26px] font-bold text-emerald-800 mt-1 tabular-nums">
                  {data.evidence_integrity.sha256_verified}/{data.evidence_integrity.total_recordings}
                </div>
                <div className="text-[11px] text-emerald-700">SHA-256 verified</div>
              </div>
            </div>

            {/* Visit Status Breakdown */}
            <section className="space-y-2">
              <h2 className="font-display text-[14px] font-bold text-[#0B1120] flex items-center gap-1.5">
                <Users className="w-4 h-4 text-blue-600" /> Visit Operations Breakdown (IST)
              </h2>
              <div className="grid grid-cols-3 sm:grid-cols-6 gap-2 text-center text-[12px]">
                {[
                  ["Assigned", data.visits_today.assigned],
                  ["Acknowledged", data.visits_today.acknowledged],
                  ["At Room", data.visits_today.arrived],
                  ["Completed", data.visits_today.completed],
                  ["Cancelled", data.visits_today.cancelled],
                  ["Open Cases", data.open_cases],
                ].map(([label, val]) => (
                  <div key={String(label)} className="p-2.5 rounded-lg border border-slate-200 bg-white">
                    <div className="font-display text-[18px] font-bold text-[#0B1120] tabular-nums">{val}</div>
                    <div className="text-[10.5px] text-slate-500 uppercase tracking-wide">{label}</div>
                  </div>
                ))}
              </div>
            </section>

            {/* Overdue Unacknowledged */}
            {data.overdue_unacknowledged.length > 0 && (
              <section className="space-y-2">
                <h2 className="font-display text-[14px] font-bold text-amber-800 flex items-center gap-1.5">
                  <ShieldAlert className="w-4 h-4 text-amber-600" /> Unacknowledged Escorts (&gt;5 min)
                </h2>
                <div className="divide-y divide-amber-200 border border-amber-200 rounded-xl bg-amber-50/60 overflow-hidden">
                  {data.overdue_unacknowledged.map((u) => (
                    <div key={u.id} className="px-4 py-2.5 text-[12.5px] flex items-center justify-between gap-2">
                      <span>
                        <strong className="font-mono">{u.assignment_code}</strong> · {u.prisoner_name} (Room {u.room_number}) — {u.constable_name}
                      </span>
                      <span className="font-mono font-bold text-amber-800">{u.minutes_waiting}m waiting</span>
                    </div>
                  ))}
                </div>
              </section>
            )}

            {/* Verification / Handover Footer */}
            <div className="pt-4 border-t border-slate-200 flex flex-wrap items-center justify-between gap-4 text-[12px] text-slate-500">
              <div className="flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-emerald-600" />
                <span>AI flags are decision-support only. Human verification mandatory.</span>
              </div>
              <div className="flex items-center gap-6 pt-3 sm:pt-0">
                <div className="text-center">
                  <div className="w-36 border-b border-slate-400 mb-1" />
                  <span>Outgoing Officer</span>
                </div>
                <div className="text-center">
                  <div className="w-36 border-b border-slate-400 mb-1" />
                  <span>Incoming Officer</span>
                </div>
              </div>
            </div>
          </div>
        </article>
      ) : null}
    </div>
  );
}

