"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  CheckCircle2,
  Clock,
  ExternalLink,
  Info,
  Play,
  Search,
  ShieldAlert,
  X,
} from "lucide-react";
import { apiFetch } from "@/lib/api";
import { formatDateTime, formatDuration } from "@/lib/format";
import { PriorityBadge, StatusBadge } from "@/components/Badges";
import { EmptyState } from "@/components/EmptyState";
import type { IncidentItem } from "@/types";

type StatusTab = "OPEN" | "ALL" | "IN_REVIEW" | "ESCALATED" | "CLOSED";

const CLOSED_STATUSES = new Set(["CLOSED_ACTION_TAKEN", "CLOSED_NO_ISSUE", "FALSE_POSITIVE", "RESOLVED"]);
const IN_REVIEW_STATUSES = new Set(["UNDER_INVESTIGATION", "UNDER_REVIEW", "ACKNOWLEDGED"]);

function cleanCaseTitle(rawTitle: string, fallbackCategory?: string): string {
  const cleaned = (rawTitle || "")
    .replace(/^Pending Review:\s*/i, "")
    .replace(/\s*\((?:CALL|REC)-[^)]+\)\s*$/i, "")
    .trim();
  return cleaned || fallbackCategory || "Flagged Incident";
}

function sourceRefFromTitle(rawTitle: string): string | null {
  const m = (rawTitle || "").match(/\(((?:CALL|REC)-[^)]+)\)/i);
  return m ? m[1] : null;
}

function humanActionLabel(raw: string): string {
  const map: Record<string, string> = {
    INCIDENT_REGISTERED: "Case registered",
    UNDER_INVESTIGATION: "Review started",
    ESCALATED: "Escalated to supervisor",
    CLOSED_ACTION_TAKEN: "Closed — action taken",
    CLOSED_NO_ISSUE: "Closed — no issue found",
    FALSE_POSITIVE: "Dismissed as false alarm",
  };
  return map[(raw || "").toUpperCase()] || (raw || "").replace(/_/g, " ").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

function humanContext(raw: unknown): { label: string; help: string } {
  const v = String(raw || "").toUpperCase();
  if (v === "DIRECT_INDICATOR") {
    return { label: "Direct wording match", help: "No negation, quote, or hypothetical cue found nearby." };
  }
  if (v === "REPORTED_SPEECH") {
    return { label: "Reported speech", help: "Speaker appears to be quoting someone else." };
  }
  if (v === "HYPOTHETICAL") {
    return { label: "Hypothetical / negated", help: "May be joking, negated, or talking conditionally." };
  }
  return { label: v ? v.replace(/_/g, " ").toLowerCase() : "Unclassified", help: "Review full audio context before deciding." };
}

function priorityDot(priority: string): string {
  const p = (priority || "").toUpperCase();
  if (p === "CRITICAL") return "bg-[#B42318]";
  if (p === "HIGH") return "bg-[#B54708]";
  return "bg-[#8A8F98]";
}

function highlightExcerpt(text: string, signals: string[]): React.ReactNode {
  const cleaned = Array.from(
    new Set(
      signals
        .flatMap((s) => s.split("+"))
        .map((s) => s.trim())
        .filter((s) => s.length >= 2)
    )
  ).sort((a, b) => b.length - a.length);
  if (!cleaned.length || !text) return text;
  const escaped = cleaned.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const parts = text.split(new RegExp(`(${escaped.join("|")})`, "gi"));
  if (parts.length <= 1) return text;
  const set = new Set(cleaned.map((s) => s.toLowerCase()));
  return parts.map((p, i) =>
    set.has(p.toLowerCase()) ? (
      <mark key={i} className="bg-[#FEF3F2] text-[#B42318] border border-[#FECDCA] px-1 rounded font-semibold not-italic">
        {p}
      </mark>
    ) : (
      <React.Fragment key={i}>{p}</React.Fragment>
    )
  );
}

export default function IncidentsPage() {
  const [incidents, setIncidents] = useState<IncidentItem[]>([]);
  const [selected, setSelected] = useState<IncidentItem | null>(null);
  const [remarks, setRemarks] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  // Filters for effortless scanning
  const [tab, setTab] = useState<StatusTab>("OPEN");
  const [priorityFilter, setPriorityFilter] = useState("ALL");
  const [search, setSearch] = useState("");

  useEffect(() => {
    apiFetch<IncidentItem[]>("/incidents").then((list) => {
      setIncidents(list);
      const firstOpen = list.find((i) => !CLOSED_STATUSES.has((i.status || "").toUpperCase()));
      const pick = firstOpen || list[0] || null;
      setSelected(pick);
      setRemarks(pick?.officer_remarks || "");
    });
  }, []);

  const counts = useMemo(() => {
    let open = 0;
    let urgent = 0;
    let escalated = 0;
    let closed = 0;
    for (const i of incidents) {
      const st = (i.status || "").toUpperCase();
      const pr = (i.priority || "").toUpperCase();
      if (CLOSED_STATUSES.has(st)) {
        closed += 1;
      } else {
        open += 1;
        if (pr === "CRITICAL" || pr === "HIGH") urgent += 1;
      }
      if (st === "ESCALATED") escalated += 1;
    }
    return { open, urgent, escalated, closed, total: incidents.length };
  }, [incidents]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return incidents.filter((inc) => {
      const st = (inc.status || "").toUpperCase();
      const pr = (inc.priority || "").toUpperCase();
      if (tab === "OPEN" && CLOSED_STATUSES.has(st)) return false;
      if (tab === "IN_REVIEW" && !IN_REVIEW_STATUSES.has(st)) return false;
      if (tab === "ESCALATED" && st !== "ESCALATED") return false;
      if (tab === "CLOSED" && !CLOSED_STATUSES.has(st)) return false;
      if (priorityFilter !== "ALL" && pr !== priorityFilter) return false;
      if (q) {
        const hay = `${inc.reference_code} ${inc.title} ${inc.category_name} ${inc.transcript_excerpt}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [incidents, tab, priorityFilter, search]);

  async function updateStatus(status: string) {
    if (!selected) return;
    setSaving(true);
    setFeedback(null);
    try {
      const updated = await apiFetch<IncidentItem>(`/incidents/${selected.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status, officer_remarks: remarks }),
      });
      setSelected(updated);
      setIncidents((prev) => prev.map((i) => (i.id === updated.id ? updated : i)));
      setFeedback({ kind: "ok", text: `Updated: ${humanActionLabel(status)}` });
    } catch (err) {
      setFeedback({ kind: "error", text: err instanceof Error ? err.message : "Could not update case." });
    } finally {
      setSaving(false);
    }
  }

  const meta = (selected?.detection_metadata || {}) as Record<string, unknown>;
  const matchedSignals = Array.isArray(meta.matched_signals) ? meta.matched_signals.map(String) : [];
  const ctxInfo = humanContext(meta.context_classification || meta.context_type);
  const confRaw = typeof meta.confidence === "number" ? meta.confidence : Number(meta.confidence);
  const confPct = Number.isFinite(confRaw) ? `${Math.round(confRaw * 100)}%` : null;
  const languageVal = meta.language_label || meta.language_code || meta.language;
  const explanation = meta.explanation || meta.reason;

  return (
    <div className="space-y-5 animate-p360-enter">
      {/* Header */}
      <div>
        <h1 className="font-display text-[26px] font-bold tracking-[-0.03em] text-[#141619]">
          Case Management
        </h1>
        <p className="text-[13px] text-[#575B62] mt-0.5">
          Pick an open case on the left, review the flagged quote, and record your decision.
        </p>
      </div>

      {/* Clickable Summary Bar */}
      <section className="bg-white border border-[#E2E2DB] rounded-xl overflow-hidden grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[#ECECE7]">
        {[
          { label: "Needs Action", value: counts.open, sub: "Pending & in review", cls: "text-[#141619]", onClick: () => setTab("OPEN") },
          { label: "High / Critical", value: counts.urgent, sub: "Open urgent cases", cls: counts.urgent > 0 ? "text-[#B42318]" : "text-[#141619]", onClick: () => { setTab("OPEN"); setPriorityFilter("CRITICAL"); } },
          { label: "Escalated", value: counts.escalated, sub: "Supervisor queue", cls: counts.escalated > 0 ? "text-[#B54708]" : "text-[#141619]", onClick: () => { setTab("ESCALATED"); setPriorityFilter("ALL"); } },
          { label: "Closed / Dismissed", value: counts.closed, sub: "Completed reviews", cls: "text-[#067647]", onClick: () => { setTab("CLOSED"); setPriorityFilter("ALL"); } },
        ].map((k) => (
          <button
            key={k.label}
            type="button"
            onClick={k.onClick}
            className="text-left px-5 py-4 hover:bg-[#FAFAF8] transition cursor-pointer"
          >
            <div className="text-[11px] font-medium uppercase tracking-[0.06em] text-[#7C8088]">{k.label}</div>
            <div className={`font-display text-[28px] font-semibold tabular-nums leading-none mt-2 ${k.cls}`}>{k.value}</div>
            <div className="text-[11.5px] text-[#7C8088] mt-1.5">{k.sub}</div>
          </button>
        ))}
      </section>

      {/* Filter & Search Bar */}
      <div className="p360-card p-3 flex flex-wrap items-center gap-2.5">
        <div className="inline-flex items-center bg-[#F4F4F0] p-0.5 rounded-md border border-[#E6E6DE] flex-wrap">
          {([
            { key: "OPEN", label: `Open (${counts.open})` },
            { key: "IN_REVIEW", label: "In Review" },
            { key: "ESCALATED", label: "Escalated" },
            { key: "CLOSED", label: `Closed (${counts.closed})` },
            { key: "ALL", label: `All (${counts.total})` },
          ] as Array<{ key: StatusTab; label: string }>).map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={`px-2.5 py-1 text-[12px] font-medium rounded transition cursor-pointer ${
                tab === t.key ? "bg-white text-[#141619] shadow-sm" : "text-[#575B62] hover:text-[#141619]"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <select
          value={priorityFilter}
          onChange={(e) => setPriorityFilter(e.target.value)}
          aria-label="Filter by priority"
          className="h-8 px-2.5 bg-[#FAFAF8] border border-[#E2E2DB] rounded-md text-[12px] text-[#3C4047]"
        >
          <option value="ALL">All priorities</option>
          <option value="CRITICAL">Critical only</option>
          <option value="HIGH">High only</option>
          <option value="MEDIUM">Medium only</option>
          <option value="LOW">Low only</option>
        </select>

        <div className="relative flex-1 min-w-[180px]">
          <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[#8A8F98]" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search case ID, word, or quote…"
            className="w-full h-8 pl-8 pr-7 bg-[#FAFAF8] border border-[#E2E2DB] rounded-md text-[12.5px] focus:bg-white focus:outline-none focus:border-[#141619]"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#8A8F98] hover:text-[#141619]"
              aria-label="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="grid lg:grid-cols-12 gap-5 items-start">
        {/* Left: Organized Case Queue */}
        <div className="lg:col-span-5 p360-card overflow-hidden">
          <div className="divide-y divide-[#F1F1EC] max-h-[calc(100vh-300px)] min-h-[340px] overflow-y-auto">
            {filtered.length === 0 ? (
              <EmptyState
                icon={ShieldAlert}
                title="No cases match these filters"
                description="Switch to All cases or clear your search to see everything."
              />
            ) : (
              filtered.map((inc) => {
                const active = selected?.id === inc.id;
                const srcRef = sourceRefFromTitle(inc.title);
                const cleanTitle = cleanCaseTitle(inc.title, inc.category_name);
                return (
                  <button
                    key={inc.id}
                    type="button"
                    onClick={() => {
                      setSelected(inc);
                      setRemarks(inc.officer_remarks || "");
                      setFeedback(null);
                    }}
                    className={`relative w-full text-left px-4 py-3.5 transition-colors cursor-pointer ${
                      active ? "bg-[#F6F6F2]" : "hover:bg-[#FAFAF8]"
                    }`}
                  >
                    {active && (
                      <span aria-hidden="true" className="absolute left-0 top-0 bottom-0 w-[2.5px] bg-[#141619]" />
                    )}

                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={`w-2 h-2 rounded-full shrink-0 ${priorityDot(inc.priority)}`} />
                        <span className={`text-[13px] truncate ${active ? "font-semibold text-[#141619]" : "font-medium text-[#2A2D32]"}`}>
                          {cleanTitle}
                        </span>
                      </div>
                      <StatusBadge status={inc.status} />
                    </div>

                    {inc.transcript_excerpt && (
                      <p className="mt-1 pl-4 text-[12.5px] text-[#575B62] line-clamp-1">
                        “{inc.transcript_excerpt}”
                      </p>
                    )}

                    <div className="mt-1.5 pl-4 flex items-center justify-between gap-2 text-[11px] text-[#8A8F98] font-mono tabular-nums">
                      <span className="truncate">
                        {inc.reference_code}
                        {srcRef ? ` · ${srcRef.replace(/^CALL-ASN-|^REC-/, "")}` : ""}
                      </span>
                      <span className="shrink-0">{formatDateTime(inc.created_at)}</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right: Clean Guided Detail Panel */}
        <div className="lg:col-span-7">
          {!selected ? (
            <div className="p360-card p-14 text-center text-[13px] text-[#7C8088]">
              Select a case from the list to review its quote and record an officer decision.
            </div>
          ) : (
            <div className="p360-card p-5 sm:p-6 space-y-5">
              {/* Case Header */}
              <div className="flex items-start justify-between gap-3 flex-wrap border-b border-[#ECECE7] pb-4">
                <div className="min-w-0 space-y-1.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono text-[11px] text-[#575B62] bg-[#F4F4F0] px-2 py-0.5 rounded">
                      {selected.reference_code}
                    </span>
                    <PriorityBadge priority={selected.priority} />
                    <StatusBadge status={selected.status} />
                  </div>
                  <h2 className="text-[19px] font-bold tracking-[-0.02em] text-[#141619]">
                    {cleanCaseTitle(selected.title, selected.category_name)}
                  </h2>
                  <div className="flex items-center gap-3 text-[12px] text-[#7C8088] tabular-nums">
                    <span>Clip {formatDuration(selected.start_time_sec)}–{formatDuration(selected.end_time_sec)}</span>
                    <span>·</span>
                    <span>{formatDateTime(selected.created_at)}</span>
                  </div>
                </div>

                {selected.recording_id && (
                  <Link
                    href={`/recordings?id=${selected.recording_id}&t=${Math.floor(selected.start_time_sec)}`}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-semibold bg-[#141619] hover:bg-[#252930] text-white rounded-md transition shrink-0"
                  >
                    <Play className="w-3 h-3 fill-current" /> Play Source Audio
                    <ExternalLink className="w-3 h-3 opacity-70" />
                  </Link>
                )}
              </div>

              {feedback && (
                <div
                  className={`px-3.5 py-2 rounded-md border text-[12.5px] flex items-center gap-2 ${
                    feedback.kind === "ok"
                      ? "bg-[#ECFDF3] border-[#ABEFC6] text-[#067647]"
                      : "bg-[#FEF3F2] border-[#FECDCA] text-[#B42318]"
                  }`}
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{feedback.text}</span>
                </div>
              )}

              {/* Step 1: Flagged Quote */}
              <div className="space-y-2">
                <div className="text-[11px] uppercase tracking-[0.06em] font-semibold text-[#7C8088]">
                  1 · What Was Said
                </div>
                <blockquote className="p-4 rounded-lg bg-[#FEF3F2]/40 border border-[#FECDCA]/70 border-l-[3px] border-l-[#B42318] text-[15px] leading-relaxed font-medium text-[#141619]">
                  “{highlightExcerpt(selected.transcript_excerpt, matchedSignals)}”
                </blockquote>
              </div>

              {/* Step 2: Plain-English Context Summary */}
              <div className="rounded-lg bg-[#FAFAF8] border border-[#E2E2DB] p-4 space-y-3">
                <div className="text-[11px] uppercase tracking-[0.06em] font-semibold text-[#7C8088]">
                  2 · Why It Was Flagged
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-[12.5px]">
                  <div>
                    <div className="text-[10.5px] text-[#7C8088]">Context</div>
                    <div className="font-semibold text-[#141619] mt-0.5">{ctxInfo.label}</div>
                  </div>
                  {languageVal ? (
                    <div>
                      <div className="text-[10.5px] text-[#7C8088]">Language</div>
                      <div className="font-semibold text-[#141619] mt-0.5">{String(languageVal)}</div>
                    </div>
                  ) : null}
                  {confPct ? (
                    <div>
                      <div className="text-[10.5px] text-[#7C8088]">Rule Score</div>
                      <div className="font-semibold text-[#141619] mt-0.5 tabular-nums">{confPct}</div>
                    </div>
                  ) : null}
                </div>

                {matchedSignals.length > 0 && (
                  <div className="flex items-center gap-1.5 flex-wrap pt-1">
                    <span className="text-[11.5px] text-[#575B62]">Matched terms:</span>
                    {matchedSignals.map((sig, i) => (
                      <span
                        key={i}
                        className="px-2 py-0.5 rounded bg-white border border-[#FECDCA] text-[#B42318] font-mono text-[11px] font-medium"
                      >
                        {sig}
                      </span>
                    ))}
                  </div>
                )}

                <div className="text-[11.5px] text-[#575B62] flex items-start gap-1.5 pt-2 border-t border-[#ECECE7]">
                  <Info className="w-3.5 h-3.5 text-[#9A7424] shrink-0 mt-0.5" />
                  <span>{explanation ? String(explanation) : ctxInfo.help}</span>
                </div>
              </div>

              {/* Step 3: Officer Remarks + Clear Action Buttons */}
              <div className="space-y-3">
                <label className="block text-[11px] uppercase tracking-[0.06em] font-semibold text-[#7C8088]">
                  3 · Record Officer Decision
                </label>
                <textarea
                  value={remarks}
                  onChange={(e) => setRemarks(e.target.value)}
                  rows={2}
                  placeholder="Write what you verified or the action taken (e.g. checked audio with supervisor)…"
                  className="w-full px-3 py-2 bg-[#FAFAF8] border border-[#E2E2DB] rounded-md text-[13px] focus:bg-white focus:outline-none focus:border-[#141619]"
                />
                <div className="flex flex-wrap gap-2">
                  <button
                    disabled={saving}
                    onClick={() => updateStatus("UNDER_INVESTIGATION")}
                    className="px-3.5 py-2 text-[12.5px] font-semibold bg-[#141619] hover:bg-[#252930] text-white rounded-md disabled:opacity-50 cursor-pointer"
                  >
                    Start Review
                  </button>
                  <button
                    disabled={saving}
                    onClick={() => updateStatus("ESCALATED")}
                    className="px-3.5 py-2 text-[12.5px] font-semibold bg-[#B54708] hover:bg-[#93370D] text-white rounded-md disabled:opacity-50 cursor-pointer"
                  >
                    Escalate
                  </button>
                  <button
                    disabled={saving}
                    onClick={() => updateStatus("CLOSED_ACTION_TAKEN")}
                    className="px-3.5 py-2 text-[12.5px] font-semibold bg-[#067647] hover:bg-[#05603A] text-white rounded-md disabled:opacity-50 cursor-pointer"
                  >
                    Close (Action Taken)
                  </button>
                  <button
                    disabled={saving}
                    onClick={() => updateStatus("CLOSED_NO_ISSUE")}
                    className="px-3.5 py-2 text-[12.5px] font-medium bg-white border border-[#E2E2DB] hover:bg-[#FAFAF8] text-[#3C4047] rounded-md disabled:opacity-50 cursor-pointer"
                  >
                    No Issue
                  </button>
                  <button
                    disabled={saving}
                    onClick={() => updateStatus("FALSE_POSITIVE")}
                    className="px-3.5 py-2 text-[12.5px] font-medium bg-[#FEF3F2] border border-[#FECDCA] hover:bg-[#FEE4E2] text-[#B42318] rounded-md disabled:opacity-50 cursor-pointer"
                  >
                    False Alarm
                  </button>
                </div>
              </div>

              {/* Clean Case Timeline */}
              {selected.review_history.length > 0 && (
                <div className="pt-4 border-t border-[#ECECE7] space-y-2.5">
                  <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-[0.06em] font-semibold text-[#7C8088]">
                    <Clock className="w-3.5 h-3.5" />
                    Timeline
                  </div>
                  <div className="space-y-2">
                    {selected.review_history.map((h, i) => (
                      <div key={i} className="flex items-start justify-between gap-3 text-[12px] py-1.5 border-b border-[#F4F4F0] last:border-0">
                        <div className="min-w-0">
                          <span className="font-semibold text-[#141619]">{humanActionLabel(h.action)}</span>
                          {h.note && <span className="text-[#575B62]"> — {h.note}</span>}
                          <div className="text-[11px] text-[#8A8F98] mt-0.5">{h.actor}</div>
                        </div>
                        <span className="text-[11px] text-[#8A8F98] whitespace-nowrap tabular-nums">
                          {formatDateTime(h.timestamp)}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
