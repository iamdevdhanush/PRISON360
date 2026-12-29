"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { formatDateTime, formatDuration } from "@/lib/format";
import { PriorityBadge, StatusBadge } from "@/components/Badges";
import { EmptyState } from "@/components/EmptyState";
import type { IncidentItem } from "@/types";

export default function IncidentsPage() {
  const [incidents, setIncidents] = useState<IncidentItem[]>([]);
  const [selected, setSelected] = useState<IncidentItem | null>(null);
  const [remarks, setRemarks] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    apiFetch<IncidentItem[]>("/incidents").then((list) => {
      setIncidents(list);
      if (list.length > 0) {
        setSelected(list[0]);
        setRemarks(list[0].officer_remarks || "");
      }
    });
  }, []);

  async function updateStatus(status: string) {
    if (!selected) return;
    setSaving(true);
    try {
      const updated = await apiFetch<IncidentItem>(`/incidents/${selected.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status, officer_remarks: remarks }),
      });
      setSelected(updated);
      setIncidents((prev) => prev.map((i) => (i.id === updated.id ? updated : i)));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="border-b border-canvas-border pb-4">
        <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-secondary">
          Auto-Registered Pending Review Records
        </div>
        <h1 className="text-2xl font-semibold tracking-tight text-ink mt-1">
          Incident Management
        </h1>
        <p className="text-[12.5px] text-ink-secondary mt-1">
          An automatically registered incident is a pending review record — never a confirmed criminal case.
        </p>
      </div>

      <div className="grid lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 bg-white border border-canvas-border rounded-sm divide-y divide-canvas-border max-h-[680px] overflow-y-auto">
          {incidents.length === 0 ? (
            <EmptyState
              icon={ShieldAlert}
              title="No pending incidents"
              description="Incidents are automatically registered only when a real detection meets alert escalation criteria."
            />
          ) : (
            incidents.map((inc) => {
            const active = selected?.id === inc.id;
            return (
              <button
                key={inc.id}
                onClick={() => {
                  setSelected(inc);
                  setRemarks(inc.officer_remarks || "");
                }}
                className={`w-full text-left px-4 py-3.5 transition-colors ${active ? "bg-[#F5F5F3] border-l-2 border-l-[#0A0A0A]" : "hover:bg-[#F5F5F3]/40"}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className={`font-mono text-[11px] ${active ? "text-[#0A0A0A] font-medium" : "text-ink-secondary"}`}>{inc.reference_code}</span>
                  <StatusBadge status={inc.status} />
                </div>
                <div className={`text-[13px] font-medium mt-1 ${active ? "text-[#0A0A0A] font-semibold" : "text-ink"}`}>{inc.title}</div>
                <div className="text-[11px] mt-1 text-ink-tertiary">
                  {inc.category_name} · {formatDateTime(inc.created_at)}
                </div>
              </button>
            );
          })
          )}
        </div>

        <div className="lg:col-span-7">
          {!selected ? (
            <div className="bg-white border border-canvas-border rounded-sm p-10 text-center text-sm text-ink-secondary">
              Select an incident to inspect.
            </div>
          ) : (
            <div className="bg-white border border-canvas-border rounded-sm p-5 space-y-5">
              <div className="flex items-start justify-between gap-3 flex-wrap border-b border-canvas-border pb-4">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <ShieldAlert className="w-4 h-4 text-critical" />
                    <span className="font-mono text-[12px] text-ink-secondary">{selected.reference_code}</span>
                    <PriorityBadge priority={selected.priority} />
                    <StatusBadge status={selected.status} />
                  </div>
                  <h2 className="text-lg font-semibold text-ink mt-1.5">{selected.title}</h2>
                  <div className="text-[12px] text-ink-secondary mt-1">
                    Audio window: {formatDuration(selected.start_time_sec)}–{formatDuration(selected.end_time_sec)} · Registered {formatDateTime(selected.created_at)}
                  </div>
                </div>
                {selected.recording_id && (
                  <Link href={`/recordings?id=${selected.recording_id}`} className="px-3 py-1.5 text-[12px] font-medium bg-canvas border border-canvas-border hover:border-obsidian rounded-sm">
                    Inspect Source Audio
                  </Link>
                )}
              </div>

              <blockquote className="p-3.5 bg-canvas border-l-2 border-amberx text-[13.5px] text-ink">
                “{selected.transcript_excerpt}”
              </blockquote>

              <div className="text-[12px] bg-canvas p-3 border border-canvas-border rounded-sm font-mono text-ink-secondary">
                {JSON.stringify(selected.detection_metadata, null, 2)}
              </div>

              <div>
                <label className="block text-[11px] uppercase tracking-wider font-semibold text-ink-secondary mb-1.5">
                  Investigation Remarks
                </label>
                <textarea
                  value={remarks}
                  onChange={(e) => setRemarks(e.target.value)}
                  rows={3}
                  className="w-full px-3 py-2 bg-canvas border border-canvas-border rounded-sm text-sm focus:outline-none focus:border-obsidian"
                />
              </div>

              <div className="flex flex-wrap gap-2">
                <button disabled={saving} onClick={() => updateStatus("UNDER_INVESTIGATION")} className="px-3 py-1.5 text-[12.5px] font-medium bg-obsidian text-white rounded-sm">Start Investigation</button>
                <button disabled={saving} onClick={() => updateStatus("ESCALATED")} className="px-3 py-1.5 text-[12.5px] font-semibold bg-gradient-to-r from-[#E5B84B] to-[#C9962B] text-[#05070B] rounded-md hover:brightness-105 transition">Escalate</button>
                <button disabled={saving} onClick={() => updateStatus("CLOSED_ACTION_TAKEN")} className="px-3 py-1.5 text-[12.5px] font-medium bg-success text-white rounded-sm">Close (Action Taken)</button>
                <button disabled={saving} onClick={() => updateStatus("CLOSED_NO_ISSUE")} className="px-3 py-1.5 text-[12.5px] font-medium bg-canvas border border-canvas-border rounded-sm">Close (No Issue)</button>
                <button disabled={saving} onClick={() => updateStatus("FALSE_POSITIVE")} className="px-3 py-1.5 text-[12.5px] font-medium bg-critical-soft border border-critical/30 text-critical-dark rounded-sm">False Positive</button>
              </div>

              <div className="pt-4 border-t border-canvas-border">
                <div className="text-[11px] uppercase tracking-wider font-semibold text-ink-secondary mb-2">Review History</div>
                {selected.review_history.map((h, i) => (
                  <div key={i} className="text-[12px] py-1.5 border-b border-canvas-border/60 last:border-0 flex justify-between gap-2">
                    <div><span className="font-mono font-medium">{h.action}</span> — {h.note} ({h.actor})</div>
                    <span className="text-[11px] text-ink-tertiary whitespace-nowrap">{formatDateTime(h.timestamp)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

