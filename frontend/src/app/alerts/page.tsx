"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Activity, Bell, Play, Search, WifiOff } from "lucide-react";
import { apiFetch, getStoredToken, protectedAudioUrl, WS_BASE } from "@/lib/api";
import { formatDateTime, formatDuration } from "@/lib/format";
import { PriorityBadge, StatusBadge } from "@/components/Badges";
import { VoiceMemoButton } from "@/components/VoiceMemoButton";
import type { AlertItem, UserSummary } from "@/types";

const ALERT_STATUSES = ["", "NEW", "CONFIRMED", "ESCALATED", "DISMISSED", "ACKNOWLEDGED", "UNDER_REVIEW", "RESOLVED", "FALSE_POSITIVE"];
const PRIORITIES = ["", "CRITICAL", "HIGH", "MEDIUM", "LOW"];

export default function AlertsPage() {
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [officers, setOfficers] = useState<UserSummary[]>([]);
  const [selected, setSelected] = useState<AlertItem | null>(null);
  const [statusFilter, setStatusFilter] = useState("");
  const [priorityFilter, setPriorityFilter] = useState("");
  const [search, setSearch] = useState("");
  const [remarks, setRemarks] = useState("");
  const [actionError, setActionError] = useState("");
  const [saving, setSaving] = useState(false);
  const [dictPhrase, setDictPhrase] = useState("");
  const [dictMode, setDictMode] = useState<"FALSE_ALARM_NOTE" | "INDICATOR_PHRASE">("FALSE_ALARM_NOTE");
  const [dictMsg, setDictMsg] = useState("");
  const [dictOpen, setDictOpen] = useState(false);
  const [wsStatus, setWsStatus] = useState<"connected" | "reconnecting" | "disconnected">("reconnecting");
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const load = useCallback(async () => {
    const params = new URLSearchParams();
    if (statusFilter) params.set("status", statusFilter);
    if (priorityFilter) params.set("priority", priorityFilter);
    if (search) params.set("search", search);
    const list = await apiFetch<AlertItem[]>(`/alerts?${params.toString()}`);
    setAlerts(list);
    if (selected) {
      const updated = list.find((a) => a.id === selected.id);
      if (updated) setSelected(updated);
    } else if (list.length > 0) {
      setSelected(list[0]);
      setRemarks(list[0].officer_remarks || "");
    }
  }, [statusFilter, priorityFilter, search, selected]);

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusFilter, priorityFilter, search]);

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
        // Reload any alerts that arrived while disconnected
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
      ws.onerror = () => {
        setWsStatus("disconnected");
      };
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
    } finally {
      setSaving(false);
    }
  }

  async function applyAction(newStatus: string) {
    if (!selected) return;
    const reason = remarks.trim();
    if (reason.length < 3) {
      setActionError("Please enter a short reason (at least 3 characters) before recording your decision.");
      return;
    }
    setActionError("");
    setSaving(true);
    try {
      const updated = await apiFetch<AlertItem>(`/alerts/${selected.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: newStatus, officer_remarks: reason }),
      });
      setSelected(updated);
      setAlerts((prev) => prev.map((a) => (a.id === updated.id ? updated : a)));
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

  return (
    <div className="space-y-6">
      <div className="border-b border-canvas-border pb-4 flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">
            Alerts
          </h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`px-2.5 py-1.5 rounded-sm border text-[11.5px] font-semibold inline-flex items-center gap-1.5 ${
              wsStatus === "connected"
                ? "bg-[#EAF3ED] border-[#B6D6C1] text-[#254C33]"
                : "bg-[#FCECEC] border-[#EAC6C6] text-[#8A2424]"
            }`}
          >
            {wsStatus === "connected" ? <Activity className="w-3.5 h-3.5" /> : <WifiOff className="w-3.5 h-3.5" />}
            {wsStatus === "connected"
              ? "Live Alerts Connected"
              : wsStatus === "reconnecting"
                ? "Disconnected — Reconnecting…"
                : "Disconnected"}
          </span>
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-ink-tertiary" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search alerts…"
              className="pl-8 pr-3 py-1.5 bg-white border border-canvas-border rounded-sm text-[13px] w-48 focus:outline-none focus:border-obsidian"
            />
          </div>
          <select
            value={priorityFilter}
            onChange={(e) => setPriorityFilter(e.target.value)}
            className="px-2.5 py-1.5 bg-white border border-canvas-border rounded-sm text-[13px]"
          >
            {PRIORITIES.map((p) => (
              <option key={p} value={p}>{p || "All Priorities"}</option>
            ))}
          </select>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-2.5 py-1.5 bg-white border border-canvas-border rounded-sm text-[13px]"
          >
            {ALERT_STATUSES.map((s) => (
              <option key={s} value={s}>{s ? s.replace(/_/g, " ") : "All Statuses"}</option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 bg-white border border-canvas-border rounded-sm divide-y divide-canvas-border max-h-[680px] overflow-y-auto">
          {alerts.length === 0 ? (
            <div className="p-8 text-center text-sm text-ink-tertiary">No matching alerts found.</div>
          ) : (
            alerts.map((a) => {
              const active = selected?.id === a.id;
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

  return (
                <button
                  key={a.id}
                  onClick={() => {
                    setSelected(a);
                    setRemarks(a.officer_remarks || "");
                    setActionError("");
                  }}
                  className={`w-full text-left px-4 py-3.5 transition-colors ${active ? "bg-[#FAF6E6] border-l-2 border-l-[#4A5D3F]" : "hover:bg-[#FAF6E6]/40"}`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <PriorityBadge priority={a.priority} />
                      <span className={`font-mono text-[11px] ${active ? "text-[#36462E] font-medium" : "text-ink-secondary"}`}>{a.alert_code}</span>
                    </div>
                    <StatusBadge status={a.status} />
                  </div>
                  <div className={`text-[13px] font-medium mt-1.5 ${active ? "text-[#36462E] font-semibold" : "text-ink"}`}>
                    {a.summary}
                  </div>
                  <div className="text-[11.5px] mt-0.5 line-clamp-1 text-ink-secondary">
                    “{a.excerpt}”
                  </div>
                  <div className="text-[10.5px] font-mono text-ink-tertiary mt-1 flex items-center justify-between gap-2">
                    <span>{a.call_id || a.conversation_id || "—"}</span>
                    <span>{a.category_name} · {formatDuration(a.timestamp_sec)}</span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="lg:col-span-7">
          {!selected ? (
            <div className="bg-white border border-canvas-border rounded-sm p-12 text-center text-sm text-ink-secondary">
              Select an alert to review details and record officer remarks.
            </div>
          ) : (
            <div className="bg-white border border-canvas-border rounded-sm p-5 space-y-5">
              <div className="flex items-start justify-between gap-3 flex-wrap border-b border-canvas-border pb-4">
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <Bell className="w-4 h-4 text-amberx" />
                    <span className="font-mono text-[12px] text-ink-secondary">{selected.alert_code}</span>
                    <PriorityBadge priority={selected.priority} />
                    <StatusBadge status={selected.status} />
                  </div>
                  <h2 className="text-lg font-semibold text-ink mt-1.5">{selected.summary}</h2>
                  <div className="text-[12px] text-ink-secondary mt-1">
                    {selected.category_name} · Review Priority: <strong>{selected.priority}</strong> · Call/Conv ID:{" "}
                    <span className="font-mono font-semibold text-ink">{selected.call_id || selected.conversation_id || "—"}</span>{" "}
                    · Timestamp <strong>{formatDuration(selected.timestamp_sec)}</strong> · Created {formatDateTime(selected.created_at)}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  {selected.recording_id && (
                    <Link
                      href={`/recordings?id=${selected.recording_id}&t=${selected.timestamp_sec}`}
                      className="px-3 py-1.5 text-[12px] font-medium bg-canvas border border-canvas-border hover:border-obsidian rounded-sm"
                    >
                      Open Recording
                    </Link>
                  )}
                  {selected.live_session_id && !selected.recording_id && (
                    <Link
                      href="/live"
                      className="px-3 py-1.5 text-[12px] font-medium bg-canvas border border-canvas-border hover:border-obsidian rounded-sm"
                    >
                      Open Live Monitor
                    </Link>
                  )}
                </div>
              </div>

              <div className="space-y-3">
                <div>
                  <div className="text-[11px] uppercase tracking-wider font-semibold text-ink-secondary mb-1.5">
                    Flagged Transcript Excerpt
                  </div>
                  <blockquote className="p-3.5 bg-canvas-subtle border-l-2 border-critical text-[13.5px] leading-relaxed text-ink">
                    “{selected.excerpt}”
                  </blockquote>
                </div>

                {selected.ai_explanation && (
                  <div className="p-3 bg-[#FAF6E6] border border-[#E2DCC5] rounded-sm text-[12.5px] text-[#24372B]">
                    <span className="font-semibold text-[#36462E]">AI Explanation: </span>
                    {selected.ai_explanation}
                  </div>
                )}

                {selected.surrounding_segments && selected.surrounding_segments.length > 0 ? (
                  <div className="p-3 bg-canvas border border-canvas-border rounded-sm space-y-1.5">
                    <div className="text-[11px] uppercase tracking-wider font-semibold text-ink-secondary">
                      Surrounding Transcript Dialogue
                    </div>
                    <div className="space-y-1 text-[12px]">
                      {selected.surrounding_segments.map((seg) => (
                        <div
                          key={seg.id}
                          className={`px-2.5 py-1.5 rounded-sm ${
                            seg.is_target
                              ? "bg-[#FDF3F3] border-l-2 border-critical font-medium text-ink"
                              : "text-ink-secondary"
                          }`}
                        >
                          <span className="font-mono text-[11px] mr-2">[{formatDuration(seg.start_time_sec)}]</span>
                          <span className="font-semibold text-ink mr-1.5">{seg.speaker_label}:</span>
                          <span>{seg.text}</span>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : (
                  selected.surrounding_context && (
                    <div className="p-2.5 bg-canvas border border-canvas-border rounded-sm text-[12px] text-ink-secondary italic">
                      <span className="not-italic font-semibold text-ink">Surrounding Context: </span>
                      “{selected.surrounding_context}”
                    </div>
                  )
                )}
              </div>

              {/* Direct Evidence Audio & Chain-of-Custody Links */}
              {(selected.audio_recording_id || selected.recording_id) && (() => {
                const audioRecId = selected.audio_recording_id || selected.recording_id!;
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

  return (
                  <div className="p-4 bg-[#FAF6E6] border border-[#E2DCC5] rounded-sm space-y-2.5">
                    <div className="flex items-center justify-between gap-2 flex-wrap">
                      <span className="text-[11px] font-bold uppercase tracking-wider text-[#36462E]">
                        Attached Audio Evidence
                      </span>
                      <div className="flex items-center gap-2 text-[11.5px] font-medium">
                        <button
                          type="button"
                          onClick={() => {
                            if (audioRef.current) {
                              audioRef.current.currentTime = selected.timestamp_sec;
                              audioRef.current.play().catch(() => {});
                            }
                          }}
                          className="inline-flex items-center gap-1 px-2 py-0.5 bg-[#184029] text-white rounded-sm text-[11px]"
                        >
                          <Play className="w-3 h-3" /> Play from {formatDuration(selected.timestamp_sec)}
                        </button>
                        <Link href={`/recordings?id=${audioRecId}&t=${selected.timestamp_sec}`} className="text-[#4A5D3F] hover:underline">
                          Full Recording &amp; SHA-256 →
                        </Link>
                        <span className="text-canvas-border">|</span>
                        <Link href="/incidents" className="text-[#4A5D3F] hover:underline">
                          Case Record →
                        </Link>
                      </div>
                    </div>
                    <audio
                      ref={audioRef}
                      controls
                      preload="metadata"
                      src={protectedAudioUrl(audioRecId)}
                      className="w-full h-9"
                    />
                  </div>
                );
              })()}

              {/* Assign Officer for Further Review */}
              {officers.length > 0 && (
                <div className="flex flex-wrap items-center gap-2 text-[12.5px]">
                  <label className="font-semibold text-ink-secondary uppercase tracking-wider text-[11px]">
                    Assigned Officer:
                  </label>
                  <select
                    value={selected.assigned_to_id || ""}
                    disabled={saving}
                    onChange={(e) => assignOfficer(e.target.value)}
                    className="px-2.5 py-1.5 bg-canvas border border-canvas-border rounded-sm text-[12.5px]"
                  >
                    <option value="">Unassigned</option>
                    {officers.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.full_name} ({u.role?.code})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
                  <label className="block text-[11px] uppercase tracking-wider font-semibold text-ink-secondary">
                    Review Reason &amp; Officer Verification Notes (Required)
                  </label>
                  <VoiceMemoButton
                    onTranscript={(draft) => {
                      setRemarks((prev) => (prev.trim() ? `${prev.trim()} ${draft}` : draft));
                    }}
                  />
                </div>
                <textarea
                  required
                  value={remarks}
                  onChange={(e) => {
                    setRemarks(e.target.value);
                    if (actionError) setActionError("");
                  }}
                  rows={3}
                  className="w-full px-3 py-2 bg-canvas border border-canvas-border rounded-sm text-sm focus:outline-none focus:border-obsidian"
                  placeholder="Enter a short reason (min 3 chars) before confirming, dismissing, or escalating…"
                />
                {actionError && (
                  <p className="mt-1.5 text-[12px] font-medium text-critical-dark">{actionError}</p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button disabled={saving} onClick={() => applyAction("CONFIRMED")} className="px-3.5 py-1.5 text-[12.5px] font-semibold bg-success text-white rounded-md hover:opacity-95 disabled:opacity-50">Confirm Flag</button>
                <button disabled={saving} onClick={() => applyAction("DISMISSED")} className="px-3.5 py-1.5 text-[12.5px] font-semibold bg-critical-soft border border-critical/30 text-critical-dark rounded-md hover:bg-critical/15 disabled:opacity-50">Dismiss</button>
                <button disabled={saving} onClick={() => applyAction("ESCALATED")} className="px-3.5 py-1.5 text-[12.5px] font-semibold bg-[#B54708] text-white rounded-md hover:bg-[#93370D] transition disabled:opacity-50">Escalate for Further Review</button>
                <button
                  type="button"
                  onClick={() => {
                    setDictOpen((v) => !v);
                    setDictMsg("");
                  }}
                  className="ml-auto px-3 py-1.5 text-[12px] font-medium bg-canvas border border-canvas-border rounded-md hover:bg-canvas-subtle"
                >
                  {dictOpen ? "Close Dictionary Form" : "Propose Code-Word / Mark False Alarm"}
                </button>
              </div>

              {dictOpen && (
                <form onSubmit={submitRuleProposal} className="p-3.5 bg-canvas border border-canvas-border rounded-sm space-y-2.5 text-[12.5px]">
                  <div className="font-semibold text-ink">
                    Code-Word &amp; False-Alarm Feedback (Requires Authorised Reviewer Approval)
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <select
                      value={dictMode}
                      onChange={(e) => setDictMode(e.target.value as "FALSE_ALARM_NOTE" | "INDICATOR_PHRASE")}
                      className="px-2.5 py-1.5 bg-white border border-canvas-border rounded-sm text-[12px]"
                    >
                      <option value="FALSE_ALARM_NOTE">Mark Phrase as False Alarm</option>
                      <option value="INDICATOR_PHRASE">Propose New Code-Word</option>
                    </select>
                    <input
                      value={dictPhrase}
                      onChange={(e) => setDictPhrase(e.target.value)}
                      placeholder="Enter phrase or slang term…"
                      className="flex-1 min-w-[180px] px-2.5 py-1.5 bg-white border border-canvas-border rounded-sm text-[12px]"
                    />
                    <button type="submit" className="px-3 py-1.5 bg-obsidian text-white text-[12px] font-medium rounded-sm">
                      Submit for Review
                    </button>
                  </div>
                  <p className="text-[11px] text-ink-secondary">
                    Submitted changes remain pending until approved by a supervisor or administrator and never suppress words automatically everywhere.
                  </p>
                  {dictMsg && <p className="text-[12px] font-medium text-success-dark">{dictMsg}</p>}
                </form>
              )}

              <div className="pt-4 border-t border-canvas-border">
                <div className="text-[11px] uppercase tracking-wider font-semibold text-ink-secondary mb-2.5">
                  Review History
                </div>
                <div className="space-y-2">
                  {selected.history.map((h, i) => (
                    <div key={i} className="text-[12px] flex items-start justify-between gap-3 py-1.5 border-b border-canvas-border/60 last:border-0">
                      <div>
                        <span className="font-mono font-semibold text-ink">{h.decision || h.action}</span>
                        <span className="text-ink-secondary"> — {h.reason || h.note}</span>
                        <div className="text-[11px] text-ink-tertiary">
                          {h.actor}{h.officer_id ? ` (Officer ID: ${h.officer_id})` : ""}
                        </div>
                      </div>
                      <span className="text-[11px] text-ink-tertiary whitespace-nowrap">{formatDateTime(h.timestamp)}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

