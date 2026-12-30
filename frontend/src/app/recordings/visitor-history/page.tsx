"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  Calendar,
  FileAudio,
  History,
  Loader2,
  Pause,
  Play,
  Search,
  ShieldCheck,
  UserCheck,
  Users,
} from "lucide-react";
import { apiFetch, protectedAudioUrl } from "@/lib/api";
import { formatDateTime, formatDuration } from "@/lib/format";
import { ContextBadge, PriorityBadge, StatusBadge } from "@/components/Badges";
import { useAuth } from "@/lib/auth";

interface PrisonerOption {
  id: string;
  prisoner_code: string;
  official_ref: string;
  full_name: string;
  block_ward: string;
  cell_number: string;
  record_status: string;
  visit_count: number;
}

interface SegmentItem {
  id: string;
  segment_index: number;
  start_time_sec: number;
  end_time_sec: number;
  speaker_label: string;
  speaker_uncertainty: boolean;
  language_code: string;
  language_label: string;
  text: string;
  is_flagged: boolean;
  matches_query: boolean;
  detection?: {
    id: string;
    category_code: string;
    category_name: string;
    priority: string;
    context_classification: string;
    confidence?: number | null;
    explanation: string;
    review_status: string;
  } | null;
  alert?: {
    id: string;
    alert_code: string;
    status: string;
    officer_remarks: string;
  } | null;
}

interface RecordingItem {
  id: string;
  reference_code: string;
  title: string;
  duration_seconds: number;
  consent_status: string;
  processing_status: string;
  review_status: string;
  asr_engine_used?: string | null;
  detected_languages: string[];
  waveform_peaks: number[];
  integrity_hash_sha256: string;
  has_audio_file: boolean;
  is_demo_data: boolean;
  flag_count: number;
  highest_priority?: string | null;
  segments: SegmentItem[];
}

interface VisitHistoryItem {
  visit_id: string;
  assignment_code: string;
  visit_date: string;
  end_time: string;
  status: string;
  room_number: string;
  constable_name: string;
  is_demo_data: boolean;
  visitor: {
    id: string;
    visitor_code: string;
    full_name: string;
    relationship_type: string;
    id_proof_type: string;
  };
  recording: RecordingItem | null;
}

interface TranscriptMatchItem {
  visit_id: string;
  assignment_code: string;
  visit_date: string;
  visitor_id: string;
  visitor_code: string;
  visitor_name: string;
  recording_id: string;
  recording_ref: string;
  segment_id: string;
  start_time_sec: number;
  end_time_sec: number;
  speaker_label: string;
  language_label: string;
  text: string;
  is_flagged: boolean;
  priority?: string | null;
  category_name?: string | null;
  review_status: string;
}

interface VisitorSummaryItem {
  visitor_id: string;
  visitor_code: string;
  full_name: string;
  relationship_type: string;
  visit_count: number;
  recording_count: number;
  last_visit_date: string;
}

interface HistoryResponse {
  prisoner: {
    id: string;
    prisoner_code: string;
    official_ref: string;
    full_name: string;
    age?: number | null;
    gender?: string | null;
    block_ward: string;
    cell_number: string;
    crime_category?: string;
    ipc_sections?: string;
    case_number?: string;
    custody_type?: string;
    risk_level?: string;
    admin_notes?: string;
    record_status: string;
  };
  filter: {
    range_preset: string;
    visitor_id?: string | null;
    start_utc?: string | null;
    end_utc?: string | null;
    transcript_query: string;
  };
  summary: {
    total_visits: number;
    unique_visitors: number;
    available_recordings: number;
    matching_segments: number;
  };
  visitors_summary: VisitorSummaryItem[];
  visits: VisitHistoryItem[];
  transcript_matches: TranscriptMatchItem[];
  access_history?: Array<{
    id: string;
    actor_email: string;
    actor_name: string;
    actor_role: string;
    action: string;
    access_reason: string;
    transcript_query?: string | null;
    timestamp: string;
  }>;
}

function reviewBadge(status?: string) {
  const s = (status || "NONE").toUpperCase();
  if (s === "PENDING_REVIEW") return <span className="px-2 py-0.5 text-[11px] font-semibold rounded-sm bg-[#FCECEC] text-[#8A2424]">Pending Review</span>;
  if (s === "IN_REVIEW") return <span className="px-2 py-0.5 text-[11px] font-semibold rounded-sm bg-[#FEF2DA] text-[#8A4D09]">In Review</span>;
  if (s === "REVIEWED") return <span className="px-2 py-0.5 text-[11px] font-semibold rounded-sm bg-[#EAF3ED] text-[#254C33]">Reviewed</span>;
  return <span className="px-2 py-0.5 text-[11px] font-medium rounded-sm bg-[#F3F2EC] text-[#66766B]">No Flags</span>;
}

export default function VisitorHistoryPage() {
  useAuth();

  // Prisoner ID / search lookup (starts clean — no static card dump)
  const [prisonerSearch, setPrisonerSearch] = useState("");
  const [prisoners, setPrisoners] = useState<PrisonerOption[]>([]);
  const [loadingPrisoners, setLoadingPrisoners] = useState(false);
  const [selectedPrisonerId, setSelectedPrisonerId] = useState("");

  // Date & transcript filters
  const [rangePreset, setRangePreset] = useState<"6m" | "1y" | "custom" | "all">("1y");
  const [selectedVisitorId, setSelectedVisitorId] = useState("");
  const [accessReason, setAccessReason] = useState("Alert verification & case review");
  const [customStart, setCustomStart] = useState("");
  const [customEnd, setCustomEnd] = useState("");
  const [transcriptInput, setTranscriptInput] = useState("");
  const [activeTranscriptQuery, setActiveTranscriptQuery] = useState("");

  // History data
  const [history, setHistory] = useState<HistoryResponse | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [error, setError] = useState("");

  // Selected visit + Audio player
  const [selectedVisitId, setSelectedVisitId] = useState("");
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [mediaDuration, setMediaDuration] = useState(0);
  const stopAtRef = useRef<number | null>(null);
  const pendingSeekRef = useRef<{ visitId: string; sec: number; endSec?: number } | null>(null);

  const loadPrisoners = useCallback(async (queryText: string, autoPickExact = false) => {
    const trimmed = queryText.trim();
    if (!trimmed) {
      setPrisoners([]);
      return;
    }
    setLoadingPrisoners(true);
    setError("");
    try {
      const list = await apiFetch<PrisonerOption[]>(
        `/visitor-history/prisoners?search=${encodeURIComponent(trimmed)}`
      );
      const items = Array.isArray(list) ? list : [];
      setPrisoners(items);
      if (autoPickExact) {
        const exact = items.find(
          (p) =>
            p.prisoner_code.toLowerCase() === trimmed.toLowerCase() ||
            (p.official_ref || "").toLowerCase() === trimmed.toLowerCase()
        );
        if (exact) {
          setSelectedPrisonerId(exact.id);
          setSelectedVisitorId("");
          setSelectedVisitId("");
          setPrisoners([]);
        } else if (items.length === 1) {
          setSelectedPrisonerId(items[0].id);
          setSelectedVisitorId("");
          setSelectedVisitId("");
          setPrisoners([]);
        } else if (items.length === 0) {
          setSelectedPrisonerId("");
          setHistory(null);
          setError(`No prisoner found matching "${trimmed}".`);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to search prisoners.");
    } finally {
      setLoadingPrisoners(false);
    }
  }, []);

  // Only auto-load if ?prisoner_id=... is explicitly provided in the URL
  useEffect(() => {
    if (typeof window === "undefined") return;
    const sp = new URLSearchParams(window.location.search);
    const paramPid = sp.get("prisoner_id");
    const paramVid = sp.get("visitor_id");
    if (paramVid) setSelectedVisitorId(paramVid);
    if (paramPid) {
      setSelectedPrisonerId(paramPid);
    }
  }, []);

  function handleLookupSubmit(e: React.FormEvent) {
    e.preventDefault();
    void loadPrisoners(prisonerSearch, true);
  }

  const loadHistory = useCallback(async () => {
    if (!selectedPrisonerId) return;
    if (rangePreset === "custom" && !customStart && !customEnd) return;
    setLoadingHistory(true);
    setError("");
    try {
      const params = new URLSearchParams({
        prisoner_id: selectedPrisonerId,
        range_preset: rangePreset,
        access_reason: accessReason.trim() || "Authorised monitoring & case review",
      });
      if (selectedVisitorId) {
        params.set("visitor_id", selectedVisitorId);
      }
      if (rangePreset === "custom") {
        if (customStart) params.set("start_date", customStart);
        if (customEnd) params.set("end_date", customEnd);
      }
      if (activeTranscriptQuery.trim()) {
        params.set("transcript_query", activeTranscriptQuery.trim());
      }
      const res = await apiFetch<HistoryResponse>(`/visitor-history?${params.toString()}`);
      setHistory(res);
      setSelectedVisitId((prev) => {
        if (pendingSeekRef.current) return pendingSeekRef.current.visitId;
        if (prev && res.visits.some((v) => v.visit_id === prev)) return prev;
        return res.visits[0]?.visit_id || "";
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to retrieve visitor history.");
    } finally {
      setLoadingHistory(false);
    }
  }, [selectedPrisonerId, selectedVisitorId, rangePreset, customStart, customEnd, activeTranscriptQuery, accessReason]);

  useEffect(() => {
    loadHistory();
  }, [loadHistory]);

  const selectedVisit =
    history?.visits.find((v) => v.visit_id === selectedVisitId) || history?.visits[0] || null;
  const selectedRec = selectedVisit?.recording || null;

  function playFromTimestamp(sec: number, endSec?: number) {
    stopAtRef.current = endSec ?? null;
    if (audioRef.current) {
      audioRef.current.currentTime = sec;
      audioRef.current.play().catch(() => {});
      setPlaying(true);
    }
    setCurrentTime(sec);
  }

  function handleOpenMatch(match: TranscriptMatchItem) {
    if (selectedVisit?.visit_id === match.visit_id && audioRef.current) {
      playFromTimestamp(match.start_time_sec, match.end_time_sec);
      return;
    }
    pendingSeekRef.current = {
      visitId: match.visit_id,
      sec: match.start_time_sec,
      endSec: match.end_time_sec,
    };
    setPlaying(false);
    setCurrentTime(match.start_time_sec);
    setSelectedVisitId(match.visit_id);
  }

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3 border-b border-canvas-border pb-4">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-secondary">
            Criminal Record · Previous Visitors &amp; Audio
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink mt-1 flex items-center gap-2">
            <History className="w-6 h-6 text-[#4A5D3F]" /> Visitor History
          </h1>
          <p className="text-[13.5px] text-ink-secondary mt-0.5">
            Enter a Criminal / Prisoner ID to fetch structured case details, previous visitors, and available conversation recordings.
          </p>
        </div>

        <Link
          href="/recordings"
          className="px-3 py-1.5 bg-white border border-canvas-border hover:border-obsidian rounded-sm text-[12.5px] font-medium text-ink self-start sm:self-auto"
        >
          Recorded Audio Analysis
        </Link>
      </div>

      {error && (
        <div className="p-3 bg-critical-soft border border-critical/30 text-[12.5px] text-critical-dark rounded-sm flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {/* 1. Dynamic Criminal ID Lookup (No static grid dump) */}
      <section className="bg-white border border-canvas-border rounded-sm p-4 space-y-3">
        <form onSubmit={handleLookupSubmit} className="flex flex-col sm:flex-row sm:items-center gap-2.5">
          <label className="text-[12px] font-semibold uppercase tracking-wider text-ink-secondary shrink-0">
            Criminal / Prisoner ID:
          </label>
          <div className="relative flex-1">
            <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-ink-tertiary" />
            <input
              value={prisonerSearch}
              onChange={(e) => {
                const v = e.target.value;
                setPrisonerSearch(v);
                if (!v.trim()) setPrisoners([]);
              }}
              placeholder="Enter Criminal ID or Name (e.g. KPR-204, KPR-207)…"
              className="w-full pl-8 pr-3 py-2 bg-canvas border border-canvas-border rounded-sm text-[13px] font-mono focus:outline-none focus:border-obsidian"
            />
          </div>
          <button
            type="submit"
            disabled={loadingPrisoners || !prisonerSearch.trim()}
            className="px-4 py-2 bg-[#141619] hover:bg-[#252930] disabled:opacity-50 text-white text-[12.5px] font-semibold rounded-sm shrink-0"
          >
            {loadingPrisoners ? "Looking up…" : "Look Up History"}
          </button>
        </form>

        {prisoners.length > 1 && (
          <div className="space-y-1.5 pt-2 border-t border-canvas-border">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-secondary">
              Multiple matches found — choose exact Prisoner ID:
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {prisoners.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => {
                    setSelectedPrisonerId(p.id);
                    setPrisonerSearch(p.prisoner_code);
                    setPrisoners([]);
                    setSelectedVisitorId("");
                    setSelectedVisitId("");
                    setPlaying(false);
                  }}
                  className="text-left p-2.5 rounded-sm border bg-canvas border-canvas-border hover:border-obsidian transition-colors"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-[11.5px] font-semibold text-[#36462E]">{p.prisoner_code}</span>
                    <span className="text-[11px] font-mono text-ink-secondary">{p.visit_count} visit{p.visit_count !== 1 ? "s" : ""}</span>
                  </div>
                  <div className="text-[13px] font-semibold text-ink mt-0.5 truncate">{p.full_name}</div>
                  <div className="text-[11px] text-ink-tertiary truncate">
                    {p.block_ward || "—"}{p.cell_number ? ` · ${p.cell_number}` : ""}
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        {!history && !loadingHistory && !error && (
          <p className="text-[12.5px] text-ink-secondary">
            Enter a unique Criminal ID above and press <strong>Look Up History</strong> to inspect criminal case details, previous visitors, and authorised conversation recordings.
          </p>
        )}

        {loadingHistory && (
          <div className="text-[12.5px] text-ink-secondary flex items-center gap-2">
            <Loader2 className="w-3.5 h-3.5 animate-spin" /> Fetching criminal details &amp; previous visitor history…
          </div>
        )}
      </section>

      {history && (
        <>
          {/* Structured Criminal / Prisoner Information Banner */}
          <section className="bg-white border border-canvas-border rounded-sm p-4 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-canvas-border pb-2.5">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono text-[12px] font-bold px-2 py-0.5 rounded bg-[#FAF6E6] border border-[#E2DCC5] text-[#36462E]">
                    {history.prisoner.prisoner_code}
                  </span>
                  <h2 className="text-[16px] font-bold text-ink">{history.prisoner.full_name}</h2>
                  {(history.prisoner.age || history.prisoner.gender) && (
                    <span className="text-[12px] text-ink-secondary">
                      · {[history.prisoner.age ? `${history.prisoner.age} yrs` : null, history.prisoner.gender].filter(Boolean).join(", ")}
                    </span>
                  )}
                </div>
              </div>
              <Link
                href={`/prisoners/${history.prisoner.id}/360`}
                className="text-[12px] font-semibold text-[#153523] hover:underline"
              >
                Open Prisoner 360° Dossier →
              </Link>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-[12px]">
              <div className="bg-canvas border border-canvas-border rounded-sm px-2.5 py-1.5">
                <div className="text-[10.5px] uppercase text-ink-tertiary">Block / Cell</div>
                <div className="font-medium text-ink">{history.prisoner.block_ward || "—"} / {history.prisoner.cell_number || "—"}</div>
              </div>
              <div className="bg-canvas border border-canvas-border rounded-sm px-2.5 py-1.5">
                <div className="text-[10.5px] uppercase text-ink-tertiary">Custody / Risk</div>
                <div className="font-medium text-ink">{history.prisoner.custody_type || "Under-trial"} · {history.prisoner.risk_level || "STANDARD"}</div>
              </div>
              <div className="bg-canvas border border-canvas-border rounded-sm px-2.5 py-1.5">
                <div className="text-[10.5px] uppercase text-ink-tertiary">IPC / Act</div>
                <div className="font-mono font-medium text-ink">{history.prisoner.ipc_sections || "—"}</div>
              </div>
              <div className="bg-canvas border border-canvas-border rounded-sm px-2.5 py-1.5">
                <div className="text-[10.5px] uppercase text-ink-tertiary">Case Ref / Category</div>
                <div className="font-medium text-ink truncate">{history.prisoner.crime_category || history.prisoner.case_number || history.prisoner.official_ref || "—"}</div>
              </div>
            </div>
            {history.prisoner.admin_notes && (
              <div className="text-[12px] text-ink-secondary">
                <strong>Case Notes:</strong> {history.prisoner.admin_notes}
              </div>
            )}
          </section>

          {/* 2. Date Range & Transcript Search Filters */}
          <section className="bg-white border border-canvas-border rounded-sm p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11.5px] font-semibold uppercase tracking-wider text-ink-secondary mr-1 inline-flex items-center gap-1">
                  <Calendar className="w-3.5 h-3.5" /> Period:
                </span>
                {[
                  { key: "6m" as const, label: "Last 6 Months" },
                  { key: "1y" as const, label: "Last 1 Year" },
                  { key: "custom" as const, label: "Custom Range" },
                  { key: "all" as const, label: "All Time" },
                ].map((opt) => (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setRangePreset(opt.key)}
                    className={`px-3 py-1.5 rounded-sm text-[12.5px] font-medium border transition-colors ${
                      rangePreset === opt.key
                        ? "bg-obsidian text-white border-obsidian"
                        : "bg-canvas text-ink border-canvas-border hover:border-obsidian/40"
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              {/* Transcript text search */}
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  setActiveTranscriptQuery(transcriptInput);
                }}
                className="flex items-center gap-2 flex-1 min-w-[260px] max-w-md"
              >
                <div className="relative flex-1">
                  <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-ink-tertiary" />
                  <input
                    value={transcriptInput}
                    onChange={(e) => setTranscriptInput(e.target.value)}
                    placeholder="Search transcript text (English or ಕನ್ನಡ)…"
                    className="w-full pl-8 pr-3 py-1.5 bg-canvas border border-canvas-border rounded-sm text-[12.5px] focus:outline-none focus:border-obsidian"
                  />
                </div>
                <button
                  type="submit"
                  className="px-3 py-1.5 bg-[#153523] hover:bg-[#1E4A31] text-white text-[12px] font-medium rounded-sm"
                >
                  Search
                </button>
                {activeTranscriptQuery && (
                  <button
                    type="button"
                    onClick={() => {
                      setTranscriptInput("");
                      setActiveTranscriptQuery("");
                    }}
                    className="px-2.5 py-1.5 bg-canvas border border-canvas-border text-[12px] rounded-sm"
                  >
                    Clear
                  </button>
                )}
              </form>
            </div>

            {rangePreset === "custom" && (
              <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-canvas-border text-[12.5px]">
                <label className="text-ink-secondary font-medium">From (IST):</label>
                <input
                  type="date"
                  value={customStart}
                  onChange={(e) => setCustomStart(e.target.value)}
                  className="px-2.5 py-1 bg-canvas border border-canvas-border rounded-sm"
                />
                <label className="text-ink-secondary font-medium ml-2">To (IST):</label>
                <input
                  type="date"
                  value={customEnd}
                  onChange={(e) => setCustomEnd(e.target.value)}
                  className="px-2.5 py-1 bg-canvas border border-canvas-border rounded-sm"
                />
              </div>
            )}

            {history.visitors_summary && history.visitors_summary.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-canvas-border">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-secondary mr-1">
                  Visitor Filter:
                </span>
                <button
                  type="button"
                  onClick={() => setSelectedVisitorId("")}
                  className={`px-2.5 py-1 rounded-sm text-[12px] font-medium border ${
                    !selectedVisitorId
                      ? "bg-[#153523] text-white border-[#153523]"
                      : "bg-canvas text-ink border-canvas-border hover:border-obsidian/40"
                  }`}
                >
                  All Visitors
                </button>
                {history.visitors_summary.map((vs) => (
                  <button
                    key={vs.visitor_id}
                    type="button"
                    onClick={() => setSelectedVisitorId(vs.visitor_id)}
                    className={`px-2.5 py-1 rounded-sm text-[12px] font-medium border ${
                      selectedVisitorId === vs.visitor_id
                        ? "bg-[#153523] text-white border-[#153523]"
                        : "bg-canvas text-ink border-canvas-border hover:border-obsidian/40"
                    }`}
                  >
                    {vs.full_name} ({vs.visitor_code}) · {vs.visit_count}
                  </button>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-canvas-border text-[12px]">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-secondary">
                Reason Opened (Logged):
              </span>
              <input
                value={accessReason}
                onChange={(e) => setAccessReason(e.target.value)}
                placeholder="Reason for opening prisoner history…"
                className="flex-1 min-w-[220px] px-2.5 py-1 bg-canvas border border-canvas-border rounded-sm text-[12px]"
              />
            </div>
          </section>

          {/* 3. Dynamic Summary Metrics */}
          <section className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-white border border-canvas-border rounded-sm p-4 flex items-center justify-between">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-secondary">
                  Unique Visitors
                </div>
                <div className="text-3xl font-bold text-ink tabular-nums mt-1">
                  {history.summary.unique_visitors}
                </div>
                <div className="text-[11.5px] text-ink-tertiary mt-0.5">
                  Each Visitor ID counted once
                </div>
              </div>
              <div className="w-10 h-10 rounded-sm bg-[#FAF6E6] border border-[#E2DCC5] flex items-center justify-center text-[#36462E]">
                <UserCheck className="w-5 h-5" />
              </div>
            </div>

            <div className="bg-white border border-canvas-border rounded-sm p-4 flex items-center justify-between">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-secondary">
                  Total Visits
                </div>
                <div className="text-3xl font-bold text-ink tabular-nums mt-1">
                  {history.summary.total_visits}
                </div>
                <div className="text-[11.5px] text-ink-tertiary mt-0.5">
                  Each visit counted separately
                </div>
              </div>
              <div className="w-10 h-10 rounded-sm bg-[#FAF6E6] border border-[#E2DCC5] flex items-center justify-center text-[#36462E]">
                <Users className="w-5 h-5" />
              </div>
            </div>

            <div className="bg-white border border-canvas-border rounded-sm p-4 flex items-center justify-between">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-secondary">
                  Available Recordings
                </div>
                <div className="text-3xl font-bold text-ink tabular-nums mt-1">
                  {history.summary.available_recordings}
                </div>
                <div className="text-[11.5px] text-ink-tertiary mt-0.5">
                  Authorised conversation audio
                </div>
              </div>
              <div className="w-10 h-10 rounded-sm bg-[#FAF6E6] border border-[#E2DCC5] flex items-center justify-center text-[#36462E]">
                <FileAudio className="w-5 h-5" />
              </div>
            </div>
          </section>

          {/* 4. Transcript Search Matches across Visits */}
          {activeTranscriptQuery && (
            <section className="bg-white border border-[#D4A843] rounded-sm overflow-hidden">
              <div className="px-4 py-2.5 bg-[#FAF6E6] border-b border-[#E2DCC5] flex items-center justify-between">
                <span className="text-[13px] font-semibold text-[#36462E]">
                  Transcript Search Results for “{activeTranscriptQuery}” ({history.transcript_matches.length})
                </span>
                <span className="text-[11px] text-ink-secondary">Click any match to play audio from timestamp</span>
              </div>
              {history.transcript_matches.length === 0 ? (
                <div className="p-5 text-[13px] text-ink-tertiary text-center">
                  No spoken segments matched “{activeTranscriptQuery}” in the selected period.
                </div>
              ) : (
                <div className="divide-y divide-canvas-border max-h-60 overflow-y-auto">
                  {history.transcript_matches.map((m) => (
                    <div
                      key={m.segment_id}
                      onClick={() => handleOpenMatch(m)}
                      className="p-3.5 hover:bg-[#FAF6E6]/60 cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                    >
                      <div className="space-y-1 min-w-0">
                        <div className="flex items-center gap-2 flex-wrap text-[12px]">
                          <span className="font-mono font-semibold text-ink">{m.assignment_code}</span>
                          <span className="text-ink-secondary">· {formatDateTime(m.visit_date)}</span>
                          <span className="text-[#36462E] font-medium">
                            · {m.visitor_name} ({m.visitor_code})
                          </span>
                          <span className="text-ink-tertiary">· {m.language_label}</span>
                        </div>
                        <p className="text-[13.5px] text-ink">“{m.text}”</p>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {m.priority && <PriorityBadge priority={m.priority} />}
                        {reviewBadge(m.review_status)}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleOpenMatch(m);
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 bg-obsidian text-white rounded-sm text-[11.5px] font-mono"
                        >
                          <Play className="w-3 h-3" /> {formatDuration(m.start_time_sec)}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}

          {/* 5. Visit List & Selected Visit Conversation Detail */}
          <div className="grid lg:grid-cols-12 gap-6">
            {/* Visit List */}
            <div className="lg:col-span-5 bg-white border border-canvas-border rounded-sm overflow-hidden">
              <div className="px-4 py-3 bg-[#FAF6E6] border-b border-canvas-border flex items-center justify-between">
                <span className="text-[13px] font-semibold text-[#36462E]">
                  Visits for {history.prisoner.full_name} ({history.visits.length})
                </span>
                {loadingHistory && <Loader2 className="w-3.5 h-3.5 animate-spin text-ink-secondary" />}
              </div>
              {history.visits.length === 0 ? (
                <div className="p-8 text-center text-[13px] text-ink-tertiary">
                  No visits recorded in this date window.
                </div>
              ) : (
                <div className="divide-y divide-canvas-border max-h-[640px] overflow-y-auto">
                  {history.visits.map((v) => {
                    const active = selectedVisit?.visit_id === v.visit_id;
                    return (
                      <button
                        key={v.visit_id}
                        type="button"
                        onClick={() => {
                          setSelectedVisitId(v.visit_id);
                          setPlaying(false);
                          setCurrentTime(0);
                          stopAtRef.current = null;
                        }}
                        className={`w-full text-left p-4 transition-colors ${
                          active
                            ? "bg-[#FAF6E6] border-l-2 border-l-[#4A5D3F]"
                            : "hover:bg-[#FAF6E6]/40"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-mono text-[11.5px] font-semibold text-ink">
                              {v.assignment_code}
                            </span>
                            {v.is_demo_data && (
                              <span className="px-1.5 py-0.5 text-[10px] font-bold bg-[#FEF2DA] text-[#8A4D09] rounded-sm">
                                DEMO
                              </span>
                            )}
                          </div>
                          <span className="text-[11px] text-ink-tertiary tabular-nums">
                            {formatDateTime(v.visit_date)}
                          </span>
                        </div>

                        <div className="mt-1.5 text-[13.5px] font-semibold text-ink">
                          {v.visitor.full_name}{" "}
                          <span className="font-normal text-[12px] text-ink-secondary">
                            ({v.visitor.relationship_type} · {v.visitor.visitor_code})
                          </span>
                        </div>

                        <div className="mt-2 flex items-center gap-2 flex-wrap">
                          {v.recording ? (
                            <>
                              <span className="text-[11px] font-mono px-1.5 py-0.5 bg-[#EAF3ED] text-[#254C33] rounded-sm">
                                Audio {formatDuration(v.recording.duration_seconds)}
                              </span>
                              {v.recording.highest_priority && (
                                <PriorityBadge priority={v.recording.highest_priority} />
                              )}
                              {reviewBadge(v.recording.review_status)}
                            </>
                          ) : (
                            <span className="text-[11px] text-ink-tertiary">No authorised recording</span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Selected Visit Detail + Audio Player + Transcript */}
            <div className="lg:col-span-7">
              {!selectedVisit ? (
                <div className="bg-white border border-canvas-border rounded-sm p-10 text-center text-sm text-ink-secondary">
                  Select a visit from the list to inspect the visitor details, audio recording, and timestamped transcript.
                </div>
              ) : (
                <div className="bg-white border border-canvas-border rounded-sm p-5 space-y-5">
                  <div className="border-b border-canvas-border pb-4 flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono text-[12px] font-semibold text-ink-secondary">
                          {selectedVisit.assignment_code}
                        </span>
                        <StatusBadge status={selectedVisit.status} />
                        {selectedVisit.is_demo_data && (
                          <span className="px-2 py-0.5 text-[10.5px] font-bold bg-[#FEF2DA] text-[#8A4D09] rounded-sm">
                            SYNTHETIC DEMO RECORD
                          </span>
                        )}
                      </div>
                      <h2 className="text-lg font-semibold text-ink mt-1">
                        Visitor: {selectedVisit.visitor.full_name}{" "}
                        <span className="font-mono text-[13px] font-normal text-ink-secondary">
                          ({selectedVisit.visitor.visitor_code})
                        </span>
                      </h2>
                      <div className="text-[12.5px] text-ink-secondary mt-1">
                        Relationship: <strong>{selectedVisit.visitor.relationship_type}</strong> · ID Proof:{" "}
                        {selectedVisit.visitor.id_proof_type} · Date:{" "}
                        <strong>{formatDateTime(selectedVisit.visit_date)}</strong> · Booth {selectedVisit.room_number}
                      </div>
                    </div>
                  </div>

                  {!selectedRec ? (
                    <div className="p-8 bg-canvas border border-canvas-border rounded-sm text-center text-sm text-ink-secondary">
                      No authorised conversation recording is attached to this visit.
                    </div>
                  ) : (
                    <>
                      {/* Recording Metadata & Review Status */}
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                        <div className="space-y-0.5">
                          <div className="font-semibold text-ink">{selectedRec.title}</div>
                          <div className="font-mono text-[11px] text-ink-secondary flex items-center gap-1.5 flex-wrap">
                            <span>{selectedRec.reference_code}</span>
                            <span>·</span>
                            <span className="inline-flex items-center gap-1 text-[#254C33]">
                              <ShieldCheck className="w-3.5 h-3.5" />
                              SHA-256: {selectedRec.integrity_hash_sha256.slice(0, 14)}…
                            </span>
                            <span>·</span>
                            <span>Languages: {selectedRec.detected_languages.join(", ") || "—"}</span>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {reviewBadge(selectedRec.review_status)}
                          <Link
                            href={`/recordings?id=${selectedRec.id}`}
                            className="text-[11.5px] font-medium text-[#36462E] hover:underline"
                          >
                            Open in Audio Analysis →
                          </Link>
                        </div>
                      </div>

                      {/* Protected Audio Player */}
                      <div className="bg-[#FAF6E6] border border-[#E2DCC5] rounded-sm p-4">
                        {selectedRec.has_audio_file && (
                          <audio
                            key={selectedRec.id}
                            ref={audioRef}
                            src={protectedAudioUrl(selectedRec.id)}
                            onLoadedMetadata={(e) => {
                              const d = e.currentTarget.duration;
                              if (Number.isFinite(d) && d > 0) setMediaDuration(d);
                              if (
                                pendingSeekRef.current &&
                                pendingSeekRef.current.visitId === selectedVisit.visit_id
                              ) {
                                const { sec, endSec } = pendingSeekRef.current;
                                pendingSeekRef.current = null;
                                playFromTimestamp(sec, endSec);
                              }
                            }}
                            onTimeUpdate={(e) => {
                              const t = e.currentTarget.currentTime;
                              setCurrentTime(t);
                              if (stopAtRef.current !== null && t >= stopAtRef.current) {
                                e.currentTarget.pause();
                                stopAtRef.current = null;
                                setPlaying(false);
                              }
                            }}
                            onEnded={() => setPlaying(false)}
                            preload="metadata"
                          />
                        )}
                        <div className="flex items-center gap-4">
                          <button
                            type="button"
                            disabled={!selectedRec.has_audio_file}
                            onClick={() => {
                              if (!audioRef.current) return;
                              stopAtRef.current = null;
                              if (playing) {
                                audioRef.current.pause();
                                setPlaying(false);
                              } else {
                                audioRef.current.play().catch(() => {});
                                setPlaying(true);
                              }
                            }}
                            className="w-9 h-9 rounded-sm bg-obsidian text-white flex items-center justify-center shrink-0 disabled:opacity-40"
                            aria-label={playing ? "Pause audio" : "Play audio"}
                          >
                            {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
                          </button>

                          <div className="flex-1 flex items-center gap-[3px] h-10 overflow-hidden">
                            {(selectedRec.waveform_peaks?.length
                              ? selectedRec.waveform_peaks
                              : Array(40).fill(0.25)
                            ).map((peak, i, arr) => {
                              const totalDur = selectedRec.duration_seconds || mediaDuration || 1;
                              const pct = (i / arr.length) * totalDur;
                              const active = pct <= currentTime;
                              const flagged = selectedRec.segments.some(
                                (seg) => seg.is_flagged && pct >= seg.start_time_sec && pct <= seg.end_time_sec
                              );
                              return (
                                <button
                                  key={i}
                                  type="button"
                                  onClick={() => playFromTimestamp(pct)}
                                  style={{ height: `${Math.max(16, Math.min(100, peak * 100))}%` }}
                                  className={`flex-1 rounded-[1px] transition-colors ${
                                    flagged ? "bg-critical" : active ? "bg-[#4A5D3F]" : "bg-[#D9D2B6]"
                                  }`}
                                  title={formatDuration(pct)}
                                />
                              );
                            })}
                          </div>

                          <span className="font-mono text-[12px] text-[#525E49] tabular-nums shrink-0">
                            {formatDuration(currentTime)} /{" "}
                            {formatDuration(
                              selectedRec.duration_seconds > 0 ? selectedRec.duration_seconds : mediaDuration
                            )}
                          </span>
                        </div>
                      </div>

                      {/* Timestamped Transcript */}
                      <div className="border border-canvas-border rounded-sm overflow-hidden">
                        <div className="px-4 py-2.5 bg-canvas border-b border-canvas-border flex items-center justify-between">
                          <span className="text-[12.5px] font-semibold text-ink">
                            Timestamped Transcript ({selectedRec.segments.length})
                          </span>
                          <span className="text-[11px] text-ink-tertiary">
                            Click any timestamp to play from that point
                          </span>
                        </div>
                        <div className="divide-y divide-canvas-border">
                          {selectedRec.segments.map((seg) => {
                            const isPlayingNow =
                              playing &&
                              currentTime >= seg.start_time_sec &&
                              currentTime <= seg.end_time_sec;
                            return (
                              <div
                                key={seg.id}
                                className={`p-4 transition-colors ${
                                  isPlayingNow
                                    ? "bg-amberx-soft/60 border-l-2 border-l-amberx"
                                    : seg.matches_query
                                      ? "bg-[#FEF9EA] border-l-2 border-l-[#D4A843]"
                                      : seg.is_flagged
                                        ? "bg-critical-soft/30 border-l-2 border-l-critical"
                                        : ""
                                }`}
                              >
                                <div className="flex items-center justify-between gap-2 flex-wrap">
                                  <div className="flex items-center gap-2 text-[12px] text-ink-secondary">
                                    <button
                                      type="button"
                                      onClick={() => playFromTimestamp(seg.start_time_sec, seg.end_time_sec)}
                                      className="inline-flex items-center gap-1 font-mono font-semibold text-[#36462E] hover:underline"
                                    >
                                      <Play className="w-3 h-3" /> {formatDuration(seg.start_time_sec)}–
                                      {formatDuration(seg.end_time_sec)}
                                    </button>
                                    <span className="font-medium text-ink">{seg.speaker_label}</span>
                                    <span className="text-[11px] text-ink-tertiary">{seg.language_label}</span>
                                  </div>
                                  {seg.detection && seg.detection.category_code !== "ROUTINE" && (
                                    <div className="flex items-center gap-1.5">
                                      <ContextBadge context={seg.detection.context_classification} />
                                      <PriorityBadge priority={seg.detection.priority} />
                                    </div>
                                  )}
                                </div>

                                <p className="mt-1.5 text-[14px] leading-relaxed text-ink">{seg.text}</p>

                                {seg.detection && seg.detection.category_code !== "ROUTINE" && (
                                  <div className="mt-2 p-2.5 bg-white border border-canvas-border rounded-sm text-[12px] space-y-1">
                                    <div className="font-semibold text-critical-dark">
                                      AI Flag: {seg.detection.category_name} ({seg.detection.priority})
                                    </div>
                                    <p className="text-ink-secondary">{seg.detection.explanation}</p>
                                    {seg.alert && (
                                      <div className="text-[11.5px] text-ink-secondary pt-1 border-t border-canvas-border">
                                        <strong>Alert {seg.alert.alert_code}:</strong> {seg.alert.status}
                                        {seg.alert.officer_remarks ? ` — "${seg.alert.officer_remarks}"` : ""}
                                      </div>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          </div>

          {history.access_history && history.access_history.length > 0 && (
            <section className="bg-white border border-canvas-border rounded-sm p-4 space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <h2 className="text-[13px] font-semibold text-ink">
                  Record Access Trail — Who Opened This History &amp; Why
                </h2>
                <span className="text-[11px] text-ink-tertiary">Restricted to authorised staff roles</span>
              </div>
              <div className="divide-y divide-canvas-border text-[12px]">
                {history.access_history.slice(0, 10).map((acc) => (
                  <div key={acc.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-semibold text-ink">{acc.actor_name}</span>{" "}
                      <span className="font-mono text-[11px] text-ink-secondary">({acc.actor_role})</span>
                      <span className="text-ink-secondary"> — {acc.access_reason}</span>
                      {acc.transcript_query && (
                        <span className="ml-2 font-mono text-[11px] bg-canvas px-1.5 py-0.5 border border-canvas-border rounded-sm">
                          query: “{acc.transcript_query}”
                        </span>
                      )}
                    </div>
                    <span className="text-[11px] text-ink-tertiary whitespace-nowrap">
                      {formatDateTime(acc.timestamp)}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
