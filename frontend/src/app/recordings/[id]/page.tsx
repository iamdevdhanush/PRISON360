"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  FileAudio,
  FileText,
  HardDrive,
  History,
  Info,
  Lock,
  MapPin,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  RotateCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import { API_BASE, apiFetch, getStoredToken, protectedAudioUrl } from "@/lib/api";
import { formatBytes, formatDateTime, formatDuration } from "@/lib/format";
import { ContextBadge, PriorityBadge, StatusBadge } from "@/components/Badges";
import type { Detection, RecordingDetail } from "@/types";

type DetailTab = "summary" | "transcript" | "investigation" | "custody";

const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2];

type InvestigationFinding = {
  segment_index: number;
  is_suspicious: boolean;
  category_code: string;
  priority: string;
  context_classification: string;
  confidence: number;
  reason: string;
};

type InvestigationReport = {
  status: string;
  model_name: string;
  is_suspicious: boolean;
  overall_category: string;
  overall_priority: string;
  context_classification: string;
  confidence: number;
  executive_summary: string;
  cross_turn_links: string[];
  coded_or_disguised_phrases: string[];
  mitigating_context: string;
  recommended_actions: string[];
  segment_findings: InvestigationFinding[];
  note: string;
  investigated_at: string;
  newly_flagged_count?: number;
  new_alerts_created?: number;
};

function formatCategoryLabel(code: string): string {
  return (code || "")
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

function speakerInitials(label: string): string {
  const m = (label || "").match(/\d+/);
  if (m) return `S${m[0]}`;
  return (label || "S").slice(0, 2).toUpperCase();
}

function speakerStyle(label: string): string {
  const m = (label || "").match(/\d+/);
  const n = m ? Number(m[0]) : 1;
  if (n % 3 === 2) return "bg-[#F1F5F9] text-[#334155] border-[#CBD5E1]";
  if (n % 3 === 0) return "bg-[#ECFDF5] text-[#059669] border-[#A7F3D0]";
  return "bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]";
}

function renderHighlightedText(text: string, signals: string[]): React.ReactNode {
  const cleaned = Array.from(
    new Set(
      (signals || [])
        .flatMap((s) => s.split("+"))
        .map((s) => s.trim())
        .filter((s) => s.length >= 2)
    )
  ).sort((a, b) => b.length - a.length);

  if (cleaned.length === 0 || !text) return text;
  const escaped = cleaned.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const parts = text.split(new RegExp(`(${escaped.join("|")})`, "gi"));
  if (parts.length <= 1) return text;
  const lowerSet = new Set(cleaned.map((s) => s.toLowerCase()));
  return parts.map((part, idx) =>
    lowerSet.has(part.toLowerCase()) ? (
      <mark
        key={idx}
        className="bg-[#FEF2F2] text-[#DC2626] border border-[#FECACA] px-1 py-0.5 rounded font-semibold not-italic"
      >
        {part}
      </mark>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
}

export default function RecordingDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const recordingId = params?.id;

  const [selected, setSelected] = useState<RecordingDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [activeTab, setActiveTab] = useState<DetailTab>("summary");

  const [investigation, setInvestigation] = useState<InvestigationReport | null>(null);
  const [investigating, setInvestigating] = useState(false);
  const [reprocessing, setReprocessing] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [asrLang, setAsrLang] = useState("auto");
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const [transcriptFilter, setTranscriptFilter] = useState<"all" | "flagged" | "suppressed">("all");
  const [expandedSegIds, setExpandedSegIds] = useState<Record<string, boolean>>({});
  const [demoLoading, setDemoLoading] = useState(false);
  const [integrityDemo, setIntegrityDemo] = useState<{
    original_sha256: string;
    original_verified: boolean;
    tampered_copy_sha256: string;
    tampered_copy_verified: boolean;
    original_untouched: boolean;
    limits_explanation: string;
  } | null>(null);
  const [showRetention, setShowRetention] = useState(false);
  const [retentionPolicy, setRetentionPolicy] = useState<{
    retention_days_default: number;
    auto_purge_enabled: boolean;
    encryption_at_rest: boolean;
    who_can_access_recordings: string[];
    who_can_export_review_bundle: string[];
    who_can_authorise_deletion: string[];
    excluded_roles: string[];
    privacy_notes: string[];
  } | null>(null);
  const [showAddSeg, setShowAddSeg] = useState(false);
  const [segText, setSegText] = useState("");
  const [segStart, setSegStart] = useState("0");
  const [segEnd, setSegEnd] = useState("6");

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const stopAtRef = useRef<number | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [mediaDuration, setMediaDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [hoverSec, setHoverSec] = useState<number | null>(null);

  const loadDetail = useCallback(async () => {
    if (!recordingId) return;
    setLoading(true);
    setLoadError("");
    try {
      const detail = await apiFetch<RecordingDetail>(`/recordings/${recordingId}`);
      setSelected(detail);
      const rep = await apiFetch<InvestigationReport | null>(`/recordings/${recordingId}/investigation`).catch(() => null);
      if (rep && typeof rep === "object" && rep.status) {
        setInvestigation(rep);
      }
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "Could not load recording.");
    } finally {
      setLoading(false);
    }
  }, [recordingId]);

  useEffect(() => {
    loadDetail();
  }, [loadDetail]);

  useEffect(() => {
    const t = parseFloat(searchParams?.get("t") || "");
    if (!Number.isNaN(t) && t > 0 && selected) {
      setActiveTab("transcript");
      setTimeout(() => {
        if (audioRef.current) {
          audioRef.current.currentTime = t;
          setCurrentTime(t);
        }
      }, 300);
    }
    const tabParam = searchParams?.get("tab");
    if (tabParam === "transcript" || tabParam === "investigation" || tabParam === "custody" || tabParam === "summary") {
      setActiveTab(tabParam);
    }
  }, [searchParams, selected?.id]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, selected?.id]);

  const effectiveDuration = Math.max(
    0.1,
    selected && selected.duration_seconds > 0 ? selected.duration_seconds : mediaDuration || 1
  );
  const progressPct = Math.max(0, Math.min(100, (currentTime / effectiveDuration) * 100));

  const detectionBySeg = useMemo(() => {
    const map: Record<string, Detection> = {};
    for (const d of selected?.detections || []) {
      if (d.segment_id) map[d.segment_id] = d;
    }
    return map;
  }, [selected?.detections]);

  const flaggedDetections = useMemo(
    () => (selected?.detections || []).filter((d) => d.category_code !== "ROUTINE" && d.context_classification !== "HYPOTHETICAL"),
    [selected?.detections]
  );

  const suppressedCount = useMemo(() => {
    let count = 0;
    for (const d of Object.values(detectionBySeg)) {
      if (
        d.category_code === "ROUTINE" ||
        d.evidence_strength === "SUPPRESSED_BY_CONTEXT" ||
        d.context_classification === "HYPOTHETICAL" ||
        d.context_classification === "REPORTED_SPEECH"
      ) {
        count += 1;
      }
    }
    return count;
  }, [detectionBySeg]);

  const visibleSegments = useMemo(() => {
    const segs = selected?.segments || [];
    if (transcriptFilter === "all") return segs;
    if (transcriptFilter === "flagged") {
      return segs.filter((s) => s.is_flagged || (detectionBySeg[s.id] && detectionBySeg[s.id].category_code !== "ROUTINE"));
    }
    return segs.filter((s) => {
      const d = detectionBySeg[s.id];
      return Boolean(
        d &&
          (d.category_code === "ROUTINE" ||
            d.evidence_strength === "SUPPRESSED_BY_CONTEXT" ||
            d.context_classification === "HYPOTHETICAL" ||
            d.context_classification === "REPORTED_SPEECH")
      );
    });
  }, [selected?.segments, transcriptFilter, detectionBySeg]);

  function seekTo(sec: number, autoStopAt?: number) {
    if (!audioRef.current) return;
    const clamped = Math.max(0, Math.min(effectiveDuration, sec));
    audioRef.current.currentTime = clamped;
    setCurrentTime(clamped);
    stopAtRef.current = typeof autoStopAt === "number" && autoStopAt > clamped ? autoStopAt : null;
    audioRef.current
      .play()
      .then(() => setPlaying(true))
      .catch((err) => {
        setPlaying(false);
        setNotice({
          kind: "error",
          text: err instanceof Error ? `Playback failed: ${err.message}` : "Playback failed.",
        });
      });
  }

  async function handleInvestigate() {
    if (!selected) return;
    setInvestigating(true);
    setNotice(null);
    try {
      const rep = await apiFetch<InvestigationReport>(`/recordings/${selected.id}/investigate`, {
        method: "POST",
      });
      setInvestigation(rep);
      setActiveTab("investigation");
      if (rep.status === "COMPLETED") {
        const extra =
          (rep.new_alerts_created || 0) > 0
            ? ` Flagged ${rep.newly_flagged_count || 0} turn(s) and created ${rep.new_alerts_created} alert(s).`
            : "";
        setNotice({ kind: "ok", text: `Full-context Sarvam AI investigation completed.${extra}` });
        await loadDetail();
        setInvestigation(rep);
      } else {
        setNotice({ kind: "error", text: rep.executive_summary || "Investigation unavailable." });
      }
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Investigation failed." });
    } finally {
      setInvestigating(false);
    }
  }

  async function handleReprocess() {
    if (!selected) return;
    setReprocessing(true);
    setNotice(null);
    try {
      const url = `/recordings/${selected.id}/reprocess${asrLang !== "auto" ? `?language=${asrLang}` : ""}`;
      await apiFetch<RecordingDetail>(url, { method: "POST" });
      setNotice({ kind: "ok", text: "Re-transcription started. Refresh in a few seconds for updated transcript." });
      setTimeout(() => {
        loadDetail();
      }, 2500);
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Re-transcription failed." });
    } finally {
      setReprocessing(false);
    }
  }

  async function handleVerify() {
    if (!selected) return;
    setVerifying(true);
    setNotice(null);
    try {
      const res = await apiFetch<{ verified: boolean; reason?: string; checked_at?: string }>(
        `/recordings/${selected.id}/verify-integrity`,
        { method: "POST" }
      );
      setNotice({
        kind: res.verified ? "ok" : "error",
        text: res.verified
          ? `SHA-256 evidence integrity verified · ${formatDateTime(res.checked_at)}`
          : res.reason || "Integrity verification failed!",
      });
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Verification request failed." });
    } finally {
      setVerifying(false);
    }
  }

  async function handleIntegrityDemo() {
    if (!selected) return;
    setDemoLoading(true);
    setNotice(null);
    try {
      const res = await apiFetch<NonNullable<typeof integrityDemo>>(
        `/recordings/${selected.id}/integrity-demo`,
        { method: "POST" }
      );
      setIntegrityDemo(res);
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Could not run integrity demo." });
    } finally {
      setDemoLoading(false);
    }
  }

  async function toggleRetentionPanel() {
    const next = !showRetention;
    setShowRetention(next);
    if (next && !retentionPolicy) {
      try {
        const res = await apiFetch<NonNullable<typeof retentionPolicy>>("/recordings/retention-policy");
        setRetentionPolicy(res);
      } catch {
        // ignore quietly
      }
    }
  }

  async function handleCourtBundle() {
    if (!selected) return;
    try {
      const token = getStoredToken() || "";
      const res = await fetch(`${API_BASE}/reports/review-bundle/${selected.id}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (!res.ok) throw new Error("Failed to generate review & handover bundle.");
      const htmlText = await res.text();
      const blob = new Blob([htmlText], { type: "text/html;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank", "noopener,noreferrer");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Could not open court bundle." });
    }
  }

  async function handleDelete() {
    if (!selected || !window.confirm(`Delete ${selected.reference_code}?`)) return;
    await apiFetch(`/recordings/${selected.id}`, { method: "DELETE" });
    router.replace("/recordings");
  }

  async function handleAddSegment(e: React.FormEvent) {
    e.preventDefault();
    if (!selected || !segText.trim()) return;
    await apiFetch(`/recordings/${selected.id}/analyze-text`, {
      method: "POST",
      body: JSON.stringify({
        text: segText.trim(),
        start_time_sec: Number(segStart) || 0,
        end_time_sec: Number(segEnd) || 6,
      }),
    });
    setSegText("");
    setShowAddSeg(false);
    await loadDetail();
    setNotice({ kind: "ok", text: "Transcript line added and analyzed." });
  }

  if (loading) {
    return (
      <div className="p360-card p-12 text-center text-[13.5px] text-[#64748B]">
        Loading recording workspace…
      </div>
    );
  }

  if (loadError || !selected) {
    return (
      <div className="space-y-4">
        <Link href="/recordings" className="inline-flex items-center gap-1.5 text-[13px] font-medium text-[#1D4ED8] hover:underline">
          <ArrowLeft className="w-4 h-4" /> Back to Recordings
        </Link>
        <div className="p360-card p-10 text-center space-y-2">
          <AlertCircle className="w-6 h-6 text-[#DC2626] mx-auto" />
          <p className="text-[14px] font-semibold text-[#0F172A]">{loadError || "Recording not found."}</p>
        </div>
      </div>
    );
  }

  const tabs: { key: DetailTab; label: string; count?: number; dot?: "red" | "blue" }[] = [
    { key: "summary", label: "Summary", count: flaggedDetections.length || undefined, dot: flaggedDetections.length > 0 ? "red" : undefined },
    { key: "transcript", label: "Transcript", count: selected.segments.length },
    { key: "investigation", label: "AI Investigation", dot: investigation?.is_suspicious ? "red" : investigation?.status === "COMPLETED" ? "blue" : undefined },
    { key: "custody", label: "Custody & Export" },
  ];

  return (
    <div className="max-w-5xl mx-auto space-y-5">
      {/* Back Breadcrumb + Clean Header */}
      <div className="space-y-3">
        <Link
          href="/recordings"
          className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-[#64748B] hover:text-[#1D4ED8] transition"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> All Recordings
        </Link>

        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="min-w-0 space-y-1.5">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="font-mono text-[11px] font-medium text-[#475569] bg-[#F1F5F9] px-2 py-0.5 rounded-md">
                {selected.reference_code}
              </span>
              <StatusBadge status={selected.processing_status} />
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-[#ECFDF5] text-[#059669] border border-[#A7F3D0]">
                <Lock className="w-2.5 h-2.5" /> Encrypted
              </span>
              {selected.asr_engine_used && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-[#F1F5F9] text-[#475569]">
                  {selected.asr_engine_used === "manual-transcript-input" ? "Manual Transcript" : selected.asr_engine_used}
                </span>
              )}
            </div>
            <h1 className="font-display text-[22px] sm:text-[24px] font-bold tracking-[-0.025em] text-[#0F172A] leading-snug">
              {selected.title}
            </h1>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-[#64748B]">
              <span className="inline-flex items-center gap-1.5">
                <MapPin className="w-3.5 h-3.5 text-[#94A3B8]" /> {selected.facility_zone}
              </span>
              <span className="inline-flex items-center gap-1.5 tabular-nums">
                <Clock className="w-3.5 h-3.5 text-[#94A3B8]" /> {formatDuration(effectiveDuration)}
              </span>
              {selected.file_size_bytes > 0 && (
                <span className="inline-flex items-center gap-1.5 tabular-nums">
                  <HardDrive className="w-3.5 h-3.5 text-[#94A3B8]" /> {formatBytes(selected.file_size_bytes)}
                </span>
              )}
              <span className={`font-semibold ${flaggedDetections.length > 0 ? "text-[#DC2626]" : "text-[#059669]"}`}>
                {flaggedDetections.length > 0
                  ? `${flaggedDetections.length} flag${flaggedDetections.length !== 1 ? "s" : ""}`
                  : "Clean"}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              onClick={handleInvestigate}
              disabled={investigating || !selected.segments.length}
              className="h-9 px-4 inline-flex items-center gap-1.5 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[12.5px] font-semibold rounded-lg shadow-[0_1px_2px_rgba(29,78,216,0.25)] transition disabled:opacity-45 cursor-pointer"
            >
              <Sparkles className={`w-3.5 h-3.5 ${investigating ? "animate-pulse" : ""}`} />
              {investigating ? "Investigating…" : investigation ? "Re-Investigate" : "Investigate"}
            </button>
            <button
              onClick={handleCourtBundle}
              className="h-9 px-3.5 inline-flex items-center gap-1.5 bg-white border border-[#CBD5E1] hover:bg-[#F1F5F9] text-[#0F172A] text-[12.5px] font-medium rounded-lg transition cursor-pointer"
            >
              <FileText className="w-3.5 h-3.5 text-[#475569]" /> Court Bundle
            </button>
          </div>
        </div>
      </div>

      {notice && (
        <div
          className={`px-4 py-2.5 rounded-lg border text-[12.5px] flex items-center justify-between gap-2 ${
            notice.kind === "ok"
              ? "bg-[#ECFDF5] border-[#A7F3D0] text-[#059669]"
              : "bg-[#FEF2F2] border-[#FECACA] text-[#DC2626]"
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            {notice.kind === "ok" ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
            <span>{notice.text}</span>
          </div>
          <button type="button" onClick={() => setNotice(null)} className="text-[11px] font-semibold opacity-70 hover:opacity-100 cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {/* Always-Available Studio Light Waveform Player */}
      <div className="p360-card p-4 sm:p-5 bg-[#FFFFFF]">
        {selected.has_audio_file && (
          <audio
            ref={audioRef}
            src={protectedAudioUrl(selected.id)}
            onLoadedMetadata={(e) => {
              const d = e.currentTarget.duration;
              if (Number.isFinite(d) && d > 0) setMediaDuration(d);
              e.currentTarget.playbackRate = playbackRate;
            }}
            onDurationChange={(e) => {
              const d = e.currentTarget.duration;
              if (Number.isFinite(d) && d > 0) setMediaDuration(d);
            }}
            onTimeUpdate={(e) => {
              const t = (e.target as HTMLAudioElement).currentTime;
              setCurrentTime(t);
              if (stopAtRef.current !== null && t >= stopAtRef.current) {
                e.currentTarget.pause();
                stopAtRef.current = null;
                setPlaying(false);
              }
            }}
            onError={() => {
              setPlaying(false);
              setNotice({ kind: "error", text: "Could not load audio stream. Verify your session and refresh." });
            }}
            onEnded={() => setPlaying(false)}
            preload="metadata"
          />
        )}

        <div className="flex items-center gap-3.5 sm:gap-4">
          <button
            type="button"
            disabled={!selected.has_audio_file}
            onClick={() => {
              if (!audioRef.current) return;
              stopAtRef.current = null;
              if (playing) {
                audioRef.current.pause();
                setPlaying(false);
              } else {
                audioRef.current.playbackRate = playbackRate;
                audioRef.current
                  .play()
                  .then(() => setPlaying(true))
                  .catch((err) => {
                    setPlaying(false);
                    setNotice({ kind: "error", text: err instanceof Error ? `Playback failed: ${err.message}` : "Playback failed." });
                  });
              }
            }}
            aria-label={playing ? "Pause audio" : "Play audio"}
            className="w-11 h-11 rounded-full bg-[#1D4ED8] text-white hover:bg-[#1E40AF] active:scale-95 flex items-center justify-center shrink-0 shadow-[0_2px_8px_rgba(29,78,216,0.28)] disabled:opacity-35 transition cursor-pointer"
          >
            {playing ? <Pause className="w-4 h-4 fill-white" /> : <Play className="w-4 h-4 fill-white ml-0.5" />}
          </button>

          <div
            className="relative flex-1 h-14 px-2.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] flex items-center gap-[3px] select-none"
            onMouseLeave={() => setHoverSec(null)}
          >
            {(selected.waveform_peaks?.length ? selected.waveform_peaks : Array(48).fill(0.24)).map((peak, i, arr) => {
              const barTime = (i / arr.length) * effectiveDuration;
              const played = barTime <= currentTime;
              const isFlaggedBar = flaggedDetections.some((d) => barTime >= d.start_time_sec && barTime <= d.end_time_sec);
              return (
                <button
                  key={i}
                  type="button"
                  onClick={() => seekTo(barTime)}
                  onMouseEnter={() => setHoverSec(barTime)}
                  style={{ height: `${Math.max(16, Math.min(86, peak * 86))}%` }}
                  className={`flex-1 rounded-full transition-colors duration-100 cursor-pointer ${
                    isFlaggedBar
                      ? played
                        ? "bg-[#DC2626]"
                        : "bg-[#FCA5A5] hover:bg-[#EF4444]"
                      : played
                      ? "bg-[#1D4ED8]"
                      : "bg-[#CBD5E1] hover:bg-[#94A3B8]"
                  }`}
                  aria-label={`Seek to ${formatDuration(barTime)}`}
                />
              );
            })}
            <span
              aria-hidden="true"
              style={{ left: `${progressPct}%` }}
              className="pointer-events-none absolute top-1 bottom-1 w-[2px] -translate-x-1/2 bg-[#0F172A] rounded-full"
            />
            {hoverSec !== null && (
              <div
                style={{ left: `${Math.max(6, Math.min(94, (hoverSec / effectiveDuration) * 100))}%` }}
                className="pointer-events-none absolute -top-7 -translate-x-1/2 px-2 py-0.5 rounded-md bg-[#0F172A] text-[10.5px] font-mono text-white shadow-sm"
              >
                {formatDuration(hoverSec)}
              </div>
            )}
          </div>
        </div>

        <div className="mt-3 flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2">
            <span className="font-mono text-[12.5px] font-semibold text-[#0F172A] tabular-nums">
              {formatDuration(currentTime)}
            </span>
            <span className="font-mono text-[11.5px] text-[#94A3B8] tabular-nums">/ {formatDuration(effectiveDuration)}</span>
            <div className="h-4 w-px bg-[#E2E8F0] mx-1" />
            <button
              type="button"
              disabled={!selected.has_audio_file}
              onClick={() => seekTo(Math.max(0, currentTime - 5))}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] hover:bg-[#F1F5F9] text-[11px] font-medium text-[#475569] disabled:opacity-40 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" /> 5s
            </button>
            <button
              type="button"
              disabled={!selected.has_audio_file}
              onClick={() => seekTo(Math.min(effectiveDuration, currentTime + 5))}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] hover:bg-[#F1F5F9] text-[11px] font-medium text-[#475569] disabled:opacity-40 cursor-pointer"
            >
              5s <RotateCw className="w-3 h-3" />
            </button>
          </div>
          <div className="inline-flex items-center gap-0.5 p-0.5 rounded-lg bg-[#F1F5F9]">
            {SPEED_OPTIONS.map((sp) => (
              <button
                key={sp}
                type="button"
                onClick={() => setPlaybackRate(sp)}
                className={`px-2 py-1 rounded-md text-[11px] font-mono transition cursor-pointer ${
                  playbackRate === sp ? "bg-white text-[#1D4ED8] font-semibold shadow-sm" : "text-[#64748B] hover:text-[#0F172A]"
                }`}
              >
                {sp}×
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Progressive-Disclosure Tree Tabs */}
      <div className="p360-card overflow-hidden">
        <div className="border-b border-[#E2E8F0] bg-[#F8FAFC] px-4 sm:px-6 flex items-center gap-1 overflow-x-auto">
          {tabs.map((t) => {
            const active = activeTab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => setActiveTab(t.key)}
                className={`relative px-4 py-3.5 text-[13px] font-medium whitespace-nowrap inline-flex items-center gap-2 transition cursor-pointer ${
                  active ? "text-[#1D4ED8] font-semibold" : "text-[#64748B] hover:text-[#0F172A]"
                }`}
              >
                <span>{t.label}</span>
                {typeof t.count === "number" && (
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[10.5px] font-semibold tabular-nums leading-none ${
                      t.dot === "red"
                        ? "bg-[#FEF2F2] text-[#DC2626]"
                        : active
                        ? "bg-[#EFF6FF] text-[#1D4ED8]"
                        : "bg-[#E2E8F0] text-[#475569]"
                    }`}
                  >
                    {t.count}
                  </span>
                )}
                {!t.count && t.dot && (
                  <span className={`w-2 h-2 rounded-full ${t.dot === "red" ? "bg-[#DC2626]" : "bg-[#1D4ED8]"}`} />
                )}
                {active && <span className="absolute left-2 right-2 bottom-0 h-[2px] bg-[#1D4ED8] rounded-t" />}
              </button>
            );
          })}
        </div>

        {/* TAB 1: SUMMARY */}
        {activeTab === "summary" && (
          <div className="p-5 sm:p-6 space-y-5">
            <div className="grid sm:grid-cols-3 gap-4">
              <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Verdict</div>
                <div className="mt-2 flex items-center gap-2 flex-wrap">
                  {investigation?.status === "COMPLETED" ? (
                    <span
                      className={`px-2.5 py-1 rounded-md text-[12px] font-semibold ${
                        investigation.is_suspicious
                          ? "bg-[#FEF2F2] text-[#DC2626] border border-[#FECACA]"
                          : "bg-[#ECFDF5] text-[#059669] border border-[#A7F3D0]"
                      }`}
                    >
                      {investigation.is_suspicious
                        ? `${formatCategoryLabel(investigation.overall_category)} · ${investigation.overall_priority}`
                        : "Routine Context"}
                    </span>
                  ) : flaggedDetections.length > 0 ? (
                    <span className="px-2.5 py-1 rounded-md text-[12px] font-semibold bg-[#FEF2F2] text-[#DC2626] border border-[#FECACA]">
                      {flaggedDetections.length} Flagged Moment{flaggedDetections.length !== 1 ? "s" : ""}
                    </span>
                  ) : (
                    <span className="px-2.5 py-1 rounded-md text-[12px] font-semibold bg-[#ECFDF5] text-[#059669] border border-[#A7F3D0]">
                      No Flags Detected
                    </span>
                  )}
                </div>
              </div>

              <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Participants</div>
                <div className="mt-2 text-[13.5px] font-semibold text-[#0F172A]">
                  {selected.prisoner_name ? `${selected.prisoner_name} (${selected.prisoner_code})` : "Unlinked recording"}
                </div>
                <div className="text-[12px] text-[#64748B] mt-0.5">
                  {selected.visitor_name || "No visitor linked"}
                </div>
              </div>

              <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">Languages & Lines</div>
                <div className="mt-2 text-[13.5px] font-semibold text-[#0F172A] tabular-nums">
                  {selected.segments.length} transcript line{selected.segments.length !== 1 ? "s" : ""}
                </div>
                <div className="text-[12px] text-[#64748B] mt-0.5 uppercase">
                  {(selected.detected_languages || []).join(" · ") || "Unknown"}
                </div>
              </div>
            </div>

            {investigation?.status === "COMPLETED" && (
              <div className="rounded-xl border border-[#BFDBFE] bg-[#EFF6FF]/60 p-4 space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="text-[11.5px] font-semibold uppercase tracking-wider text-[#1D4ED8] inline-flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5" /> Full-Context Summary
                  </span>
                  <button
                    type="button"
                    onClick={() => setActiveTab("investigation")}
                    className="text-[12px] font-semibold text-[#1D4ED8] hover:underline cursor-pointer"
                  >
                    Open full report →
                  </button>
                </div>
                <p className="text-[13.5px] text-[#0F172A] leading-relaxed">{investigation.executive_summary}</p>
              </div>
            )}

            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-[13.5px] font-semibold text-[#0F172A]">Flagged Moments</h3>
                <button
                  type="button"
                  onClick={() => setActiveTab("transcript")}
                  className="text-[12px] font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                >
                  View full transcript →
                </button>
              </div>
              {flaggedDetections.length === 0 ? (
                <div className="rounded-lg border border-dashed border-[#CBD5E1] py-8 text-center text-[13px] text-[#64748B]">
                  No suspicious indicators flagged in this recording.
                </div>
              ) : (
                <div className="divide-y divide-[#E2E8F0] rounded-xl border border-[#E2E8F0] overflow-hidden">
                  {flaggedDetections.map((d) => (
                    <div
                      key={d.id}
                      className="px-4 py-3 flex items-center justify-between gap-3 bg-white hover:bg-[#F8FAFC] transition"
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <button
                          type="button"
                          onClick={() => seekTo(d.start_time_sec, d.end_time_sec)}
                          className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] font-mono text-[11.5px] font-semibold hover:bg-[#FEE2E2] cursor-pointer"
                        >
                          <Play className="w-2.5 h-2.5 fill-current" />
                          {formatDuration(d.start_time_sec)}
                        </button>
                        <div className="min-w-0">
                          <div className="text-[13px] font-semibold text-[#0F172A] truncate">
                            {formatCategoryLabel(d.category_code)}
                          </div>
                          <p className="text-[12.5px] text-[#475569] line-clamp-1 mt-0.5">
                            “{d.transcript_excerpt}”
                          </p>
                        </div>
                      </div>
                      <PriorityBadge priority={d.priority} />
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: TRANSCRIPT */}
        {activeTab === "transcript" && (
          <div>
            <div className="px-5 sm:px-6 py-3 border-b border-[#E2E8F0] flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-center gap-2 text-[12px] text-[#64748B]">
                <Info className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" />
                <span>Speaker labels (S1/S2) are automated estimates — verify directly from audio.</span>
              </div>
              <div className="flex items-center gap-2 flex-wrap">
                <div className="inline-flex items-center bg-[#F1F5F9] p-0.5 rounded-lg text-[11.5px]">
                  <button
                    type="button"
                    onClick={() => setTranscriptFilter("all")}
                    className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                      transcriptFilter === "all" ? "bg-white text-[#0F172A] shadow-sm font-semibold" : "text-[#64748B]"
                    }`}
                  >
                    All ({selected.segments.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setTranscriptFilter("flagged")}
                    className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                      transcriptFilter === "flagged" ? "bg-[#FEF2F2] text-[#DC2626] shadow-sm font-semibold" : "text-[#64748B]"
                    }`}
                  >
                    Flagged ({flaggedDetections.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setTranscriptFilter("suppressed")}
                    className={`px-2.5 py-1 rounded-md font-medium cursor-pointer ${
                      transcriptFilter === "suppressed" ? "bg-white text-[#0F172A] shadow-sm font-semibold" : "text-[#64748B]"
                    }`}
                  >
                    Suppressed ({suppressedCount})
                  </button>
                </div>
                <button
                  type="button"
                  onClick={() => setShowAddSeg((v) => !v)}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[12px] font-medium text-[#334155] cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" /> Add line
                </button>
              </div>
            </div>

            {showAddSeg && (
              <form onSubmit={handleAddSegment} className="p-5 bg-[#F8FAFC] border-b border-[#E2E8F0] space-y-3">
                <textarea
                  required
                  rows={2}
                  value={segText}
                  onChange={(e) => setSegText(e.target.value)}
                  placeholder="Enter spoken line (English, ಕನ್ನಡ, हिन्दी, or code-mixed)…"
                  className="w-full px-3 py-2 bg-white border border-[#CBD5E1] rounded-lg text-[13px] focus:outline-none focus:border-[#1D4ED8]"
                />
                <div className="flex items-center gap-2 flex-wrap">
                  <label className="text-[12px] text-[#64748B]">Start (s)</label>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    value={segStart}
                    onChange={(e) => setSegStart(e.target.value)}
                    className="w-20 px-2.5 py-1.5 bg-white border border-[#CBD5E1] rounded-md text-[12px] tabular-nums"
                  />
                  <label className="text-[12px] text-[#64748B] ml-1">End (s)</label>
                  <input
                    type="number"
                    step="0.5"
                    min="0"
                    value={segEnd}
                    onChange={(e) => setSegEnd(e.target.value)}
                    className="w-20 px-2.5 py-1.5 bg-white border border-[#CBD5E1] rounded-md text-[12px] tabular-nums"
                  />
                  <button
                    type="submit"
                    className="ml-auto px-3.5 py-1.5 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[12px] font-semibold rounded-md cursor-pointer"
                  >
                    Save &amp; Analyze
                  </button>
                </div>
              </form>
            )}

            <div className="divide-y divide-[#E2E8F0]">
              {visibleSegments.length === 0 ? (
                <div className="py-12 text-center text-[13px] text-[#64748B]">
                  No transcript lines yet. Use <strong>Custody &amp; Export → Re-transcribe</strong> or <strong>+ Add line</strong>.
                </div>
              ) : (
                visibleSegments.map((seg) => {
                  const det = detectionBySeg[seg.id];
                  const isFlagged = Boolean(seg.is_flagged || (det && det.category_code !== "ROUTINE"));
                  const expanded = Boolean(expandedSegIds[seg.id]);
                  const active = currentTime >= seg.start_time_sec && currentTime <= Math.max(seg.end_time_sec, seg.start_time_sec + 0.5);
                  return (
                    <div
                      key={seg.id}
                      className={`px-5 sm:px-6 py-4 transition ${
                        active ? "bg-[#EFF6FF]/60" : isFlagged ? "bg-[#FEF2F2]/25" : "bg-white"
                      }`}
                    >
                      <div className="flex items-start gap-3.5">
                        <button
                          type="button"
                          onClick={() => seekTo(seg.start_time_sec, seg.end_time_sec)}
                          className={`shrink-0 mt-0.5 inline-flex items-center gap-1 px-2.5 py-1 rounded-md font-mono text-[11.5px] font-semibold border transition cursor-pointer ${
                            isFlagged
                              ? "bg-[#FEF2F2] border-[#FECACA] text-[#DC2626] hover:bg-[#FEE2E2]"
                              : "bg-[#F8FAFC] border-[#E2E8F0] text-[#475569] hover:border-[#1D4ED8] hover:text-[#1D4ED8]"
                          }`}
                        >
                          <Play className="w-2.5 h-2.5 fill-current" />
                          {formatDuration(seg.start_time_sec)}
                        </button>

                        <div className="flex-1 min-w-0 space-y-1.5">
                          <div className="flex items-center justify-between gap-2 flex-wrap">
                            <div className="flex items-center gap-2">
                              <span className={`w-6 h-6 rounded-full border text-[10px] font-bold flex items-center justify-center ${speakerStyle(seg.speaker_label)}`}>
                                {speakerInitials(seg.speaker_label)}
                              </span>
                              <span
                                className="text-[12.5px] font-semibold text-[#0F172A]"
                                title={seg.speaker_uncertainty ? "Automated acoustic speaker estimate — verify identity from audio before citing." : undefined}
                              >
                                {seg.speaker_label}
                              </span>
                              <span className="px-1.5 py-0.5 rounded bg-[#F1F5F9] text-[10.5px] font-medium text-[#64748B]">
                                {seg.language_label}
                              </span>
                              {typeof seg.asr_confidence === "number" && seg.asr_confidence < 0.72 && (
                                <span className="px-1.5 py-0.5 rounded bg-[#FFFAEB] border border-[#FEDF89] text-[10.5px] font-semibold text-[#B54708]">
                                  Uncertain ({Math.round(seg.asr_confidence * 100)}%)
                                </span>
                              )}
                            </div>
                            {det && (det.category_code !== "ROUTINE" || det.evidence_strength === "SUPPRESSED_BY_CONTEXT") && (
                              <div className="flex items-center gap-1.5">
                                <ContextBadge context={det.context_classification} />
                                <PriorityBadge priority={det.priority} />
                              </div>
                            )}
                          </div>

                          <p className="text-[14.5px] leading-relaxed text-[#0F172A]">
                            {det && det.category_code !== "ROUTINE"
                              ? renderHighlightedText(seg.text, det.matched_signals || [])
                              : seg.text}
                          </p>

                          {det && (det.category_code !== "ROUTINE" || det.evidence_strength === "SUPPRESSED_BY_CONTEXT" || det.context_classification === "HYPOTHETICAL" || det.context_classification === "REPORTED_SPEECH") && (
                            <div className="flex items-center justify-between gap-2 flex-wrap pt-0.5">
                              <div className="flex items-center gap-2 flex-wrap text-[11.5px]">
                                <span className={`font-semibold ${det.category_code === "ROUTINE" ? "text-[#059669]" : "text-[#DC2626]"}`}>
                                  {det.category_code === "ROUTINE" ? "Ignored by Context" : formatCategoryLabel(det.category_code)}
                                </span>
                                {(det.matched_signals || []).slice(0, 3).map((sig, i) => (
                                  <span key={i} className="px-1.5 py-0.5 rounded bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] font-mono text-[10.5px]">
                                    {sig}
                                  </span>
                                ))}
                              </div>
                              <button
                                type="button"
                                onClick={() => setExpandedSegIds((p) => ({ ...p, [seg.id]: !p[seg.id] }))}
                                className="inline-flex items-center gap-0.5 text-[11.5px] font-medium text-[#64748B] hover:text-[#1D4ED8] cursor-pointer"
                              >
                                Details {expanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                              </button>
                            </div>
                          )}

                          {expanded && det && (
                            <div className="mt-2 p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-[12px] text-[#475569] space-y-1.5">
                              <p>{det.explanation}</p>
                              {det.surrounding_context && (
                                <p className="italic text-[#64748B]">Context: “{det.surrounding_context}”</p>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        )}

        {/* TAB 3: AI INVESTIGATION */}
        {activeTab === "investigation" && (
          <div className="p-5 sm:p-6">
            {!investigation || investigation.status !== "COMPLETED" ? (
              <div className="max-w-lg mx-auto py-8 px-4 text-center space-y-3 rounded-xl border border-dashed border-[#CBD5E1] bg-[#F8FAFC]">
                <span className="w-11 h-11 rounded-full bg-[#EFF6FF] text-[#1D4ED8] flex items-center justify-center mx-auto">
                  <Sparkles className="w-5 h-5" />
                </span>
                <h3 className="text-[15px] font-semibold text-[#0F172A]">Full-Context Conversation Analysis</h3>
                <p className="text-[13px] text-[#64748B]">
                  Analyze all speaker turns together with Sarvam 105B to connect cross-turn clues, spot coded language, and separate real intent from jokes or ordinary chat.
                </p>
                <button
                  type="button"
                  onClick={handleInvestigate}
                  disabled={investigating || !selected.segments.length}
                  className="h-9 px-4 inline-flex items-center gap-1.5 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-semibold rounded-lg disabled:opacity-45 cursor-pointer"
                >
                  <Sparkles className="w-4 h-4" />
                  {investigating ? "Investigating…" : "Run Full-Context Investigation"}
                </button>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-3 flex-wrap">
                  <div className="flex items-center gap-2">
                    <span
                      className={`px-2.5 py-1 rounded-md text-[11.5px] font-semibold uppercase tracking-wide ${
                        investigation.is_suspicious
                          ? "bg-[#DC2626] text-white"
                          : "bg-[#059669] text-white"
                      }`}
                    >
                      {investigation.is_suspicious
                        ? `${formatCategoryLabel(investigation.overall_category)} · ${investigation.overall_priority}`
                        : "Routine Context"}
                    </span>
                    <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-[#F1F5F9] text-[#475569]">
                      {investigation.model_name}
                    </span>
                  </div>
                  <span className="text-[11.5px] text-[#64748B] tabular-nums">
                    {formatDateTime(investigation.investigated_at)}
                  </span>
                </div>

                <p className="text-[14.5px] leading-relaxed text-[#0F172A] font-medium">
                  {investigation.executive_summary}
                </p>

                {investigation.cross_turn_links?.length > 0 && (
                  <div className="rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] p-4 space-y-2">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                      Cross-Turn Context Links
                    </div>
                    <ul className="space-y-1.5 list-disc list-inside text-[13px] text-[#334155]">
                      {investigation.cross_turn_links.map((lk, i) => (
                        <li key={i}>{lk}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="grid sm:grid-cols-2 gap-4">
                  {investigation.coded_or_disguised_phrases?.length > 0 && (
                    <div className="rounded-xl bg-[#FFFBEB] border border-[#FDE68A] p-4 space-y-2">
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-[#B45309]">
                        Coded / Disguised Cues
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {investigation.coded_or_disguised_phrases.map((ph, i) => (
                          <span key={i} className="px-2 py-0.5 rounded bg-white border border-[#FCD34D] text-[12px] text-[#92400E]">
                            {ph}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {investigation.mitigating_context && (
                    <div className="rounded-xl bg-[#ECFDF5] border border-[#A7F3D0] p-4 space-y-2">
                      <div className="text-[11px] font-semibold uppercase tracking-wider text-[#059669]">
                        Mitigating / Benign Context
                      </div>
                      <p className="text-[13px] text-[#065F46] leading-snug">{investigation.mitigating_context}</p>
                    </div>
                  )}
                </div>

                {investigation.segment_findings?.some((f) => f.is_suspicious) && (
                  <div className="space-y-2">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
                      Flagged Turns
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {investigation.segment_findings
                        .filter((f) => f.is_suspicious)
                        .map((f) => {
                          const seg = selected.segments[f.segment_index];
                          if (!seg) return null;
                          return (
                            <button
                              key={f.segment_index}
                              type="button"
                              onClick={() => seekTo(seg.start_time_sec, seg.end_time_sec)}
                              title={f.reason}
                              className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#FEF2F2] border border-[#FECACA] text-[12px] font-medium text-[#DC2626] hover:bg-[#FEE2E2] cursor-pointer"
                            >
                              <Play className="w-2.5 h-2.5 fill-current" />
                              <span className="font-mono">{formatDuration(seg.start_time_sec)}</span>
                              <span>· {formatCategoryLabel(f.category_code)}</span>
                            </button>
                          );
                        })}
                    </div>
                  </div>
                )}

                {investigation.recommended_actions?.length > 0 && (
                  <div className="rounded-xl bg-[#EFF6FF] border border-[#BFDBFE] p-4 text-[13px] text-[#1E3A8A]">
                    <span className="font-semibold">Officer Next Steps: </span>
                    {investigation.recommended_actions.join(" · ")}
                  </div>
                )}

                <div className="text-[11.5px] text-[#64748B] flex items-center gap-1.5 pt-2 border-t border-[#E2E8F0]">
                  <Info className="w-3.5 h-3.5 text-[#1D4ED8] shrink-0" />
                  <span>{investigation.note}</span>
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 4: CUSTODY & EXPORT */}
        {activeTab === "custody" && (
          <div className="p-5 sm:p-6 space-y-5">
            <div className="grid sm:grid-cols-2 gap-4">
              <div className="rounded-xl border border-[#E2E8F0] p-4 space-y-3">
                <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[#0F172A]">
                  <ShieldCheck className="w-4 h-4 text-[#059669]" /> Evidence Integrity
                </div>
                <p className="text-[12.5px] text-[#64748B]">
                  Re-verify the AES-256-GCM encrypted audio file against its stored SHA-256 seal.
                </p>
                <div className="font-mono text-[11px] bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg px-3 py-2 text-[#475569] break-all">
                  {selected.integrity_hash_sha256 || "No hash stored"}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    onClick={handleVerify}
                    disabled={verifying}
                    className="h-9 px-3.5 inline-flex items-center gap-1.5 bg-[#ECFDF5] border border-[#A7F3D0] hover:bg-[#D1FAE5] rounded-lg text-[12.5px] font-semibold text-[#059669] disabled:opacity-50 cursor-pointer"
                  >
                    <ShieldCheck className="w-4 h-4" />
                    {verifying ? "Verifying…" : "Verify Integrity"}
                  </button>
                  <button
                    onClick={handleIntegrityDemo}
                    disabled={demoLoading || !selected.has_audio_file}
                    className="h-9 px-3.5 inline-flex items-center gap-1.5 bg-[#FFFBEB] border border-[#FCD34D] hover:bg-[#FEF3C7] rounded-lg text-[12.5px] font-semibold text-[#B45309] disabled:opacity-50 cursor-pointer"
                  >
                    {demoLoading ? "Testing…" : "Tamper Demo"}
                  </button>
                </div>
                {integrityDemo && (
                  <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-[11.5px] space-y-1">
                    <div className="font-semibold text-[#0F172A]">Non-Destructive Tamper Verification Demo</div>
                    <div className="font-mono text-[#059669] break-all">
                      Original Vault ({integrityDemo.original_verified ? "VERIFIED" : "FAIL"}): {integrityDemo.original_sha256.slice(0, 24)}…
                    </div>
                    <div className="font-mono text-[#DC2626] break-all">
                      Altered Demo Copy ({integrityDemo.tampered_copy_verified ? "VERIFIED" : "FAILS CHECK"}): {integrityDemo.tampered_copy_sha256.slice(0, 24)}…
                    </div>
                    <div className="text-[#64748B]">{integrityDemo.limits_explanation}</div>
                  </div>
                )}
              </div>

              <div className="rounded-xl border border-[#E2E8F0] p-4 space-y-3">
                <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[#0F172A]">
                  <FileAudio className="w-4 h-4 text-[#1D4ED8]" /> Re-run Transcription
                </div>
                <p className="text-[12.5px] text-[#64748B]">
                  Re-process the audio file with Sarvam AI using an optional language hint.
                </p>
                <div className="flex items-center gap-2">
                  <select
                    value={asrLang}
                    onChange={(e) => setAsrLang(e.target.value)}
                    className="h-9 px-3 bg-white border border-[#CBD5E1] rounded-lg text-[12.5px]"
                  >
                    <option value="auto">Auto Detect</option>
                    <option value="kn">Kannada (KN)</option>
                    <option value="te">Telugu (TE)</option>
                    <option value="ml">Malayalam (ML)</option>
                    <option value="ta">Tamil (TA)</option>
                    <option value="hi">Hindi (HI)</option>
                    <option value="en">English (EN)</option>
                  </select>
                  <button
                    onClick={handleReprocess}
                    disabled={reprocessing || !selected.has_audio_file}
                    className="h-9 px-3.5 inline-flex items-center gap-1.5 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[12.5px] font-semibold rounded-lg disabled:opacity-45 cursor-pointer"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${reprocessing ? "animate-spin" : ""}`} />
                    {reprocessing ? "Starting…" : "Re-transcribe"}
                  </button>
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 flex-wrap pt-4 border-t border-[#E2E8F0]">
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  onClick={handleCourtBundle}
                  className="h-9 px-3.5 inline-flex items-center gap-1.5 bg-white border border-[#CBD5E1] hover:bg-[#F1F5F9] text-[#0F172A] text-[12.5px] font-medium rounded-lg cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5 text-[#475569]" /> Open Review &amp; Handover Bundle
                </button>
                <button
                  onClick={toggleRetentionPanel}
                  className="h-9 px-3.5 inline-flex items-center gap-1.5 bg-white border border-[#CBD5E1] hover:bg-[#F1F5F9] text-[#0F172A] text-[12.5px] font-medium rounded-lg cursor-pointer"
                >
                  <Lock className="w-3.5 h-3.5 text-[#475569]" /> Privacy Policy ({retentionPolicy?.retention_days_default || 365}d)
                </button>
                {selected.prisoner_id && (
                  <Link
                    href={`/recordings/visitor-history?prisoner_id=${selected.prisoner_id}${selected.visitor_id ? `&visitor_id=${selected.visitor_id}` : ""}`}
                    className="h-9 px-3.5 inline-flex items-center gap-1.5 bg-white border border-[#CBD5E1] hover:bg-[#F1F5F9] text-[#0F172A] text-[12.5px] font-medium rounded-lg"
                  >
                    <History className="w-3.5 h-3.5 text-[#475569]" /> Visitor History
                  </Link>
                )}
              </div>
              <button
                onClick={handleDelete}
                className="h-9 px-3.5 inline-flex items-center gap-1.5 bg-[#FEF2F2] border border-[#FECACA] hover:bg-[#FEE2E2] text-[#DC2626] text-[12.5px] font-semibold rounded-lg cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" /> Delete Recording
              </button>
            </div>

            {showRetention && retentionPolicy && (
              <div className="p-4 rounded-xl bg-[#F8FAFC] border border-[#E2E8F0] text-[12px] space-y-2">
                <div className="font-semibold text-[#0F172A]">
                  Data Retention &amp; Access Policy ({retentionPolicy.retention_days_default} days default · AES-256-GCM at rest)
                </div>
                <div className="text-[#475569]">
                  <span className="font-semibold">Authorised to View:</span> {retentionPolicy.who_can_access_recordings.join(", ")}
                </div>
                <div className="text-[#475569]">
                  <span className="font-semibold">Authorised to Delete:</span> {retentionPolicy.who_can_authorise_deletion.join(", ")}
                </div>
                <div className="text-[#64748B]">
                  {retentionPolicy.privacy_notes.join(" ")}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

