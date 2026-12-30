"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ShieldAlert } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { formatDateTime, formatDuration } from "@/lib/format";
import { PriorityBadge, StatusBadge } from "@/components/Badges";
import { EmptyState } from "@/components/EmptyState";
import { VoiceMemoButton } from "@/components/VoiceMemoButton";
import type { IncidentItem } from "@/types";

function renderMetaSummary(meta: Record<string, unknown> | null | undefined) {
  const m = meta || {};
  const category = m.category_name || m.category_code || m.category;
  const context = m.context_classification || m.context_type;
  const confidenceRaw = typeof m.confidence === "number" ? m.confidence : Number(m.confidence);
  const confidence = Number.isFinite(confidenceRaw) ? `${Math.round(confidenceRaw * 100)}%` : null;
  const language = m.language_label || m.language_code || m.language;
  const explanation = m.explanation || m.reason;
  const matched = Array.isArray(m.matched_signals) ? m.matched_signals.join(", ") : null;

  const items = [
    category ? { label: "Category", value: String(category) } : null,
    context ? { label: "Context", value: String(context).replace(/_/g, " ") } : null,
    confidence ? { label: "Confidence", value: confidence } : null,
    language ? { label: "Language", value: String(language) } : null,
  ].filter(Boolean) as Array<{ label: string; value: string }>;

  if (items.length === 0 && !explanation && !matched) return null;

  return (
    <div className="bg-[#FAFAF8] border border-[#E2E2DB] rounded-md p-3.5 space-y-2.5">
      {items.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {items.map((item) => (
            <div key={item.label}>
              <div className="text-[10.5px] uppercase tracking-wider font-semibold text-[#7C8088]">
                {item.label}
              </div>
              <div className="text-[12.5px] font-medium text-[#141619] mt-0.5">{item.value}</div>
            </div>
          ))}
        </div>
      )}
      {explanation ? (
        <div className="pt-2 border-t border-[#ECECE7] text-[12.5px] text-[#3C4047]">
          <span className="font-semibold text-[#141619]">Reason: </span>
          {String(explanation)}
        </div>
      ) : null}
      {matched ? (
        <div className="text-[12px] text-[#575B62]">
          <span className="font-semibold text-[#141619]">Matched words: </span>
          {matched}
        </div>
      ) : null}
    </div>
  );
}

export default function IncidentsPage() {
  const [incidents, setIncidents] = useState<IncidentItem[]>([]);
  const [selected, setSelected] = useState<IncidentItem | null>(null);
  const [remarks, setRemarks] = useState("");
  const [actionError, setActionError] = useState("");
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
    setActionError("");
    setSaving(true);
    try {
      const updated = await apiFetch<IncidentItem>(`/incidents/${selected.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status, officer_remarks: remarks }),
      });
      setSelected(updated);
      setIncidents((prev) => prev.map((i) => (i.id === updated.id ? updated : i)));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not update case status.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="border-b border-canvas-border pb-3.5">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Case Management</h1>
        <p className="text-[13px] text-ink-secondary mt-0.5">
          Review flagged incidents and update case actions.
        </p>
      </div>

      <div className="grid lg:grid-cols-12 gap-5">
        <div className="lg:col-span-5 bg-white border border-canvas-border rounded-md divide-y divide-canvas-border max-h-[680px] overflow-y-auto">
          {incidents.length === 0 ? (
            <EmptyState
              icon={ShieldAlert}
              title="No open cases"
              description="Flagged incidents will appear here for review."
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
                    setActionError("");
                  }}
                  className={`w-full text-left px-4 py-3.5 transition-colors ${
                    active ? "bg-[#F5F5F3] border-l-2 border-l-[#0A0A0A]" : "hover:bg-[#F5F5F3]/40"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className={`font-mono text-[11px] ${active ? "text-[#0A0A0A] font-medium" : "text-ink-secondary"}`}>
                      {inc.reference_code}
                    </span>
                    <StatusBadge status={inc.status} />
                  </div>
                  <div className={`text-[13px] font-medium mt-1 ${active ? "text-[#0A0A0A] font-semibold" : "text-ink"}`}>
                    {inc.title}
                  </div>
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
            <div className="bg-white border border-canvas-border rounded-md p-10 text-center text-sm text-ink-secondary">
              Select a case to view details.
            </div>
          ) : (
            <div className="bg-white border border-canvas-border rounded-md p-5 space-y-5">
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
                    {formatDuration(selected.start_time_sec)}–{formatDuration(selected.end_time_sec)} · {formatDateTime(selected.created_at)}
                  </div>
                </div>
                {selected.recording_id && (
                  <Link
                    href={`/recordings?id=${selected.recording_id}&t=${Math.floor(selected.start_time_sec)}`}
                    className="px-3 py-1.5 text-[12px] font-medium bg-canvas border border-canvas-border hover:border-obsidian rounded-md"
                  >
                    Play Source Audio
                  </Link>
                )}
              </div>

              <div>
                <div className="text-[11px] uppercase tracking-wider font-semibold text-ink-secondary mb-1.5">
                  Statement
                </div>
                <blockquote className="p-3.5 bg-canvas border-l-2 border-amberx text-[13.5px] text-ink">
                  “{selected.transcript_excerpt}”
                </blockquote>
              </div>

              {renderMetaSummary(selected.detection_metadata)}

              {/* End-to-End Case & Dual Sign-Off Trace */}
              <div className="bg-canvas border border-canvas-border rounded-md p-3.5 space-y-2 text-[12px]">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-[11px] uppercase tracking-wider font-semibold text-ink-secondary">
                    Case Trace &amp; Escalation Sign-Off
                  </span>
                  {selected.status === "ESCALATED" && (
                    <span className="px-2 py-0.5 rounded bg-[#FFFAEB] border border-[#FEDF89] text-[#B54708] text-[11px] font-medium">
                      Requires 2nd authorised officer to close
                    </span>
                  )}
                </div>
                <div className="grid sm:grid-cols-3 gap-2.5 text-[11.5px]">
                  <div className="bg-white border border-canvas-border rounded p-2">
                    <div className="text-ink-tertiary">1. Origin Source</div>
                    <div className="font-medium text-ink mt-0.5">
                      {selected.recording_id
                        ? `Recording (${selected.recording_id.slice(0, 8)}…)`
                        : selected.live_session_id
                        ? `Live Call (${selected.live_session_id.slice(0, 8)}…)`
                        : "Manual / Alert Link"}
                    </div>
                  </div>
                  <div className="bg-white border border-canvas-border rounded p-2">
                    <div className="text-ink-tertiary">2. Escalation Decision</div>
                    <div className="font-medium text-ink mt-0.5">
                      {selected.escalated_by_name
                        ? `${selected.escalated_by_name} · ${formatDateTime(selected.escalated_at)}`
                        : "Not escalated"}
                    </div>
                  </div>
                  <div className="bg-white border border-canvas-border rounded p-2">
                    <div className="text-ink-tertiary">3. Second-Officer Closure</div>
                    <div className="font-medium text-ink mt-0.5">
                      {selected.closure_approved_by_name
                        ? `${selected.closure_approved_by_name} · ${formatDateTime(selected.closure_approved_at)}`
                        : selected.status.startsWith("CLOSED") || selected.status === "FALSE_POSITIVE"
                        ? "Closed without escalation"
                        : "Pending"}
                    </div>
                  </div>
                </div>
              </div>

              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                  <label className="block text-[11px] uppercase tracking-wider font-semibold text-ink-secondary">
                    Officer Remarks
                  </label>
                  <VoiceMemoButton
                    onTranscript={(draft) => {
                      setRemarks((prev) => (prev.trim() ? `${prev.trim()} ${draft}` : draft));
                    }}
                  />
                </div>
                <textarea
                  value={remarks}
                  onChange={(e) => {
                    setRemarks(e.target.value);
                    if (actionError) setActionError("");
                  }}
                  rows={3}
                  placeholder="Type or dictate remarks in Kannada or English, then review before saving…"
                  className="w-full px-3 py-2 bg-canvas border border-canvas-border rounded-md text-sm focus:outline-none focus:border-obsidian"
                />
                {actionError && (
                  <p className="mt-1.5 text-[12px] font-medium text-critical-dark">{actionError}</p>
                )}
              </div>

              <div className="flex flex-wrap gap-2">
                <button disabled={saving} onClick={() => updateStatus("UNDER_INVESTIGATION")} className="px-3.5 py-1.5 text-[12.5px] font-medium bg-obsidian text-white rounded-md">
                  Start Review
                </button>
                <button disabled={saving} onClick={() => updateStatus("ESCALATED")} className="px-3.5 py-1.5 text-[12.5px] font-medium bg-amberx text-white rounded-md">
                  Escalate
                </button>
                <button disabled={saving} onClick={() => updateStatus("CLOSED_ACTION_TAKEN")} className="px-3.5 py-1.5 text-[12.5px] font-medium bg-success text-white rounded-md">
                  Close Case
                </button>
                <button disabled={saving} onClick={() => updateStatus("CLOSED_NO_ISSUE")} className="px-3.5 py-1.5 text-[12.5px] font-medium bg-canvas border border-canvas-border rounded-md">
                  No Issue
                </button>
                <button disabled={saving} onClick={() => updateStatus("FALSE_POSITIVE")} className="px-3.5 py-1.5 text-[12.5px] font-medium bg-critical-soft border border-critical/30 text-critical-dark rounded-md">
                  Dismiss Flag
                </button>
              </div>

              {selected.review_history.length > 0 && (
                <div className="pt-4 border-t border-canvas-border">
                  <div className="text-[11px] uppercase tracking-wider font-semibold text-ink-secondary mb-2">
                    Case History
                  </div>
                  {selected.review_history.map((h, i) => (
                    <div key={i} className="text-[12px] py-1.5 border-b border-canvas-border/60 last:border-0 flex justify-between gap-2">
                      <div>
                        <span className="font-mono font-medium">{h.action}</span> — {h.note} ({h.actor})
                      </div>
                      <span className="text-[11px] text-ink-tertiary whitespace-nowrap">{formatDateTime(h.timestamp)}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
