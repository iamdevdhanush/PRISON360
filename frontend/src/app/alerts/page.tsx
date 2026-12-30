"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  Bell,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  Info,
  Play,
  Search,
  ShieldAlert,
  WifiOff,
  X,
} from "lucide-react";
import { apiFetch, getStoredToken, protectedAudioUrl, WS_BASE } from "@/lib/api";
import { formatDateTime, formatDuration } from "@/lib/format";
import { PriorityBadge, StatusBadge } from "@/components/Badges";
import { VoiceMemoButton } from "@/components/VoiceMemoButton";
import type { AlertItem, UserSummary } from "@/types";

type QueueTab = "NEEDS_REVIEW" | "ALL" | "ESCALATED" | "CONFIRMED" | "DISMISSED";

const REVIEWED_STATUSES = new Set(["CONFIRMED", "DISMISSED", "RESOLVED", "FALSE_POSITIVE"]);

function cleanAlertTitle(summary: string, category?: string): string {
  const cleaned = (summary || "")
    .replace(/\s+indicator\s+in\s+(?:CALL|REC)-.*$/i, "")
    .replace(/\s*\[en\s+translation\]\s*/gi, "")
    .trim();
  return cleaned || category || "Flagged Alert";
}

function shortSourceRef(raw?: string | null): string {
  if (!raw) return "—";
  return raw.replace(/^CALL-ASN-/, "Call ").replace(/^REC-/, "Rec ");
}

function priorityDot(priority: string): string {
  const p = (priority || "").toUpperCase();
  if (p === "CRITICAL") return "bg-[#DC2626]";
  if (p === "HIGH") return "bg-[#D97706]";
  return "bg-[#64748B]";
}

function humanSpeaker(raw: string): string {
  const low = (raw || "").toLowerCase();
  if (low.includes("prisoner")) return "Prisoner";
  if (low.includes("visitor")) return "Visitor";
  return raw || "Speaker";
}

function humanDecision(raw: string): string {
  const map: Record<string, string> = {
    ALERT_CREATED: "Alert created",
    CONFIRMED: "Confirmed by officer",
    DISMISSED: "Dismissed as false alarm",
    FALSE_POSITIVE: "Marked false alarm",
    ESCALATED: "Escalated for review",
    ACKNOWLEDGED: "Acknowledged",
    UNDER_REVIEW: "Under review",
    RESOLVED: "Resolved",
  };
  return map[(raw || "").toUpperCase()] || (raw || "").replace(/_/g, " ").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase());
}

export default function AlertsPage() {
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [officers, setOfficers] = useState<UserSummary[]>([]);
  const [selected, setSelected] = useState<AlertItem | null>(null);

  const [tab, setTab] = useState<QueueTab>("NEEDS_REVIEW");
  const [priorityFilter, setPriorityFilter] = useState("");
  const [search, setSearch] = useState("");

  const [remarks, setRemarks] = useState("");
  const [actionError, setActionError] = useState("");
  const [feedback, setFeedback] = useState("");
  const [saving, setSaving] = useState(false);
  const [dictPhrase, setDictPhrase] = useState("");
  const [dictMode, setDictMode] = useState<"FALSE_ALARM_NOTE" | "INDICATOR_PHRASE">("FALSE_ALARM_NOTE");
  const [dictMsg, setDictMsg] = useState("");
  const [dictOpen, setDictOpen] = useState(false);
  const [showWhy, setShowWhy] = useState(false);
  const [wsStatus, setWsStatus] = useState<"connected" | "reconnecting" | "disconnected">("reconnecting");
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (priorityFilter) params.set("priority", priorityFilter);
    if (search.trim()) params.set("search", search.trim());
    const list = await apiFetch<AlertItem[]>(`/alerts?${params.toString()}`);
    setAlerts(list);
    setSelected((curr) => {
      if (curr) {
        const updated = list.find((a) => a.id === curr.id);
        if (updated) return updated;
      }
      const firstOpen = list.find((a) => !REVIEWED_STATUSES.has((a.status || "").toUpperCase()));
      const pick = firstOpen || list[0] || null;
      if (pick && !curr) setRemarks(pick.officer_remarks || "");
      return pick;
    });
  }, [priorityFilter, search]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    apiFetch<UserSummary[]>("/users").then(setOfficers).catch(() => setOfficers([]));
  }, []);

  useEffect(() => {
    const token = getStoredToken();
    if (!token) return;
    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let closed = false;
    const connect = () => {
      if (closed) return;
      ws = new WebSocket(`${WS_BASE}/ws/alerts?token=${encodeURIComponent(token)}`);
      ws.onopen = () => {
        setWsStatus("connected");
        void load();
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg?.event === "alert.created" && msg?.data?.id) {
            const incoming = msg.data as AlertItem;
            setAlerts((prev) => (prev.some((a) => a.id === incoming.id) ? prev : [incoming, ...prev]));
          }
        } catch {
          // ignore
        }
        void load();
      };
      ws.onerror = () => setWsStatus("disconnected");
      ws.onclose = () => {
        setWsStatus(closed ? "disconnected" : "reconnecting");
        if (!closed) retry = setTimeout(connect, 2500);
      };
    };
    connect();
    async function submitRuleProposal(e: React.FormEvent) {
    e.preventDefault();
    if (!selected || dictPhrase.trim().length < 2) return;
    setDictMsg("");
    try {
      await apiFetch("/admin/rules/propose", {
        method: "POST",
        body: JSON.stringify({
          category_code: selected.category_code || "THREAT",
          language_code: "multi",
          phrase: dictPhrase.trim(),
          rule_type: dictMode,
          proposal_note: remarks.trim() || `Submitted from alert ${selected.id.slice(0, 8)}`,
        }),
      });
      setDictPhrase("");
      setDictMsg(
        dictMode === "FALSE_ALARM_NOTE"
          ? "False-alarm feedback sent for supervisor review (word stays active globally until reviewed)."
          : "Code-word proposal sent for supervisor approval."
      );
    } catch (err) {
      setDictMsg(err instanceof Error ? err.message : "Could not submit rule proposal.");
    }
  }

  return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      if (ws) ws.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const counts = useMemo(() => {
    let needs = 0;
    let critical = 0;
    let high = 0;
    let reviewed = 0;
    for (const a of alerts) {
      const st = (a.status || "").toUpperCase();
      const pr = (a.priority || "").toUpperCase();
      if (REVIEWED_STATUSES.has(st)) {
        reviewed += 1;
      } else {
        needs += 1;
        if (pr === "CRITICAL") critical += 1;
        if (pr === "HIGH") high += 1;
      }
    }
    return { needs, critical, high, reviewed, total: alerts.length };
  }, [alerts]);

  const visibleAlerts = useMemo(() => {
    return alerts.filter((a) => {
      const st = (a.status || "").toUpperCase();
      if (tab === "NEEDS_REVIEW" && REVIEWED_STATUSES.has(st)) return false;
      if (tab === "ESCALATED" && st !== "ESCALATED") return false;
      if (tab === "CONFIRMED" && st !== "CONFIRMED") return false;
      if (tab === "DISMISSED" && st !== "DISMISSED" && st !== "FALSE_POSITIVE") return false;
      return true;
    });
  }, [alerts, tab]);

  async function assignOfficer(userId: string) {
    if (!selected) return;
    setSaving(true);
    try {
      const updated = await apiFetch<AlertItem>(`/alerts/${selected.id}`, {
        method: "PATCH",
        body: JSON.stringify({ assigned_to_id: userId }),
      });
      setSelected(updated);
      setAlerts((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
      setFeedback("Officer assignment updated.");
    } finally {
      setSaving(false);
    }
  }

  async function applyAction(newStatus: string) {
    if (!selected) return;
    const reason = remarks.trim();
    if (reason.length < 3) {
      setActionError("Please enter a short reason (at least 3 characters) before saving.");
      return;
    }
    setActionError("");
    setFeedback("");
    setSaving(true);
    try {
      const updated = await apiFetch<AlertItem>(`/alerts/${selected.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: newStatus, officer_remarks: reason }),
      });
      setSelected(updated);
      setAlerts((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
      setFeedback(`Saved: ${humanDecision(newStatus)}`);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not save review decision.");
    } finally {
      setSaving(false);
    }
  }

  async function submitRuleProposal(e: React.FormEvent) {
    e.preventDefault();
    if (!selected || dictPhrase.trim().length < 2) return;
    setDictMsg("");
    try {
      await apiFetch("/admin/rules/propose", {
        method: "POST",
        body: JSON.stringify({
          category_code: selected.category_code || "THREAT",
          language_code: "multi",
          phrase: dictPhrase.trim(),
          rule_type: dictMode,
          proposal_note: remarks.trim() || `Submitted from alert ${selected.id.slice(0, 8)}`,
        }),
      });
      setDictPhrase("");
      setDictMsg(
        dictMode === "FALSE_ALARM_NOTE"
          ? "False-alarm feedback sent for supervisor review (word stays active globally until reviewed)."
          : "Code-word proposal sent for supervisor approval."
      );
    } catch (err) {
      setDictMsg(err instanceof Error ? err.message : "Could not submit rule proposal.");
    }
  }

  const audioRecId = selected?.audio_recording_id || selected?.recording_id || null;

  return (
    <div className="space-y-5 animate-p360-enter">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-[26px] font-bold tracking-[-0.03em] text-[#0F172A]">
            AI Alerts
          </h1>
          <p className="text-[13px] text-[#475569] mt-0.5">
            Listen to the flagged moment, check the surrounding lines, and confirm or dismiss.
          </p>
        </div>

        <span
          className={`px-2.5 py-1 rounded-full border text-[11.5px] font-medium inline-flex items-center gap-1.5 w-fit ${
            wsStatus === "connected"
              ? "bg-[#ECFDF5] border-[#A7F3D0] text-[#059669]"
              : "bg-[#FEF2F2] border-[#FECACA] text-[#DC2626]"
          }`}
        >
          {wsStatus === "connected" ? <Activity className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
          {wsStatus === "connected" ? "Live feed" : wsStatus === "reconnecting" ? "Reconnecting…" : "Offline"}
        </span>
      </div>

      {/* Clickable Semantic Multi-Color KPI Cards */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        {[
          {
            label: "Needs Review",
            value: counts.needs,
            sub: "Waiting for decision",
            icon: Bell,
            cardCls: "bg-gradient-to-br from-[#EFF6FF] via-white to-white border-[#BFDBFE] hover:border-[#60A5FA]",
            barCls: "bg-[#1D4ED8]",
            iconCls: "bg-[#DBEAFE] text-[#1D4ED8] border-[#BFDBFE]",
            labelCls: "text-[#1E40AF]",
            valueCls: "text-[#1E3A8A]",
            onClick: () => { setTab("NEEDS_REVIEW"); setPriorityFilter(""); },
          },
          {
            label: "Critical",
            value: counts.critical,
            sub: "Check first",
            icon: ShieldAlert,
            cardCls: "bg-gradient-to-br from-[#FEF2F2] via-white to-white border-[#FECACA] hover:border-[#F87171]",
            barCls: "bg-[#DC2626]",
            iconCls: "bg-[#FEE2E2] text-[#DC2626] border-[#FECACA]",
            labelCls: "text-[#991B1B]",
            valueCls: "text-[#B91C1C]",
            onClick: () => { setTab("NEEDS_REVIEW"); setPriorityFilter("CRITICAL"); },
          },
          {
            label: "High",
            value: counts.high,
            sub: "Important flags",
            icon: AlertTriangle,
            cardCls: "bg-gradient-to-br from-[#FFFBEB] via-white to-white border-[#FDE68A] hover:border-[#FBBF24]",
            barCls: "bg-[#D97706]",
            iconCls: "bg-[#FEF3C7] text-[#B45309] border-[#FDE68A]",
            labelCls: "text-[#92400E]",
            valueCls: "text-[#92400E]",
            onClick: () => { setTab("NEEDS_REVIEW"); setPriorityFilter("HIGH"); },
          },
          {
            label: "Reviewed",
            value: counts.reviewed,
            sub: "Confirmed or dismissed",
            icon: CheckCircle2,
            cardCls: "bg-gradient-to-br from-[#ECFDF5] via-white to-white border-[#A7F3D0] hover:border-[#34D399]",
            barCls: "bg-[#059669]",
            iconCls: "bg-[#D1FAE5] text-[#047857] border-[#A7F3D0]",
            labelCls: "text-[#065F46]",
            valueCls: "text-[#065F46]",
            onClick: () => { setTab("CONFIRMED"); setPriorityFilter(""); },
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

      {/* Clean Filter & Search Bar */}
      <div className="p360-card p-3 flex flex-wrap items-center gap-2.5">
        <div className="inline-flex items-center bg-[#F1F5F9] p-0.5 rounded-md border border-[#E2E8F0] flex-wrap">
          {([
            { key: "NEEDS_REVIEW", label: `Needs Review (${counts.needs})` },
            { key: "ESCALATED", label: "Escalated" },
            { key: "CONFIRMED", label: "Confirmed" },
            { key: "DISMISSED", label: "Dismissed" },
            { key: "ALL", label: `All (${counts.total})` },
          ] as Array<{ key: QueueTab; label: string }>).map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={`px-2.5 py-1 text-[12px] font-medium rounded transition cursor-pointer ${
                tab === t.key ? "bg-white text-[#0F172A] shadow-sm" : "text-[#475569] hover:text-[#0F172A]"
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
          className="h-8 px-2.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md text-[12px] text-[#334155]"
        >
          <option value="">All priorities</option>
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
            placeholder="Search alerts or spoken words…"
            className="w-full h-8 pl-8 pr-7 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md text-[12.5px] focus:bg-white focus:outline-none focus:border-[#0F172A]"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch("")}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#0F172A]"
              aria-label="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* Main Split Workspace */}
      <div className="grid lg:grid-cols-12 gap-5 items-start">
        {/* Left: Calm Scannable Queue */}
        <div className="lg:col-span-5 p360-card overflow-hidden">
          <div className="divide-y divide-[#F1F5F9] max-h-[calc(100vh-300px)] min-h-[340px] overflow-y-auto">
            {visibleAlerts.length === 0 ? (
              <div className="p-10 text-center space-y-1.5">
                <ShieldAlert className="w-6 h-6 text-[#B0B3B8] mx-auto" />
                <div className="text-[13px] font-medium text-[#334155]">No alerts in this queue</div>
                <p className="text-[12px] text-[#64748B]">Try switching tabs or clearing your filter.</p>
              </div>
            ) : (
              visibleAlerts.map((a) => {
                const active = selected?.id === a.id;
                return (
                  <button
                    key={a.id}
                    type="button"
                    onClick={() => {
                      setSelected(a);
                      setRemarks(a.officer_remarks || "");
                      setActionError("");
                      setFeedback("");
                      setShowWhy(false);
                    }}
                    className={`relative w-full text-left px-4 py-3.5 transition-colors cursor-pointer ${
                      active ? "bg-[#EFF6FF]" : "hover:bg-[#F8FAFC]"
                    }`}
                  >
                    {active && (
                      <span aria-hidden="true" className="absolute left-0 top-0 bottom-0 w-[2.5px] bg-[#0F172A]" />
                    )}

                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className={`w-2 h-2 rounded-full shrink-0 ${priorityDot(a.priority)}`} />
                        <span className={`text-[13px] truncate ${active ? "font-semibold text-[#0F172A]" : "font-medium text-[#1E293B]"}`}>
                          {cleanAlertTitle(a.summary, a.category_name)}
                        </span>
                      </div>
                      <StatusBadge status={a.status} />
                    </div>

                    <p className="mt-1 pl-4 text-[12.5px] text-[#475569] line-clamp-1">“{a.excerpt}”</p>

                    <div className="mt-1.5 pl-4 flex items-center justify-between gap-2 text-[11px] text-[#64748B] font-mono tabular-nums">
                      <span className="truncate">{shortSourceRef(a.call_id || a.conversation_id)}</span>
                      <span className="shrink-0">{formatDuration(a.timestamp_sec)}</span>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </div>

        {/* Right: Clear 3-Step Jailer Review Panel */}
        <div className="lg:col-span-7">
          {!selected ? (
            <div className="p360-card p-14 text-center text-[13px] text-[#64748B]">
              Select an alert from the list to inspect and record your decision.
            </div>
          ) : (
            <div className="p360-card p-5 sm:p-6 space-y-5">
              {/* Header */}
              <div className="flex items-start justify-between gap-3 flex-wrap border-b border-[#E2E8F0] pb-4">
                <div className="min-w-0 space-y-1.5">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono text-[11px] text-[#475569] bg-[#F1F5F9] px-2 py-0.5 rounded">
                      {selected.alert_code}
                    </span>
                    <PriorityBadge priority={selected.priority} />
                    <StatusBadge status={selected.status} />
                  </div>
                  <h2 className="text-[19px] font-bold tracking-[-0.02em] text-[#0F172A]">
                    {cleanAlertTitle(selected.summary, selected.category_name)}
                  </h2>
                  <div className="text-[12px] text-[#64748B] flex flex-wrap items-center gap-2 tabular-nums">
                    <span className="font-mono">{shortSourceRef(selected.call_id || selected.conversation_id)}</span>
                    <span>·</span>
                    <span>at {formatDuration(selected.timestamp_sec)}</span>
                    <span>·</span>
                    <span>{formatDateTime(selected.created_at)}</span>
                  </div>
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  {selected.recording_id && (
                    <Link
                      href={`/recordings?id=${selected.recording_id}&t=${selected.timestamp_sec}`}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-semibold bg-[#0F172A] hover:bg-[#252930] text-white rounded-md"
                    >
                      Open Recording <ExternalLink className="w-3 h-3 opacity-70" />
                    </Link>
                  )}
                  {selected.live_session_id && !selected.recording_id && (
                    <Link
                      href="/live"
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] text-[#0F172A] rounded-md"
                    >
                      Open Live Monitor
                    </Link>
                  )}
                </div>
              </div>

              {feedback && (
                <div className="px-3.5 py-2 rounded-md border border-[#A7F3D0] bg-[#ECFDF5] text-[#059669] text-[12.5px] flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{feedback}</span>
                </div>
              )}

              {/* Step 1: Flagged Quote + Audio */}
              <div className="space-y-2.5">
                <div className="text-[11px] uppercase tracking-[0.06em] font-semibold text-[#64748B]">
                  1 · Flagged Statement
                </div>
                <blockquote className="p-4 rounded-lg bg-[#FEF2F2]/40 border border-[#FECACA]/70 border-l-[3px] border-l-[#DC2626] text-[15px] leading-relaxed font-medium text-[#0F172A]">
                  “{selected.excerpt}”
                </blockquote>

                {audioRecId && (
                  <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] space-y-2">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => {
                          if (audioRef.current) {
                            audioRef.current.currentTime = selected.timestamp_sec;
                            audioRef.current.play().catch(() => {});
                          }
                        }}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-[#0F172A] text-white rounded-md text-[11.5px] font-medium cursor-pointer"
                      >
                        <Play className="w-3 h-3 fill-current" /> Play from {formatDuration(selected.timestamp_sec)}
                      </button>
                      <div className="flex items-center gap-3 text-[11.5px] font-medium text-[#475569]">
                        <Link href={`/recordings?id=${audioRecId}&t=${selected.timestamp_sec}`} className="hover:text-[#0F172A] hover:underline">
                          Verify hash →
                        </Link>
                        <Link href="/incidents" className="hover:text-[#0F172A] hover:underline">
                          View case →
                        </Link>
                      </div>
                    </div>
                    <audio ref={audioRef} controls preload="metadata" src={protectedAudioUrl(audioRecId)} className="w-full h-9" />
                  </div>
                )}
              </div>

              {/* Step 2: Officer Decision (Kept Above the Fold!) */}
              <div className="space-y-3 p-4 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-[11px] uppercase tracking-[0.06em] font-semibold text-[#64748B]">
                    2 · Your Decision (Reason Required)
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
                  className="w-full px-3 py-2 bg-white border border-[#E2E8F0] rounded-md text-[13px] focus:outline-none focus:border-[#0F172A]"
                  placeholder="Write a short note (min 3 chars), or tap Voice Memo…"
                />

                {actionError && <p className="text-[12px] font-medium text-[#DC2626]">{actionError}</p>}

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    disabled={saving}
                    onClick={() => applyAction("CONFIRMED")}
                    className="px-4 py-2 text-[12.5px] font-semibold bg-[#059669] hover:bg-[#05603A] text-white rounded-md disabled:opacity-50 cursor-pointer"
                  >
                    Confirm Flag
                  </button>
                  <button
                    disabled={saving}
                    onClick={() => applyAction("ESCALATED")}
                    className="px-4 py-2 text-[12.5px] font-semibold bg-[#D97706] hover:bg-[#93370D] text-white rounded-md disabled:opacity-50 cursor-pointer"
                  >
                    Escalate
                  </button>
                  <button
                    disabled={saving}
                    onClick={() => applyAction("DISMISSED")}
                    className="px-4 py-2 text-[12.5px] font-medium bg-[#FEF2F2] border border-[#FECACA] hover:bg-[#FEE4E2] text-[#DC2626] rounded-md disabled:opacity-50 cursor-pointer"
                  >
                    Dismiss
                  </button>

                  {officers.length > 0 && (
                    <select
                      value={selected.assigned_to_id || ""}
                      disabled={saving}
                      onChange={(e) => assignOfficer(e.target.value)}
                      aria-label="Assign officer"
                      className="ml-auto h-9 px-2.5 bg-white border border-[#E2E8F0] rounded-md text-[12px] text-[#334155]"
                    >
                      <option value="">Assign officer…</option>
                      {officers.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.full_name}
                        </option>
                      ))}
                    </select>
                  )}
                </div>

                <div className="pt-1 flex items-center justify-between gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setDictOpen((v) => !v);
                      setDictMsg("");
                    }}
                    className="text-[11.5px] font-medium text-[#4A4742] hover:text-[#111111] underline cursor-pointer"
                  >
                    {dictOpen ? "Close Dictionary Feedback" : "Propose Code-Word / Mark False Alarm"}
                  </button>
                </div>

                {dictOpen && (
                  <form onSubmit={submitRuleProposal} className="p-3 bg-white border border-[#D6D3CB] rounded-md space-y-2 text-[12px]">
                    <div className="font-semibold text-[#111111]">
                      Code-Word &amp; False-Alarm Feedback (Requires Authorised Reviewer Approval)
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <select
                        value={dictMode}
                        onChange={(e) => setDictMode(e.target.value as "FALSE_ALARM_NOTE" | "INDICATOR_PHRASE")}
                        className="px-2.5 py-1.5 bg-[#F7F5F0] border border-[#D6D3CB] rounded text-[12px]"
                      >
                        <option value="FALSE_ALARM_NOTE">Mark Phrase as False Alarm</option>
                        <option value="INDICATOR_PHRASE">Propose New Code-Word</option>
                      </select>
                      <input
                        value={dictPhrase}
                        onChange={(e) => setDictPhrase(e.target.value)}
                        placeholder="Enter phrase or slang term…"
                        className="flex-1 min-w-[160px] px-2.5 py-1.5 bg-white border border-[#D6D3CB] rounded text-[12px]"
                      />
                      <button type="submit" className="px-3 py-1.5 bg-[#111111] text-white text-[12px] font-medium rounded cursor-pointer">
                        Submit for Review
                      </button>
                    </div>
                    <p className="text-[11px] text-[#757068]">
                      Pending supervisor approval; never automatically disables keywords globally.
                    </p>
                    {dictMsg && <p className="text-[11.5px] font-medium text-[#1B6A4B]">{dictMsg}</p>}
                  </form>
                )}
              </div>

              {/* Step 3: Clean Nearby Conversation + Collapsible AI Technical Note */}
              {(selected.surrounding_segments?.length || selected.surrounding_context || selected.ai_explanation) && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] uppercase tracking-[0.06em] font-semibold text-[#64748B]">
                      3 · Nearby Conversation
                    </span>
                    {selected.ai_explanation && (
                      <button
                        type="button"
                        onClick={() => setShowWhy((v) => !v)}
                        className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#475569] hover:text-[#0F172A] cursor-pointer"
                      >
                        <Info className="w-3.5 h-3.5 text-[#0F172A]" />
                        {showWhy ? "Hide AI note" : "Why AI flagged this"}
                        {showWhy ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                      </button>
                    )}
                  </div>

                  {showWhy && selected.ai_explanation && (
                    <div className="p-3 rounded-md bg-[#FAFAF6] border border-[#E2E8F0] text-[12px] text-[#475569] leading-relaxed">
                      {selected.ai_explanation}
                    </div>
                  )}

                  {selected.surrounding_segments && selected.surrounding_segments.length > 0 ? (
                    <div className="border border-[#E2E8F0] rounded-lg divide-y divide-[#F1F5F9] overflow-hidden">
                      {selected.surrounding_segments.map((seg) => (
                        <div
                          key={seg.id}
                          className={`px-3.5 py-2.5 text-[13px] flex items-start gap-3 ${
                            seg.is_target
                              ? "bg-[#FEF2F2]/50 border-l-[2.5px] border-l-[#DC2626] font-medium text-[#0F172A]"
                              : "bg-white text-[#475569]"
                          }`}
                        >
                          <span className="font-mono text-[11px] text-[#64748B] pt-0.5 tabular-nums shrink-0">
                            {formatDuration(seg.start_time_sec)}
                          </span>
                          <div className="min-w-0 flex-1">
                            <span className="text-[11.5px] font-semibold text-[#0F172A] mr-2">
                              {humanSpeaker(seg.speaker_label)}
                            </span>
                            <span>{seg.text}</span>
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : selected.surrounding_context ? (
                    <p className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-[12.5px] text-[#475569] italic">
                      “{selected.surrounding_context}”
                    </p>
                  ) : null}
                </div>
              )}

              {/* Clean Review History */}
              {selected.history.length > 0 && (
                <div className="pt-4 border-t border-[#E2E8F0] space-y-2">
                  <div className="flex items-center gap-1.5 text-[11px] uppercase tracking-[0.06em] font-semibold text-[#64748B]">
                    <Clock className="w-3.5 h-3.5" />
                    History
                  </div>
                  <div className="space-y-1.5">
                    {selected.history.map((h, i) => (
                      <div key={i} className="text-[12px] flex items-start justify-between gap-3 py-1.5 border-b border-[#F1F5F9] last:border-0">
                        <div className="min-w-0">
                          <span className="font-semibold text-[#0F172A]">{humanDecision(h.decision || h.action)}</span>
                          {(h.reason || h.note) && <span className="text-[#475569]"> — {h.reason || h.note}</span>}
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
