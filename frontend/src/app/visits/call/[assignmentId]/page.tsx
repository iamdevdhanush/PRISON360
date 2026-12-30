"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  Activity,
  AlertTriangle,
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  Info,
  MessageSquare,
  PhoneCall,
  PhoneOff,
  Radio,
  Send,
  ShieldAlert,
  Smartphone,
} from "lucide-react";
import { apiFetch, WS_BASE } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { TranscriptLine } from "@/components/TranscriptLine";

interface CallSegment {
  id: string;
  speaker_label: string;
  language_code: string;
  language_label: string;
  text: string;
  start_time_sec: number;
  end_time_sec: number;
  is_flagged: boolean;
  asr_confidence?: number | null;
  created_at: string;
}

interface CallDetection {
  id: string;
  category_code: string;
  category_name: string;
  priority: string;
  context_classification: string;
  confidence: number;
  evidence_strength: string;
  explanation: string;
  matched_signals: string[];
}

interface CallAlert {
  id: string;
  alert_code: string;
  category_name: string;
  priority: string;
  status: string;
  summary: string;
  excerpt: string;
  timestamp_sec: number;
  created_at: string;
}

interface TranscriptEntry {
  segment: CallSegment;
  detection: CallDetection | null;
  alert: CallAlert | null;
  engine: string;
}

interface CallStateRes {
  assignment: {
    id: string;
    assignment_code: string;
    room_number: string;
    room_location: string;
    prisoner_name: string;
    prisoner_code: string;
    prisoner_block?: string;
    prisoner_cell?: string;
    visitor_name: string;
    visitor_code?: string;
    visitor_relationship?: string;
    constable_name?: string;
    constable_badge?: string;
    reassignment_notice?: string | null;
    status: string;
  };
  is_legal_visit?: boolean;
  monitoring_allowed?: boolean;
  saved_recording_id?: string | null;
  session_code?: string;
  session_status: string;
  started_at?: string | null;
  ended_at?: string | null;
  duration_seconds?: number;
  chunks_received: number;
  presence: {
    prisoner_connected: boolean;
    visitor_connected: boolean;
    monitor_count: number;
    call_status: string;
  };
  asr_engine: {
    provider?: string;
    model_size?: string;
    note?: string;
  };
  items: TranscriptEntry[];
}

interface JoinLinksRes {
  prisoner_path: string;
  visitor_path: string;
  kiosk_prisoner_path?: string | null;
  kiosk_visitor_path?: string | null;
  live_session_id: string;
  session_code: string;
}

const CONTEXT_BADGE: Record<string, string> = {
  DIRECT_INDICATOR: "bg-[#FCECEC] text-[#8A2424] border-[#E5B4B4]",
  REPORTED_SPEECH: "bg-[#FEF2DA] text-[#8A4D09] border-[#EBD2A0]",
  HYPOTHETICAL: "bg-[#DFECF7] text-[#1F5C8B] border-[#B6CFE6]",
  ROUTINE_CONTEXT: "bg-[#EAF3ED] text-[#254C33] border-[#B6D6C1]",
};

function fmtMMSS(totalSec: number): string {
  const s = Math.max(0, Math.floor(totalSec));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

export default function JuryCallMonitorPage() {
  const params = useParams<{ assignmentId: string }>();
  const assignmentId = params?.assignmentId || "";
  const { token } = useAuth();

  const [state, setState] = useState<CallStateRes | null>(null);
  const [joinLinks, setJoinLinks] = useState<JoinLinksRes | null>(null);
  const [items, setItems] = useState<TranscriptEntry[]>([]);
  const [presence, setPresence] = useState({
    prisoner_connected: false,
    visitor_connected: false,
    monitor_count: 0,
    call_status: "WAITING",
  });
  const [copiedRole, setCopiedRole] = useState<"prisoner" | "visitor" | null>(null);
  const [statusNote, setStatusNote] = useState("");
  const [asrWarning, setAsrWarning] = useState("");
  const [endedAt, setEndedAt] = useState<string | null>(null);
  const [callDurationSec, setCallDurationSec] = useState(0);
  const [error, setError] = useState("");
  const [helpAlert, setHelpAlert] = useState("");
  const [savedRecordingId, setSavedRecordingId] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);

  // Optional manual test input (for verifying contextual suppression/flagging offline)
  const [manualSpeaker, setManualSpeaker] = useState<"prisoner" | "visitor">("prisoner");
  const [manualLang, setManualLang] = useState("auto");
  const [manualText, setManualText] = useState("");
  const [manualBusy, setManualBusy] = useState(false);
  const [txFilter, setTxFilter] = useState<"all" | "flagged">("all");

  const listRef = useRef<HTMLDivElement | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  const fmtTime = (sec: number) => {
    const s = Math.max(0, Math.floor(sec || 0));
    const m = Math.floor(s / 60);
    const rem = s % 60;
    return `${String(m).padStart(2, "0")}:${String(rem).padStart(2, "0")}`;
  };

  const refreshStateOnly = useCallback(async () => {
    if (!assignmentId) return;
    try {
      const st = await apiFetch<CallStateRes>(`/calls/${encodeURIComponent(assignmentId)}/state`);
      setState(st);
      setItems(st.items || []);
      setPresence(st.presence);
    } catch {
      // silent during background fallback poll
    }
  }, [assignmentId]);

  const loadState = useCallback(async () => {
    if (!assignmentId) return;
    try {
      const [st, links] = await Promise.all([
        apiFetch<CallStateRes>(`/calls/${encodeURIComponent(assignmentId)}/state`),
        apiFetch<JoinLinksRes>(`/calls/${encodeURIComponent(assignmentId)}/join-links`, { method: "POST" }),
      ]);
      setState(st);
      setItems(st.items || []);
      setPresence(st.presence);
      setJoinLinks(links);
      if (st.saved_recording_id) setSavedRecordingId(st.saved_recording_id);
      if (st.ended_at) setEndedAt(st.ended_at);
      if (st.duration_seconds) setCallDurationSec(st.duration_seconds);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load live call monitor.");
    }
  }, [assignmentId]);

  useEffect(() => {
    loadState();
  }, [loadState]);

  useEffect(() => {
    if (!assignmentId || !token) return;
    let ws: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let closed = false;

    const connect = () => {
      if (closed) return;
      ws = new WebSocket(
        `${WS_BASE}/ws/call/${encodeURIComponent(assignmentId)}?role=monitor&token=${encodeURIComponent(token)}`
      );
      ws.onopen = () => {
        setWsConnected(true);
        if (pingTimer) clearInterval(pingTimer);
        pingTimer = setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "ping" }));
          }
        }, 20000);
        // Load any missed transcripts or alerts that occurred while disconnected
        void loadState();
      };
      ws.onclose = () => {
        setWsConnected(false);
        if (pingTimer) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        if (!closed) retryTimer = setTimeout(connect, 2000);
      };
      ws.onmessage = (ev) => {
        try {
          const data = JSON.parse(ev.data);
          if (data.type === "call.state") {
            setPresence({
              prisoner_connected: Boolean(data.prisoner_connected),
              visitor_connected: Boolean(data.visitor_connected),
              monitor_count: Number(data.monitor_count || 0),
              call_status: data.call_status || "WAITING",
            });
          } else if (data.type === "call.transcript" && data.item) {
            setItems((prev) => {
              if (prev.some((x) => x.segment.id === data.item.segment.id)) return prev;
              return [...prev, data.item];
            });
            setStatusNote("");
          } else if (data.type === "call.status" && data.note) {
            setStatusNote(data.note);
            if (data.status === "FAILED" || data.status === "TRANSCRIPTION_PENDING") {
              setAsrWarning(data.note);
            }
          } else if (data.type === "call.ended") {
            setPresence((p) => ({ ...p, call_status: "STOPPED" }));
            if (data.ended_at) setEndedAt(data.ended_at);
            if (typeof data.duration_seconds === "number") setCallDurationSec(data.duration_seconds);
            if (data.saved_recording_id) setSavedRecordingId(data.saved_recording_id);
            setStatusNote("Call session ended.");
          } else if (data.type === "call.help" && data.message) {
            setHelpAlert(String(data.message));
          } else if (data.type === "call.reassigned") {
            void loadState();
          }
        } catch {
          // ignore
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (pingTimer) clearInterval(pingTimer);
      if (retryTimer) clearTimeout(retryTimer);
      if (ws) ws.close();
    };
  }, [assignmentId, token]);

  // Scroll only inside the transcript container (never yank the whole page header off-screen)
  useEffect(() => {
    if (listRef.current) {
      listRef.current.scrollTop = listRef.current.scrollHeight;
    }
  }, [items.length]);

  // Fallback poll while WebSocket is disconnected so transcripts/presence never stay stale
  useEffect(() => {
    if (!assignmentId || wsConnected) return;
    const t = setInterval(refreshStateOnly, 4000);
    return () => clearInterval(t);
  }, [assignmentId, wsConnected, refreshStateOnly]);

  // Live ticking call duration while CALL_ACTIVE
  useEffect(() => {
    if (presence.call_status !== "CALL_ACTIVE") return;
    const t = setInterval(() => setCallDurationSec((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [presence.call_status]);

  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const prisonerUrl = joinLinks ? `${origin}${joinLinks.prisoner_path}` : "";
  const visitorUrl = joinLinks ? `${origin}${joinLinks.visitor_path}` : "";

  async function copyUrl(role: "prisoner" | "visitor", url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopiedRole(role);
      setTimeout(() => setCopiedRole((c) => (c === role ? null : c)), 2000);
    } catch {
      // ignore
    }
  }

  async function endCall() {
    if (!assignmentId) return;
    try {
      await apiFetch(`/calls/${encodeURIComponent(assignmentId)}/stop`, { method: "POST" });
      setStatusNote("Call ended by supervisor.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to stop call.");
    }
  }

  async function submitManual(e: React.FormEvent) {
    e.preventDefault();
    if (!manualText.trim()) return;
    setManualBusy(true);
    try {
      await apiFetch(`/calls/${encodeURIComponent(assignmentId)}/analyze-text`, {
        method: "POST",
        body: JSON.stringify({
          text: manualText.trim(),
          speaker_role: manualSpeaker,
          language: manualLang,
          start_time_sec: items.length * 5,
          end_time_sec: items.length * 5 + 5,
        }),
      });
      setManualText("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Analysis failed.");
    } finally {
      setManualBusy(false);
    }
  }

  const isLocalhostOrigin =
    typeof window !== "undefined" &&
    (window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1");
  const roomCodeForKiosk = state?.assignment.room_number || "MR-01";
  const kioskPrisonerUrl = origin
    ? `${origin}${joinLinks?.kiosk_prisoner_path || `/booth/${encodeURIComponent(roomCodeForKiosk)}/prisoner`}`
    : "";
  const kioskVisitorUrl = origin
    ? `${origin}${joinLinks?.kiosk_visitor_path || `/booth/${encodeURIComponent(roomCodeForKiosk)}/visitor`}`
    : "";

  const flaggedAlerts = items.filter((x) => x.alert !== null);
  const asrProvider = state?.asr_engine?.provider || "sarvam";
  const asrModel = state?.asr_engine?.model_size || "saaras:v4";
  const asrMode = (state?.asr_engine as { mode?: string } | undefined)?.mode || "codemix";

  return (
    <div className="space-y-5">
      {/* Top Header */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div>
          <Link href="/visits" className="text-[12px] text-slate-500 hover:text-slate-900 inline-flex items-center gap-1 mb-1">
            <ArrowLeft className="w-3.5 h-3.5" /> Back to Visits
          </Link>
          <h1 className="font-display text-[24px] font-bold text-[#0B1120] flex items-center gap-2">
            <PhoneCall className="w-5 h-5 text-[#C9962B]" />
            Live Booth Call {state?.assignment.assignment_code ? `· ${state.assignment.assignment_code}` : ""}
          </h1>
          <p className="text-[13px] text-slate-500">
            {state
              ? `${state.assignment.prisoner_name} (${state.assignment.prisoner_code}) ↔ ${state.assignment.visitor_name} · Room ${state.assignment.room_number}`
              : "Loading visit details…"}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`px-3 py-1.5 rounded-full text-[12px] font-semibold inline-flex items-center gap-1.5 border ${
              presence.call_status === "CALL_ACTIVE"
                ? "bg-emerald-50 text-emerald-700 border-emerald-200"
                : "bg-amber-50 text-amber-700 border-amber-200"
            }`}
          >
            <Radio className="w-3.5 h-3.5" />
            {presence.call_status}
          </span>
          <span
            className={`px-3 py-1.5 rounded-full text-[12px] font-medium border ${
              wsConnected
                ? "bg-emerald-50 border-emerald-200 text-emerald-700"
                : "bg-red-50 border-red-200 text-red-700"
            }`}
          >
            WS: {wsConnected ? "Connected" : "Disconnected — Reconnecting…"}
          </span>
          <button
            type="button"
            onClick={endCall}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 bg-gradient-to-r from-rose-600 to-red-700 hover:brightness-110 text-white text-[12.5px] font-semibold rounded-lg"
          >
            <PhoneOff className="w-3.5 h-3.5" /> End Call
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-[13px] text-red-700">{error}</div>
      )}

      {state?.is_legal_visit && state?.monitoring_allowed === false && (
        <div className="p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-[13px] text-emerald-900 font-medium flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 shrink-0 text-emerald-700" />
          <span>
            <strong>Privileged Legal Advocate Visit:</strong> Recording and AI screening are disabled by policy.
          </span>
        </div>
      )}

      {state?.assignment.reassignment_notice && (
        <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-[13px] text-amber-900 flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0 text-amber-700" />
          <span>
            <strong>Visit Updated:</strong> {state.assignment.reassignment_notice}
          </span>
        </div>
      )}

      {helpAlert && (
        <div className="p-3 rounded-xl bg-red-50 border border-red-300 text-[13px] text-red-900 font-semibold flex items-center justify-between gap-2">
          <span>{helpAlert}</span>
          <button type="button" onClick={() => setHelpAlert("")} className="text-[11px] underline">
            Dismiss
          </button>
        </div>
      )}

      {/* End-Call Status Banner + Replay Link */}
      {(endedAt || savedRecordingId) && (
        <div className="p-3 rounded bg-[#F3F2EC] border border-[#DCD8C8] text-[12.5px] text-[#24372B] flex flex-wrap items-center justify-between gap-2">
          <span>
            {endedAt ? (
              <>
                <strong>Call Ended:</strong>{" "}
                {new Date(endedAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST ·{" "}
                <span className="font-mono font-semibold">{fmtMMSS(callDurationSec)}</span>
              </>
            ) : (
              <strong>Call recording ready for review</strong>
            )}
          </span>
          {savedRecordingId && (
            <Link
              href={`/recordings?id=${encodeURIComponent(savedRecordingId)}`}
              className="px-3 py-1 bg-[#141619] text-white rounded text-[12px] font-semibold hover:bg-[#252930]"
            >
              Replay Saved Recording →
            </Link>
          )}
        </div>
      )}

      {/* Transcription Failure / Pending Warning */}
      {asrWarning && (
        <div className="p-3 rounded bg-[#FEF2DA] border border-[#EBD2A0] text-[12.5px] text-[#8A4D09] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span><strong>Transcription Notice:</strong> {asrWarning}</span>
        </div>
      )}

      {/* Officer Summary Strip: Active Call ID, Participants, Duration, Connection Status */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white border border-[#DCD8C8] rounded-lg p-3 shadow-sm">
          <div className="text-[11px] uppercase font-semibold text-[#5B6B5E]">Active Call ID</div>
          <div className="font-mono text-[13.5px] font-bold text-[#14291D] mt-0.5 truncate">
            {state?.session_code || `CALL-${state?.assignment.assignment_code || ""}`}
          </div>
        </div>
        <div className="bg-white border border-[#DCD8C8] rounded-lg p-3 shadow-sm">
          <div className="text-[11px] uppercase font-semibold text-[#5B6B5E]">Participants</div>
          <div className="font-mono text-[12.5px] font-semibold text-[#14291D] mt-0.5 truncate">
            {state?.assignment.prisoner_code || "—"} ↔ {state?.assignment.visitor_code || "—"}
          </div>
        </div>
        <div className="bg-white border border-[#DCD8C8] rounded-lg p-3 shadow-sm">
          <div className="text-[11px] uppercase font-semibold text-[#5B6B5E]">Call Duration</div>
          <div className="font-mono text-[16px] font-bold text-[#184029] tabular-nums mt-0.5">
            {fmtMMSS(callDurationSec)}
          </div>
        </div>
        <div className="bg-white border border-[#DCD8C8] rounded-lg p-3 shadow-sm">
          <div className="text-[11px] uppercase font-semibold text-[#5B6B5E]">Connection Status</div>
          <div className="text-[13px] font-bold text-[#14291D] mt-0.5">
            {presence.call_status === "CALL_ACTIVE"
              ? "Both Connected"
              : presence.call_status === "STOPPED"
                ? "Ended"
                : presence.prisoner_connected || presence.visitor_connected
                  ? "Waiting for Peer"
                  : "Waiting"}
          </div>
        </div>
      </div>

      {/* Fixed Booth Kiosk Mode (Setup Once — Zero Link Sharing Per Visit) */}
      <div className="bg-[#EAF3ED] border border-[#B6D6C1] rounded-lg p-3.5 space-y-2.5 text-[12.5px]">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <strong className="text-[#153523]">Fixed Booth Kiosk (Setup Once per Room — Recommended)</strong>
            <span className="text-[#36462E] ml-2">
              Keep these permanent URLs open on Room {roomCodeForKiosk} booth phones; every booked visit auto-loads with zero manual link copying.
            </span>
          </div>
          {isLocalhostOrigin && (
            <span className="px-2 py-0.5 rounded bg-[#FEF2DA] border border-[#EBD2A0] text-[#8A4D09] text-[11px] font-semibold">
              Open dashboard via HTTPS tunnel so phone URLs are reachable
            </span>
          )}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
          {[
            { key: "kiosk-p" as const, label: `Room ${roomCodeForKiosk} · Prisoner Kiosk`, url: kioskPrisonerUrl },
            { key: "kiosk-v" as const, label: `Room ${roomCodeForKiosk} · Visitor Kiosk`, url: kioskVisitorUrl },
          ].map((k) => (
            <div key={k.key} className="bg-white border border-[#B6D6C1] rounded-md p-2.5 flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <div className="text-[11px] font-semibold text-[#254C33]">{k.label}</div>
                <div className="font-mono text-[11px] text-slate-600 truncate">{k.url}</div>
              </div>
              <button
                type="button"
                onClick={() => copyUrl(k.key === "kiosk-p" ? "prisoner" : "visitor", k.url)}
                className="px-2.5 py-1 bg-[#153523] text-white text-[11.5px] font-semibold rounded shrink-0"
              >
                Copy Kiosk URL
              </button>
              <a
                href={k.url || "#"}
                target="_blank"
                rel="noreferrer"
                className="p-1.5 border border-slate-200 rounded text-slate-700 hover:bg-slate-50"
                title="Open fixed booth kiosk"
              >
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </div>
          ))}
        </div>
      </div>

      {/* Mobile Join Links Bar */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
        {[
          {
            role: "prisoner" as const,
            label: "Mobile 1 — Prisoner Booth",
            connected: presence.prisoner_connected,
            url: prisonerUrl,
            sub: state?.assignment.prisoner_name || "Prisoner",
          },
          {
            role: "visitor" as const,
            label: "Mobile 2 — Visitor Booth",
            connected: presence.visitor_connected,
            url: visitorUrl,
            sub: state?.assignment.visitor_name || "Visitor",
          },
        ].map((p) => (
          <div key={p.role} className="p360-card p-3.5 flex flex-col gap-2">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 font-semibold text-[13px] text-[#0B1120]">
                <Smartphone className="w-4 h-4 text-slate-600" />
                <span>{p.label}</span>
              </div>
              <span
                className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                  p.connected ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"
                }`}
              >
                {p.connected ? "● Connected" : "○ Offline"}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <input
                readOnly
                value={p.url}
                className="flex-1 min-w-0 px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg font-mono text-[11px] text-slate-700"
              />
              <button
                type="button"
                onClick={() => copyUrl(p.role, p.url)}
                disabled={!p.url}
                className="p360-btn-primary px-3 py-1.5 text-white text-[12px] font-semibold rounded-lg inline-flex items-center gap-1 shrink-0"
              >
                {copiedRole === p.role ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                {copiedRole === p.role ? "Copied" : "Copy"}
              </button>
              <a
                href={p.url || "#"}
                target="_blank"
                rel="noreferrer"
                className="p-1.5 border border-slate-200 rounded-lg text-slate-700 hover:bg-slate-50"
                title="Open call page"
              >
                <ExternalLink className="w-4 h-4" />
              </a>
            </div>
          </div>
        ))}
      </div>

      {/* ASR Engine Notice */}
      <div className="px-4 py-2.5 bg-[#F1F5F9] border border-[#E2E8F0] rounded-lg text-[12px] text-[#0F172A] flex flex-wrap items-center justify-between gap-2">
        <span>
          <strong>ASR Engine:</strong> {asrProvider} ({asrModel} · {asrMode}) ·{" "}
          {statusNote || "Live audio transcribed directly via Sarvam AI in native script. Human officer verification mandatory."}
        </span>
        <span className="font-mono text-[#525252]">AI Guardrail: Human Review Mandatory</span>
      </div>

      {/* Main Split: Live Transcript Stream + Live Flagged Alerts */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Clean Live Transcript Card */}
        <section className="lg:col-span-8 p360-card overflow-hidden flex flex-col">
          <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2 bg-white">
            <div className="flex items-center gap-2.5">
              <MessageSquare className="w-4 h-4 text-[#0F172A]" />
              <h2 className="text-[14px] font-semibold text-[#0F172A]">Conversation Transcript</h2>
              <span className="px-2 py-0.5 rounded-full bg-[#F1F5F9] text-[11px] font-medium text-[#475569] tabular-nums">
                {items.length}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <div className="inline-flex items-center bg-[#F1F5F9] p-0.5 rounded-md border border-[#E2E8F0]">
                <button
                  type="button"
                  onClick={() => setTxFilter("all")}
                  className={`px-2 py-0.5 text-[11px] font-medium rounded transition cursor-pointer ${
                    txFilter === "all" ? "bg-white text-[#0F172A] shadow-sm" : "text-[#475569]"
                  }`}
                >
                  All
                </button>
                <button
                  type="button"
                  onClick={() => setTxFilter("flagged")}
                  className={`px-2 py-0.5 text-[11px] font-medium rounded transition cursor-pointer ${
                    txFilter === "flagged" ? "bg-[#DC2626] text-white shadow-sm" : "text-[#475569]"
                  }`}
                >
                  Flagged ({flaggedAlerts.length})
                </button>
              </div>
              <button
                type="button"
                onClick={refreshStateOnly}
                className="px-2.5 py-1 text-[11px] font-medium bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] rounded-md text-[#334155] cursor-pointer"
              >
                Refresh
              </button>
            </div>
          </div>

          <div className="px-5 py-2 bg-[#FAFAF6] border-b border-[#E2E8F0] flex items-center gap-2 text-[11.5px] text-[#475569]">
            <Info className="w-3.5 h-3.5 text-[#0F172A] shrink-0" />
            <span>
              Native script preserved ({asrProvider}). Indicators are preliminary — click <strong>Details</strong> on any flagged line to inspect rule context.
            </span>
          </div>

          <div ref={listRef} className="divide-y divide-[#F1F5F9] max-h-[500px] overflow-y-auto flex-1">
            {items.length === 0 ? (
              <div className="py-14 text-center text-[13px] text-[#64748B] space-y-1.5">
                <Activity className="w-6 h-6 mx-auto text-[#B0B3B8]" />
                <div className="font-semibold text-[#0F172A]">Waiting for live speech…</div>
                <p className="text-[12px]">Join both booths via the links above, or type a test line below.</p>
              </div>
            ) : (
              items
                .filter((entry) => (txFilter === "flagged" ? Boolean(entry.alert) : true))
                .map((entry) => (
                  <TranscriptLine
                    key={entry.segment.id}
                    speakerLabel={entry.segment.speaker_label}
                    text={entry.segment.text}
                    startSec={entry.segment.start_time_sec}
                    endSec={entry.segment.end_time_sec}
                    languageLabel={entry.segment.language_label || entry.segment.language_code}
                    isFlagged={Boolean(entry.alert)}
                    priority={entry.alert?.priority || entry.detection?.priority}
                    categoryName={entry.detection?.category_name}
                    contextLabel={entry.detection?.context_classification}
                    explanation={entry.detection?.explanation}
                    matchedSignals={entry.detection?.matched_signals}
                    asrConfidence={entry.segment.asr_confidence}
                    riskConfidence={entry.detection?.confidence}
                    engine={entry.engine}
                  />
                ))
            )}
            <div ref={endRef} />
          </div>

          {/* Optional Manual Contextual Check Bar */}
          <form onSubmit={submitManual} className="p-3 bg-[#F8FAFC] border-t border-[#E2E8F0] flex flex-col sm:flex-row gap-2">
            <select
              value={manualSpeaker}
              onChange={(e) => setManualSpeaker(e.target.value as "prisoner" | "visitor")}
              className="px-2.5 py-2 border border-[#E2E8F0] rounded-md text-[12px] bg-white text-[#0F172A]"
            >
              <option value="prisoner">Prisoner</option>
              <option value="visitor">Visitor</option>
            </select>
            <select
              value={manualLang}
              onChange={(e) => setManualLang(e.target.value)}
              className="px-2.5 py-2 border border-[#E2E8F0] rounded-md text-[12px] bg-white text-[#0F172A]"
            >
              <option value="auto">Auto</option>
              <option value="kn">KN</option>
              <option value="hi">HI</option>
              <option value="en">EN</option>
            </select>
            <input
              value={manualText}
              onChange={(e) => setManualText(e.target.value)}
              placeholder="Optional manual test line (English / ಕನ್ನಡ / हिन्दी)…"
              className="flex-1 px-3 py-2 border border-[#E2E8F0] rounded-md text-[13px] bg-white focus:outline-none focus:border-[#0F172A]"
            />
            <button
              type="submit"
              disabled={manualBusy || !manualText.trim()}
              className="px-4 py-2 bg-[#0F172A] hover:bg-[#252930] disabled:opacity-45 text-white text-[12.5px] font-semibold rounded-md inline-flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" /> Test
            </button>
          </form>
        </section>

        {/* Clean Flagged Alerts Card */}
        <section className="lg:col-span-4 p360-card overflow-hidden flex flex-col">
          <div className="px-4 py-3.5 border-b border-[#E2E8F0] flex items-center justify-between bg-white">
            <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[#0F172A]">
              <ShieldAlert className={`w-4 h-4 ${flaggedAlerts.length > 0 ? "text-[#DC2626]" : "text-[#64748B]"}`} />
              <span>Flagged Alerts</span>
              <span
                className={`px-2 py-0.5 rounded-full text-[11px] font-semibold tabular-nums ${
                  flaggedAlerts.length > 0
                    ? "bg-[#FEF2F2] text-[#DC2626] border border-[#FECACA]"
                    : "bg-[#F1F5F9] text-[#475569]"
                }`}
              >
                {flaggedAlerts.length}
              </span>
            </div>
            <Link href="/alerts" className="text-[12px] font-medium text-[#475569] hover:text-[#0F172A]">
              Review →
            </Link>
          </div>
          <div className="divide-y divide-[#F1F5F9] flex-1 overflow-y-auto max-h-[560px]">
            {flaggedAlerts.length === 0 ? (
              <div className="py-12 px-4 text-center text-[12.5px] text-[#64748B]">
                No threat indicators flagged in this call yet.
              </div>
            ) : (
              flaggedAlerts.map((entry) => (
                <div key={entry.alert!.id} className="p-4 space-y-1.5 hover:bg-[#F8FAFC] transition">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#0F172A] min-w-0 truncate">
                      <AlertTriangle className="w-3.5 h-3.5 text-[#DC2626] shrink-0" />
                      <span className="truncate">{entry.alert!.category_name}</span>
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border shrink-0 ${
                        entry.alert!.priority === "CRITICAL"
                          ? "bg-[#FEF2F2] text-[#DC2626] border-[#FECACA]"
                          : "bg-[#FFFAEB] text-[#D97706] border-[#FEDF89]"
                      }`}
                    >
                      {entry.alert!.priority}
                    </span>
                  </div>
                  <div className="text-[13px] text-[#1E293B] leading-snug">“{entry.alert!.excerpt}”</div>
                  <div className="flex flex-wrap items-center justify-between gap-1 text-[11px] text-[#64748B] font-mono pt-0.5">
                    <span>
                      {state?.session_code || "CALL"} · {fmtMMSS(entry.alert!.timestamp_sec)} · {entry.alert!.alert_code}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-white border border-[#FECACA] text-[#DC2626] font-semibold">
                      {entry.alert!.status}
                    </span>
                  </div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
