"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  ExternalLink,
  FileAudio,
  FolderOpen,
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
import { VoiceMemoButton } from "@/components/VoiceMemoButton";
import type { IncidentItem } from "@/types";

type StatusTab = "OPEN" | "ALL" | "IN_REVIEW" | "ESCALATED" | "CLOSED";

const CLOSED_STATUSES = new Set(["CLOSED_ACTION_TAKEN", "CLOSED_NO_ISSUE", "FALSE_POSITIVE", "RESOLVED"]);
const IN_REVIEW_STATUSES = new Set(["UNDER_INVESTIGATION", "UNDER_REVIEW", "ACKNOWLEDGED"]);
const PRIO_RANK: Record<string, number> = { CRITICAL: 4, HIGH: 3, MEDIUM: 2, LOW: 1, INFO: 0 };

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
  if (p === "CRITICAL") return "bg-[#DC2626]";
  if (p === "HIGH") return "bg-[#D97706]";
  return "bg-[#64748B]";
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
      <mark key={i} className="bg-[#FEF2F2] text-[#DC2626] border border-[#FECACA] px-1 rounded font-semibold not-italic">
        {p}
      </mark>
    ) : (
      <React.Fragment key={i}>{p}</React.Fragment>
    )
  );
}

interface CaseGroup {
  key: string;
  label: string;
  recordingId?: string | null;
  topPriority: string;
  openCount: number;
  items: IncidentItem[];
}

export default function IncidentsPage() {
  const [incidents, setIncidents] = useState<IncidentItem[]>([]);
  const [selected, setSelected] = useState<IncidentItem | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>({});
  const [remarks, setRemarks] = useState("");
  const [actionError, setActionError] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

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
      if (pick) {
        const gKey = pick.recording_id || pick.live_session_id || sourceRefFromTitle(pick.title) || pick.id;
        setExpandedGroups({ [gKey]: true });
      }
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
      if (CLOSED_STATUSES.has(st)) closed += 1;
      else {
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

  // Group cases into a clean expandable Recording -> Flagged Moments tree!
  const groups = useMemo<CaseGroup[]>(() => {
    const map = new Map<string, CaseGroup>();
    for (const inc of filtered) {
      const srcRef = sourceRefFromTitle(inc.title);
      const key = inc.recording_id || inc.live_session_id || srcRef || inc.id;
      const label = srcRef || (inc.recording_id ? `Recording ${inc.recording_id.slice(0, 8)}` : "Call Session");
      let grp = map.get(key);
      if (!grp) {
        grp = {
          key,
          label,
          recordingId: inc.recording_id,
          topPriority: inc.priority,
          openCount: 0,
          items: [],
        };
        map.set(key, grp);
      }
      grp.items.push(inc);
      if (!CLOSED_STATUSES.has((inc.status || "").toUpperCase())) grp.openCount += 1;
      if ((PRIO_RANK[inc.priority] || 0) > (PRIO_RANK[grp.topPriority] || 0)) {
        grp.topPriority = inc.priority;
      }
    }
    const arr = Array.from(map.values());
    for (const g of arr) {
      g.items.sort((a, b) => (a.start_time_sec || 0) - (b.start_time_sec || 0));
    }
    arr.sort((a, b) => {
      const pr = (PRIO_RANK[b.topPriority] || 0) - (PRIO_RANK[a.topPriority] || 0);
      if (pr !== 0) return pr;
      return b.openCount - a.openCount;
    });
    return arr;
  }, [filtered]);

  async function updateStatus(status: string) {
    if (!selected) return;
    setActionError("");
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
      const msg = err instanceof Error ? err.message : "Could not update case.";
      setActionError(msg);
      setFeedback({ kind: "error", text: msg });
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
    <div className="space-y-5">
      <div>
        <div className="flex items-center gap-2.5 flex-wrap">
          <h1 className="font-display text-[26px] font-bold tracking-[-0.03em] text-[#0F172A]">
            Case Management
          </h1>
          <span className="px-2.5 py-0.5 rounded-full bg-white border border-[#E2E8F0] text-[11.5px] font-medium text-[#475569] tabular-nums">
            {groups.length} call group{groups.length !== 1 ? "s" : ""} · {filtered.length} case{filtered.length !== 1 ? "s" : ""}
          </span>
        </div>
        <p className="text-[13px] text-[#64748B] mt-1">
          Cases are grouped by recording. Expand a recording to review each flagged timestamp and record a decision.
        </p>
      </div>

      {/* Clickable Semantic Multi-Color KPI Cards */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        {[
          {
            label: "Needs Action",
            value: counts.open,
            sub: "Open across calls",
            icon: FolderOpen,
            cardCls: "bg-gradient-to-br from-[#EFF6FF] via-white to-white border-[#BFDBFE] hover:border-[#60A5FA]",
            barCls: "bg-[#1D4ED8]",
            iconCls: "bg-[#DBEAFE] text-[#1D4ED8] border-[#BFDBFE]",
            labelCls: "text-[#1E40AF]",
            valueCls: "text-[#1E3A8A]",
            onClick: () => { setTab("OPEN"); setPriorityFilter("ALL"); },
          },
          {
            label: "High / Critical",
            value: counts.urgent,
            sub: "Priority queue",
            icon: AlertTriangle,
            cardCls: "bg-gradient-to-br from-[#FEF2F2] via-white to-white border-[#FECACA] hover:border-[#F87171]",
            barCls: "bg-[#DC2626]",
            iconCls: "bg-[#FEE2E2] text-[#DC2626] border-[#FECACA]",
            labelCls: "text-[#991B1B]",
            valueCls: "text-[#B91C1C]",
            onClick: () => { setTab("OPEN"); setPriorityFilter("CRITICAL"); },
          },
          {
            label: "Escalated",
            value: counts.escalated,
            sub: "Supervisor queue",
            icon: ArrowUpRight,
            cardCls: "bg-gradient-to-br from-[#FFFBEB] via-white to-white border-[#FDE68A] hover:border-[#FBBF24]",
            barCls: "bg-[#D97706]",
            iconCls: "bg-[#FEF3C7] text-[#B45309] border-[#FDE68A]",
            labelCls: "text-[#92400E]",
            valueCls: "text-[#92400E]",
            onClick: () => { setTab("ESCALATED"); setPriorityFilter("ALL"); },
          },
          {
            label: "Closed / Dismissed",
            value: counts.closed,
            sub: "Completed reviews",
            icon: CheckCircle2,
            cardCls: "bg-gradient-to-br from-[#ECFDF5] via-white to-white border-[#A7F3D0] hover:border-[#34D399]",
            barCls: "bg-[#059669]",
            iconCls: "bg-[#D1FAE5] text-[#047857] border-[#A7F3D0]",
            labelCls: "text-[#065F46]",
            valueCls: "text-[#065F46]",
            onClick: () => { setTab("CLOSED"); setPriorityFilter("ALL"); },
          },
        ].map((k) => {
          const Icon = k.icon;
          return (
            <button
              key={k.label}
              type="button"
              onClick={k.onClick}
              className={`relative overflow-hidden text-left rounded-xl border px-4 py-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:shadow-[0_6px_16px_-8px_rgba(15,23,42,0.16)] hover:-translate-y-0.5 transition-all cursor-pointer group ${k.cardCls}`}
            >
              <span aria-hidden="true" className={`absolute top-0 left-0 right-0 h-[3px] ${k.barCls}`} />
              <div className="flex items-start justify-between gap-2">
                <div className={`text-[11.5px] font-bold uppercase tracking-[0.06em] ${k.labelCls}`}>{k.label}</div>
                <span className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 transition-transform group-hover:scale-105 ${k.iconCls}`}>
                  <Icon className="w-4 h-4" />
                </span>
              </div>
              <div className={`font-display text-[34px] font-extrabold tracking-[-0.04em] tabular-nums leading-none mt-2 ${k.valueCls}`}>{k.value}</div>
              <div className="text-[12px] font-medium text-[#475569] mt-2">{k.sub}</div>
            </button>
          );
        })}
      </section>

      {/* Filter & Search Bar */}
      <div className="p360-card p-3 flex flex-wrap items-center gap-2.5">
        <div className="inline-flex items-center bg-[#F1F5F9] p-0.5 rounded-lg flex-wrap">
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
              className={`px-2.5 py-1 text-[12px] font-medium rounded-md transition cursor-pointer ${
                tab === t.key ? "bg-white text-[#0F172A] shadow-sm font-semibold" : "text-[#64748B] hover:text-[#0F172A]"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <select
          value={priorityFilter}
          onChange={(e) => setPriorityFilter(e.target.value)}
          className="h-8 px-2.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg text-[12px] text-[#334155]"
        >
          <option value="ALL">All priorities</option>
          <option value="CRITICAL">Critical only</option>
          <option value="HIGH">High only</option>
          <option value="MEDIUM">Medium only</option>
          <option value="LOW">Low only</option>
        </select>

        <div className="relative flex-1 min-w-[180px]">
          <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[#64748B]" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search case ID, recording, or quote…"
            className="w-full h-8 pl-8 pr-7 bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg text-[12.5px] focus:bg-white focus:outline-none focus:border-[#1D4ED8]"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#0F172A]"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Main Split Tree + Guided Review Panel */}
      <div className="grid lg:grid-cols-12 gap-5 items-start">
        {/* Left: Recording-Grouped Expandable Tree */}
        <div className="lg:col-span-5 p360-card overflow-hidden">
          <div className="max-h-[calc(100vh-280px)] min-h-[360px] overflow-y-auto divide-y divide-[#E2E8F0]">
            {groups.length === 0 ? (
              <EmptyState
                icon={ShieldAlert}
                title="No cases match these filters"
                description="Switch to All cases or clear your search to see everything."
              />
            ) : (
              groups.map((grp) => {
                const isExpanded = Boolean(expandedGroups[grp.key]);
                return (
                  <div key={grp.key} className="bg-white">
                    {/* Parent Recording Tree Node */}
                    <button
                      type="button"
                      onClick={() => setExpandedGroups((p) => ({ ...p, [grp.key]: !p[grp.key] }))}
                      className={`w-full px-4 py-3 flex items-center justify-between gap-2.5 text-left transition cursor-pointer ${
                        isExpanded ? "bg-[#F8FAFC]" : "hover:bg-[#F8FAFC]"
                      }`}
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        {isExpanded ? (
                          <ChevronDown className="w-4 h-4 text-[#1D4ED8] shrink-0" />
                        ) : (
                          <ChevronRight className="w-4 h-4 text-[#94A3B8] shrink-0" />
                        )}
                        <FileAudio className={`w-4 h-4 shrink-0 ${isExpanded ? "text-[#1D4ED8]" : "text-[#64748B]"}`} />
                        <div className="min-w-0">
                          <div className="font-mono text-[12px] font-semibold text-[#0F172A] truncate">
                            {grp.label}
                          </div>
                          <div className="text-[11px] text-[#64748B] tabular-nums">
                            {grp.items.length} case{grp.items.length !== 1 ? "s" : ""} · {grp.openCount} open
                          </div>
                        </div>
                      </div>

                      <PriorityBadge priority={grp.topPriority} />
                    </button>

                    {/* Child Cases */}
                    {isExpanded && (
                      <div className="ml-6 border-l border-[#E2E8F0] divide-y divide-[#F1F5F9]">
                        {grp.items.map((inc) => {
                          const active = selected?.id === inc.id;
                          return (
                            <button
                              key={inc.id}
                              type="button"
                              onClick={() => {
                                setSelected(inc);
                                setRemarks(inc.officer_remarks || "");
                                setFeedback(null);
                              }}
                              className={`relative w-full text-left pl-4 pr-4 py-2.5 transition cursor-pointer ${
                                active ? "bg-[#EFF6FF]" : "hover:bg-[#F8FAFC]"
                              }`}
                            >
                              {active && (
                                <span aria-hidden="true" className="absolute -left-px top-0 bottom-0 w-[2px] bg-[#1D4ED8]" />
                              )}
                              <div className="flex items-center justify-between gap-2">
                                <div className="flex items-center gap-2 min-w-0">
                                  <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${priorityDot(inc.priority)}`} />
                                  <span className="font-mono text-[11px] font-semibold text-[#475569] shrink-0">
                                    {formatDuration(inc.start_time_sec)}
                                  </span>
                                  <span className={`text-[12.5px] truncate ${active ? "font-semibold text-[#1D4ED8]" : "font-medium text-[#0F172A]"}`}>
                                    {cleanCaseTitle(inc.title, inc.category_name)}
                                  </span>
                                </div>
                                <StatusBadge status={inc.status} />
                              </div>
                              {inc.transcript_excerpt && (
                                <p className="mt-1 text-[12px] text-[#64748B] line-clamp-1 pl-3.5">
                                  “{inc.transcript_excerpt}”
                                </p>
                              )}
                            </button>
                          );
                        })}
                        {grp.recordingId && (
                          <div className="pl-4 pr-4 py-2 bg-[#F8FAFC]/70">
                            <Link
                              href={`/recordings/${grp.recordingId}`}
                              className="inline-flex items-center gap-1 text-[11.5px] font-semibold text-[#1D4ED8] hover:underline"
                            >
                              Open full recording &amp; AI report <ExternalLink className="w-3 h-3" />
                            </Link>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>

        {/* Right: Clean Guided Officer Review Panel */}
        <div className="lg:col-span-7">
          {!selected ? (
            <div className="p360-card p-14 text-center text-[13px] text-[#64748B]">
              Expand a recording on the left and select a case to review its quote and record a decision.
            </div>
          ) : (
            <div className="p360-card p-5 sm:p-6 space-y-5">
              <div className="flex items-start justify-between gap-3 flex-wrap border-b border-[#E2E8F0] pb-4">
                <div className="min-w-0 space-y-1.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono text-[11px] text-[#475569] bg-[#F1F5F9] px-2 py-0.5 rounded-md">
                      {selected.reference_code}
                    </span>
                    <PriorityBadge priority={selected.priority} />
                    <StatusBadge status={selected.status} />
                  </div>
                  <h2 className="font-display text-[19px] font-bold tracking-[-0.02em] text-[#0F172A]">
                    {cleanCaseTitle(selected.title, selected.category_name)}
                  </h2>
                  <div className="flex items-center gap-3 text-[12px] text-[#64748B] tabular-nums">
                    <span>Clip {formatDuration(selected.start_time_sec)}–{formatDuration(selected.end_time_sec)}</span>
                    <span>·</span>
                    <span>{formatDateTime(selected.created_at)}</span>
                  </div>
                </div>

                {selected.recording_id && (
                  <Link
                    href={`/recordings/${selected.recording_id}?t=${Math.floor(selected.start_time_sec)}`}
                    className="h-9 px-3.5 inline-flex items-center gap-1.5 text-[12.5px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg shadow-[0_1px_2px_rgba(29,78,216,0.25)] transition shrink-0"
                  >
                    <Play className="w-3 h-3 fill-current" /> Play Clip
                    <ExternalLink className="w-3 h-3 opacity-80" />
                  </Link>
                )}
              </div>

              {feedback && (
                <div
                  className={`px-3.5 py-2 rounded-lg border text-[12.5px] flex items-center gap-2 ${
                    feedback.kind === "ok"
                      ? "bg-[#ECFDF5] border-[#A7F3D0] text-[#059669]"
                      : "bg-[#FEF2F2] border-[#FECACA] text-[#DC2626]"
                  }`}
                >
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{feedback.text}</span>
                </div>
              )}

              <div className="space-y-2">
                <div className="text-[11px] uppercase tracking-[0.06em] font-semibold text-[#64748B]">
                  1 · What Was Said
                </div>
                <blockquote className="p-4 rounded-xl bg-[#FEF2F2]/40 border border-[#FECACA] border-l-[3px] border-l-[#DC2626] text-[15px] leading-relaxed font-medium text-[#0F172A]">
                  “{highlightExcerpt(selected.transcript_excerpt, matchedSignals)}”
                </blockquote>
              </div>

              <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] p-4 space-y-3">
                <div className="text-[11px] uppercase tracking-[0.06em] font-semibold text-[#64748B]">
                  2 · Why It Was Flagged
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-[12.5px]">
                  <div>
                    <div className="text-[10.5px] text-[#64748B]">Context</div>
                    <div className="font-semibold text-[#0F172A] mt-0.5">{ctxInfo.label}</div>
                  </div>
                  {languageVal ? (
                    <div>
                      <div className="text-[10.5px] text-[#64748B]">Language</div>
                      <div className="font-semibold text-[#0F172A] mt-0.5">{String(languageVal)}</div>
                    </div>
                  ) : null}
                  {confPct ? (
                    <div>
                      <div className="text-[10.5px] text-[#64748B]">Rule Score</div>
                      <div className="font-semibold text-[#0F172A] mt-0.5 tabular-nums">{confPct}</div>
                    </div>
                  ) : null}
                </div>

                {matchedSignals.length > 0 && (
                  <div className="flex items-center gap-1.5 flex-wrap pt-1">
                    <span className="text-[11.5px] text-[#475569]">Matched terms:</span>
                    {matchedSignals.map((sig, i) => (
                      <span
                        key={i}
                        className="px-2 py-0.5 rounded bg-white border border-[#FECACA] text-[#DC2626] font-mono text-[11px] font-medium"
                      >
                        {sig}
                      </span>
                    ))}
                  </div>
                )}

                <div className="text-[11.5px] text-[#475569] flex items-start gap-1.5 pt-2 border-t border-[#E2E8F0]">
                  <Info className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0 mt-0.5" />
                  <span>{explanation ? String(explanation) : ctxInfo.help}</span>
                </div>
              </div>

              {/* End-to-End Case & Dual Sign-Off Trace */}
              <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg p-3.5 space-y-2 text-[12px]">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-[11px] uppercase tracking-[0.06em] font-semibold text-[#64748B]">
                    Case Trace &amp; Escalation Sign-Off
                  </span>
                  {selected.status === "ESCALATED" && (
                    <span className="px-2 py-0.5 rounded bg-[#FFFAEB] border border-[#FEDF89] text-[#B54708] text-[11px] font-medium">
                      Requires 2nd authorised officer to close
                    </span>
                  )}
                </div>
                <div className="grid sm:grid-cols-3 gap-2.5 text-[11.5px]">
                  <div className="bg-white border border-[#E2E8F0] rounded p-2">
                    <div className="text-[#64748B]">1. Origin Source</div>
                    <div className="font-medium text-[#0F172A] mt-0.5">
                      {selected.recording_id
                        ? `Recording (${selected.recording_id.slice(0, 8)}…)`
                        : selected.live_session_id
                        ? `Live Call (${selected.live_session_id.slice(0, 8)}…)`
                        : "Manual / Alert Link"}
                    </div>
                  </div>
                  <div className="bg-white border border-[#E2E8F0] rounded p-2">
                    <div className="text-[#64748B]">2. Escalation Decision</div>
                    <div className="font-medium text-[#0F172A] mt-0.5">
                      {selected.escalated_by_name
                        ? `${selected.escalated_by_name} · ${formatDateTime(selected.escalated_at)}`
                        : "Not escalated"}
                    </div>
                  </div>
                  <div className="bg-white border border-[#E2E8F0] rounded p-2">
                    <div className="text-[#64748B]">3. Second-Officer Closure</div>
                    <div className="font-medium text-[#0F172A] mt-0.5">
                      {selected.closure_approved_by_name
                        ? `${selected.closure_approved_by_name} · ${formatDateTime(selected.closure_approved_at)}`
                        : selected.status.startsWith("CLOSED") || selected.status === "FALSE_POSITIVE"
                        ? "Closed without escalation"
                        : "Pending"}
                    </div>
                  </div>
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="block text-[11px] uppercase tracking-[0.06em] font-semibold text-[#64748B]">
                    3 · Record Officer Decision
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
                  rows={2}
                  placeholder="Write or dictate what you verified or the action taken (Kannada or English)…"
                  className="w-full px-3 py-2 bg-[#F8FAFC] border border-[#CBD5E1] rounded-lg text-[13px] focus:bg-white focus:outline-none focus:border-[#1D4ED8]"
                />
                {actionError && (
                  <p className="text-[12px] font-medium text-[#DC2626]">{actionError}</p>
                )}
                <div className="flex flex-wrap gap-2">
                  <button
                    disabled={saving}
                    onClick={() => updateStatus("UNDER_INVESTIGATION")}
                    className="px-3.5 py-2 text-[12.5px] font-semibold bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg disabled:opacity-50 cursor-pointer"
                  >
                    Start Review
                  </button>
                  <button
                    disabled={saving}
                    onClick={() => updateStatus("ESCALATED")}
                    className="px-3.5 py-2 text-[12.5px] font-semibold bg-[#D97706] hover:bg-[#B45309] text-white rounded-lg disabled:opacity-50 cursor-pointer"
                  >
                    Escalate
                  </button>
                  <button
                    disabled={saving}
                    onClick={() => updateStatus("CLOSED_ACTION_TAKEN")}
                    className="px-3.5 py-2 text-[12.5px] font-semibold bg-[#059669] hover:bg-[#047857] text-white rounded-lg disabled:opacity-50 cursor-pointer"
                  >
                    Close (Action Taken)
                  </button>
                  <button
                    disabled={saving}
                    onClick={() => updateStatus("CLOSED_NO_ISSUE")}
                    className="px-3.5 py-2 text-[12.5px] font-medium bg-white border border-[#CBD5E1] hover:bg-[#F8FAFC] text-[#334155] rounded-lg disabled:opacity-50 cursor-pointer"
                  >
                    No Issue
                  </button>
                  <button
                    disabled={saving}
                    onClick={() => updateStatus("FALSE_POSITIVE")}
                    className="px-3.5 py-2 text-[12.5px] font-medium bg-[#FEF2F2] border border-[#FECACA] hover:bg-[#FEE2E2] text-[#DC2626] rounded-lg disabled:opacity-50 cursor-pointer"
                  >
                    False Alarm
                  </button>
                </div>
              </div>

              {selected.review_history.length > 0 && (
                <div className="pt-4 border-t border-[#E2E8F0] space-y-2.5">
                  <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-[0.06em] font-semibold text-[#64748B]">
                    <Clock className="w-3.5 h-3.5" /> Timeline
                  </div>
                  <div className="space-y-2">
                    {selected.review_history.map((h, i) => (
                      <div key={i} className="flex items-start justify-between gap-3 text-[12px] py-1.5 border-b border-[#F1F5F9] last:border-0">
                        <div className="min-w-0">
                          <span className="font-semibold text-[#0F172A]">{humanActionLabel(h.action)}</span>
                          {h.note && <span className="text-[#475569]"> — {h.note}</span>}
                          <div className="text-[11px] text-[#64748B] mt-0.5">{h.actor}</div>
                        </div>
                        <span className="text-[11px] text-[#64748B] whitespace-nowrap tabular-nums">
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
