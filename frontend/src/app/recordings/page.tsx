"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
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
  Search,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
  X,
} from "lucide-react";
import { API_BASE, apiFetch, getStoredToken, protectedAudioUrl } from "@/lib/api";
import { formatBytes, formatDateTime, formatDuration } from "@/lib/format";
import { ContextBadge, PriorityBadge, StatusBadge } from "@/components/Badges";
import type { Detection, Recording, RecordingDetail } from "@/types";

const ALLOWED_EXTS = [".wav", ".mp3", ".m4a", ".ogg", ".webm", ".flac"];
const SPEED_OPTIONS = [0.75, 1, 1.25, 1.5, 2];

function formatShortDate(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short" });
}

function speakerInitials(label: string): string {
  const m = label.match(/\d+/);
  if (m) return `S${m[0]}`;
  return (label || "S").slice(0, 2).toUpperCase();
}

function speakerStyle(label: string): string {
  const m = label.match(/\d+/);
  const n = m ? Number(m[0]) : 1;
  if (n % 3 === 2) return "bg-[#F4F4F0] text-[#3C4047] border-[#D8D8CF]";
  if (n % 3 === 0) return "bg-[#ECFDF3] text-[#067647] border-[#ABEFC6]";
  return "bg-[#141619] text-[#F4F4F1] border-[#141619]";
}

function formatCategoryLabel(code: string): string {
  return (code || "")
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Pure UI highlighting of matched signal words; never mutates stored transcript text. */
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
  const regex = new RegExp(`(${escaped.join("|")})`, "gi");
  const parts = text.split(regex);
  if (parts.length <= 1) return text;

  const lowerSet = new Set(cleaned.map((s) => s.toLowerCase()));
  return parts.map((part, idx) =>
    lowerSet.has(part.toLowerCase()) ? (
      <mark
        key={idx}
        className="bg-[#FEF3F2] text-[#B42318] border border-[#FECDCA] px-1 py-0 rounded font-semibold not-italic"
      >
        {part}
      </mark>
    ) : (
      <React.Fragment key={idx}>{part}</React.Fragment>
    )
  );
}

export default function RecordingsPage() {
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [selected, setSelected] = useState<RecordingDetail | null>(null);

  const [search, setSearch] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const [statusFilter, setStatusFilter] = useState("");
  const [flaggedOnly, setFlaggedOnly] = useState(false);

  const [transcriptFilter, setTranscriptFilter] = useState<"all" | "flagged" | "suppressed">("all");
  const [expandedSegIds, setExpandedSegIds] = useState<Record<string, boolean>>({});

  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadError, setUploadError] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [title, setTitle] = useState("");
  const [zone, setZone] = useState("Visitor Wing A");
  const [manualTranscript, setManualTranscript] = useState("");
  const [runAsr, setRunAsr] = useState(true);
  const [linkedAssignmentId, setLinkedAssignmentId] = useState("");
  const [selectedPrisonerId, setSelectedPrisonerId] = useState("");
  const [selectedVisitorId, setSelectedVisitorId] = useState("");
  const [prisonerOpts, setPrisonerOpts] = useState<{ id: string; prisoner_code: string; full_name: string }[]>([]);
  const [visitorOpts, setVisitorOpts] = useState<{ id: string; visitor_code: string; full_name: string; relationship_type: string }[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (typeof window !== "undefined") {
      const aid = new URLSearchParams(window.location.search).get("assignment_id");
      if (aid) setLinkedAssignmentId(aid);
    }
    apiFetch<{ id: string; prisoner_code: string; full_name: string }[]>("/visitor-history/prisoners")
      .then((list) => setPrisonerOpts(Array.isArray(list) ? list : []))
      .catch(() => setPrisonerOpts([]));
    apiFetch<{ id: string; visitor_code: string; full_name: string; relationship_type: string }[]>("/visitors?active_only=true")
      .then((list) => setVisitorOpts(Array.isArray(list) ? list : []))
      .catch(() => setVisitorOpts([]));
  }, []);

  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [reprocessing, setReprocessing] = useState(false);
  const [verifying, setVerifying] = useState(false);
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
  const [asrLang, setAsrLang] = useState("auto");
  const [showAddSeg, setShowAddSeg] = useState(false);
  const [segText, setSegText] = useState("");
  const [segStart, setSegStart] = useState("0");
  const [segEnd, setSegEnd] = useState("6");

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [mediaDuration, setMediaDuration] = useState(0);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [hoverSec, setHoverSec] = useState<number | null>(null);
  const stopAtRef = useRef<number | null>(null);

  const loadList = useCallback(async () => {
    const p = new URLSearchParams();
    if (search.trim()) p.set("search", search.trim());
    if (statusFilter) p.set("status", statusFilter);
    if (flaggedOnly) p.set("flagged_only", "true");
    const list = await apiFetch<Recording[]>(`/recordings?${p.toString()}`);
    setRecordings(list);
    return list;
  }, [search, statusFilter, flaggedOnly]);

  const loadDetail = useCallback(async (id: string) => {
    setNotice(null);
    stopAtRef.current = null;
    const detail = await apiFetch<RecordingDetail>(`/recordings/${id}`);
    setSelected(detail);
    setPlaying(false);
    setCurrentTime(0);
    setMediaDuration(0);
    setShowAddSeg(false);
    setExpandedSegIds({});
    setTranscriptFilter("all");
  }, []);

  useEffect(() => {
    loadList().then((list) => {
      if (list.length > 0 && !selected) {
        const params = new URLSearchParams(window.location.search);
        const paramId = params.get("id");
        const paramT = parseFloat(params.get("t") || "");
        const targetId = paramId && list.some((r) => r.id === paramId) ? paramId : list[0].id;
        loadDetail(targetId).then(() => {
          if (!Number.isNaN(paramT) && paramT > 0) {
            setTimeout(() => {
              if (audioRef.current) {
                audioRef.current.currentTime = paramT;
                setCurrentTime(paramT);
              }
            }, 350);
          }
        });
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadList]);

  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, selected?.id]);

  async function handleUpload(file: File) {
    setUploadError("");
    const lower = file.name.toLowerCase();
    if (!ALLOWED_EXTS.some((ext) => lower.endsWith(ext))) {
      setUploadError(`Unsupported format. Use: ${ALLOWED_EXTS.join(", ")}`);
      return;
    }
    setUploading(true);
    setUploadProgress(0);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("title", title);
      form.append("facility_zone", zone);
      if (selectedPrisonerId) form.append("prisoner_id", selectedPrisonerId);
      if (selectedVisitorId) form.append("visitor_id", selectedVisitorId);
      if (linkedAssignmentId) form.append("assignment_id", linkedAssignmentId);
      form.append("manual_transcript", manualTranscript);
      form.append("run_asr", String(runAsr));

      const token = getStoredToken() || "";
      const created = await new Promise<RecordingDetail>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", `${API_BASE}/recordings/upload`);
        if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable) setUploadProgress(Math.round((ev.loaded / ev.total) * 100));
        };
        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve(JSON.parse(xhr.responseText));
          } else {
            try {
              reject(new Error(JSON.parse(xhr.responseText).detail || "Upload failed."));
            } catch {
              reject(new Error("Upload failed."));
            }
          }
        };
        xhr.onerror = () => reject(new Error("Network error during upload."));
        xhr.send(form);
      });

      setTitle("");
      setManualTranscript("");
      setUploadOpen(false);
      await loadList();
      setSelected(created);
      setNotice({ kind: "ok", text: `Uploaded ${created.reference_code} and encrypted in vault.` });
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setUploading(false);
    }
  }

  async function handleReprocess() {
    if (!selected?.has_audio_file) return;
    setReprocessing(true);
    setNotice(null);
    try {
      const updated = await apiFetch<RecordingDetail>(
        `/recordings/${selected.id}/reprocess?language=${encodeURIComponent(asrLang)}`,
        { method: "POST" }
      );
      setSelected(updated);
      await loadList();
      setNotice({ kind: "ok", text: updated.processing_note || "Transcription updated." });
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Could not run transcription." });
    } finally {
      setReprocessing(false);
    }
  }

  async function handleVerify() {
    if (!selected) return;
    setVerifying(true);
    try {
      const res = await apiFetch<{ verified: boolean; reason?: string; checked_at?: string }>(
        `/recordings/${selected.id}/verify-integrity`,
        { method: "POST" }
      );
      setNotice({
        kind: res.verified ? "ok" : "error",
        text: res.verified
          ? `SHA-256 integrity verified · ${formatDateTime(res.checked_at)}`
          : res.reason || "Integrity verification failed.",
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
        // fallback silently
      }
    }
  }

  async function handleReviewBundle() {
    if (!selected) return;
    try {
      const token = getStoredToken() || "";
      const res = await fetch(`${API_BASE}/reports/review-bundle/${selected.id}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (!res.ok) throw new Error("Failed to generate Review & Handover Bundle.");
      const htmlText = await res.text();
      const blob = new Blob([htmlText], { type: "text/html;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank", "noopener,noreferrer");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Could not open Review Bundle." });
    }
  }

  async function handleDelete() {
    if (!selected || !window.confirm(`Delete ${selected.reference_code}?`)) return;
    await apiFetch(`/recordings/${selected.id}`, { method: "DELETE" });
    setSelected(null);
    const list = await loadList();
    if (list.length > 0) loadDetail(list[0].id);
  }

  async function handleAddSegment(e: React.FormEvent) {
    e.preventDefault();
    if (!selected || !segText.trim()) return;
    await apiFetch(`/recordings/${selected.id}/analyze-text`, {
      method: "POST",
      body: JSON.stringify({
        text: segText.trim(),
        speaker_label: "Speaker",
        start_time_sec: Number(segStart) || 0,
        end_time_sec: Number(segEnd) || 6,
      }),
    });
    setSegText("");
    setShowAddSeg(false);
    await loadDetail(selected.id);
    await loadList();
  }

  function seekTo(sec: number, autoStopAt?: number) {
    stopAtRef.current = autoStopAt ?? null;
    if (audioRef.current && selected?.has_audio_file) {
      audioRef.current.currentTime = sec;
      audioRef.current.playbackRate = playbackRate;
      audioRef.current.play().catch(() => {});
      setPlaying(true);
    }
    setCurrentTime(sec);
  }

  function toggleExpand(segId: string) {
    setExpandedSegIds((prev) => ({ ...prev, [segId]: !prev[segId] }));
  }

  const flaggedDetections = useMemo(
    () => (selected?.detections || []).filter((d) => d.category_code !== "ROUTINE"),
    [selected]
  );

  const detectionsBySegment = useMemo(() => {
    const map = new Map<string, Detection>();
    for (const d of selected?.detections || []) {
      if (d.segment_id) {
        const isSuppressed =
          d.evidence_strength === "SUPPRESSED_BY_CONTEXT" ||
          d.context_classification === "HYPOTHETICAL" ||
          d.context_classification === "REPORTED_SPEECH";
        if (d.category_code !== "ROUTINE" || isSuppressed || (d.matched_signals && d.matched_signals.length > 0)) {
          map.set(d.segment_id, d);
        }
      }
    }
    return map;
  }, [selected]);

  const suppressedCount = useMemo(() => {
    let count = 0;
    for (const d of detectionsBySegment.values()) {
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
  }, [detectionsBySegment]);

  const visibleSegments = useMemo(() => {
    const segs = selected?.segments || [];
    if (transcriptFilter === "all") return segs;
    if (transcriptFilter === "flagged") {
      return segs.filter((s) => {
        const d = detectionsBySegment.get(s.id);
        return s.is_flagged || (d ? d.category_code !== "ROUTINE" : false);
      });
    }
    return segs.filter((s) => {
      const d = detectionsBySegment.get(s.id);
      return Boolean(
        d &&
          (d.category_code === "ROUTINE" ||
            d.evidence_strength === "SUPPRESSED_BY_CONTEXT" ||
            d.context_classification === "HYPOTHETICAL" ||
            d.context_classification === "REPORTED_SPEECH")
      );
    });
  }, [selected, transcriptFilter, detectionsBySegment]);

  const effectiveDuration = selected
    ? selected.duration_seconds > 0
      ? selected.duration_seconds
      : mediaDuration || 1
    : 1;

  const progressPct = Math.max(0, Math.min(100, (currentTime / effectiveDuration) * 100));
  const flaggedRecordingsCount = useMemo(
    () => recordings.filter((r) => r.detection_count > 0).length,
    [recordings]
  );

  return (
    <div className="space-y-5 animate-p360-enter">
      {/* Clean Editorial Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="font-display text-[26px] font-bold tracking-[-0.03em] text-[#141619]">
              Recordings
            </h1>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-white border border-[#E2E2DB] text-[11px] font-medium text-[#575B62] tabular-nums">
              <FileAudio className="w-3 h-3 text-[#8A8F98]" />
              {recordings.length} total
              {flaggedRecordingsCount > 0 && (
                <>
                  <span className="text-[#D4D4CC]">·</span>
                  <span className="text-[#B42318] font-semibold">{flaggedRecordingsCount} flagged</span>
                </>
              )}
            </span>
          </div>
          <p className="text-[13px] text-[#575B62] mt-0.5">
            Audio recordings and transcripts.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Link
            href="/recordings/visitor-history"
            className="h-9 px-3.5 inline-flex items-center justify-center gap-1.5 bg-white border border-[#E2E2DB] hover:border-[#141619] text-[#3C4047] hover:text-[#141619] text-[12.5px] font-medium rounded-md transition"
          >
            <History className="w-3.5 h-3.5" /> Visitor History
          </Link>
          <button
            onClick={() => {
              setUploadError("");
              setUploadOpen(true);
            }}
            className="h-9 px-4 inline-flex items-center justify-center gap-2 bg-[#141619] hover:bg-[#252930] text-white text-[12.5px] font-semibold rounded-md transition shrink-0 cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" /> Upload Audio
          </button>
        </div>
      </div>

      {/* Upload Modal */}
      {uploadOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-[2px] p-4">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              const f = e.dataTransfer.files?.[0];
              if (f) handleUpload(f);
            }}
            className={`w-full max-w-lg bg-white border ${
              isDragging ? "border-[#141619] ring-2 ring-[#141619]/15" : "border-[#E2E2DB]"
            } rounded-xl shadow-2xl overflow-hidden animate-p360-enter`}
          >
            <div className="px-6 py-4 border-b border-[#ECECE7] flex items-center justify-between bg-[#FAFAF8]">
              <div>
                <h2 className="text-[14.5px] font-semibold text-[#141619]">Upload Audio Recording</h2>
                <p className="text-[12px] text-[#7C8088] mt-0.5">
                  Validated server-side &amp; encrypted with AES-256-GCM.
                </p>
              </div>
              <button
                onClick={() => setUploadOpen(false)}
                className="p-1.5 rounded-md text-[#7C8088] hover:text-[#141619] hover:bg-[#ECECE7] transition"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11.5px] font-medium text-[#575B62] mb-1">Title (optional)</label>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g. Booth Call – Bay A"
                    className="w-full px-3 py-2 bg-[#FAFAF8] border border-[#E2E2DB] rounded-md text-[13px] focus:bg-white focus:outline-none focus:border-[#141619]"
                  />
                </div>
                <div>
                  <label className="block text-[11.5px] font-medium text-[#575B62] mb-1">Facility Zone</label>
                  <input
                    type="text"
                    value={zone}
                    onChange={(e) => setZone(e.target.value)}
                    placeholder="Visitor Wing A"
                    className="w-full px-3 py-2 bg-[#FAFAF8] border border-[#E2E2DB] rounded-md text-[13px] focus:bg-white focus:outline-none focus:border-[#141619]"
                  />
                </div>
              </div>

              {(prisonerOpts.length > 0 || visitorOpts.length > 0) && (
                <div className="grid sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11.5px] font-medium text-[#575B62] mb-1">Prisoner (optional)</label>
                    <select
                      value={selectedPrisonerId}
                      onChange={(e) => setSelectedPrisonerId(e.target.value)}
                      className="w-full px-3 py-2 bg-[#FAFAF8] border border-[#E2E2DB] rounded-md text-[12.5px] focus:bg-white focus:outline-none focus:border-[#141619]"
                    >
                      <option value="">-- Optional Prisoner --</option>
                      {prisonerOpts.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.prisoner_code} — {p.full_name}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11.5px] font-medium text-[#575B62] mb-1">Visitor (optional)</label>
                    <select
                      value={selectedVisitorId}
                      onChange={(e) => setSelectedVisitorId(e.target.value)}
                      className="w-full px-3 py-2 bg-[#FAFAF8] border border-[#E2E2DB] rounded-md text-[12.5px] focus:bg-white focus:outline-none focus:border-[#141619]"
                    >
                      <option value="">-- Optional Visitor --</option>
                      {visitorOpts.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.visitor_code} — {v.full_name}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              )}

              <div>
                <label className="block text-[11.5px] font-medium text-[#575B62] mb-1">
                  Manual transcript override (optional)
                </label>
                <textarea
                  value={manualTranscript}
                  onChange={(e) => setManualTranscript(e.target.value)}
                  rows={3}
                  placeholder="Optional transcript lines (one per segment) for instant screening."
                  className="w-full px-3 py-2 bg-[#FAFAF8] border border-[#E2E2DB] rounded-md text-[13px] focus:bg-white focus:outline-none focus:border-[#141619]"
                />
              </div>

              <label className="flex items-center gap-2.5 text-[12.5px] text-[#575B62] cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={runAsr}
                  onChange={(e) => setRunAsr(e.target.checked)}
                  className="rounded border-[#C8C8C0]"
                />
                Run automatic speech-to-text (Sarvam AI · fallback local Whisper)
              </label>

              <input
                ref={fileInputRef}
                type="file"
                accept=".wav,.mp3,.m4a,.ogg,.webm,.flac,audio/*"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleUpload(f);
                }}
              />

              {uploading && (
                <div className="space-y-1.5 bg-[#FAFAF8] border border-[#E2E2DB] rounded-lg p-3">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="font-medium text-[#3C4047] flex items-center gap-2">
                      <RefreshCw className="w-3.5 h-3.5 animate-spin text-[#9A7424]" />
                      Uploading, encrypting &amp; transcribing…
                    </span>
                    <span className="font-mono font-semibold text-[#141619] tabular-nums">{uploadProgress}%</span>
                  </div>
                  <div className="h-1.5 bg-[#ECECE7] rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[#141619] transition-all duration-200 rounded-full"
                      style={{ width: `${uploadProgress}%` }}
                    />
                  </div>
                </div>
              )}

              {uploadError && (
                <div className="p-3 bg-[#FEF3F2] border border-[#FECDCA] text-[12.5px] text-[#B42318] rounded-lg flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" /> {uploadError}
                </div>
              )}

              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                className="w-full py-5 border border-dashed border-[#C8C8C0] hover:border-[#141619] hover:bg-[#F6F6F3] bg-[#FAFAF8] rounded-lg text-[13px] font-medium text-[#3C4047] transition-all disabled:opacity-50 flex flex-col items-center gap-1.5 cursor-pointer"
              >
                <Upload className="w-5 h-5 text-[#7C8088]" />
                <span>{uploading ? "Processing audio…" : "Choose or drop an audio file"}</span>
                <span className="text-[11px] font-normal text-[#8A8F98]">
                  WAV · MP3 · M4A · FLAC · OGG · WebM (max 100 MB)
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main 2-column Workspace */}
      <div className="grid lg:grid-cols-12 gap-5 items-start">
        {/* Left Queue */}
        <div className="lg:col-span-4 space-y-3 lg:sticky lg:top-[72px]">
          <div className="p360-card p-3 space-y-2.5">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[#8A8F98]" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search title, ID or spoken words…"
                  className="w-full pl-8 pr-7 py-2 bg-[#FAFAF8] border border-[#E2E2DB] rounded-md text-[12.5px] placeholder:text-[#8A8F98] focus:bg-white focus:outline-none focus:border-[#141619] transition"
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
              <button
                type="button"
                onClick={() => setShowFilters((v) => !v)}
                className={`p-2 border rounded-md transition-colors cursor-pointer ${
                  showFilters || statusFilter
                    ? "bg-[#141619] text-white border-[#141619]"
                    : "bg-[#FAFAF8] text-[#575B62] border-[#E2E2DB] hover:bg-white hover:text-[#141619]"
                }`}
                title="Status filter"
              >
                <SlidersHorizontal className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-1 bg-[#F4F4F0] p-0.5 rounded-md border border-[#E6E6DE]">
              <button
                type="button"
                onClick={() => setFlaggedOnly(false)}
                className={`flex-1 py-1 text-[11.5px] font-medium rounded transition cursor-pointer ${
                  !flaggedOnly ? "bg-white text-[#141619] shadow-sm" : "text-[#575B62] hover:text-[#141619]"
                }`}
              >
                All
              </button>
              <button
                type="button"
                onClick={() => setFlaggedOnly(true)}
                className={`flex-1 py-1 text-[11.5px] font-medium rounded transition inline-flex items-center justify-center gap-1 cursor-pointer ${
                  flaggedOnly ? "bg-[#B42318] text-white shadow-sm" : "text-[#575B62] hover:text-[#B42318]"
                }`}
              >
                <ShieldAlert className="w-3 h-3" />
                Flagged
              </button>
            </div>

            {showFilters && (
              <div className="pt-2 border-t border-[#ECECE7]">
                <label className="block text-[11px] font-medium text-[#7C8088] mb-1">Processing status</label>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-[#FAFAF8] border border-[#E2E2DB] rounded-md text-[12px] focus:bg-white focus:outline-none focus:border-[#141619]"
                >
                  <option value="">All Statuses</option>
                  <option value="COMPLETED">Completed</option>
                  <option value="TRANSCRIPTION_PENDING">Pending Transcription</option>
                </select>
              </div>
            )}
          </div>

          <div className="p360-card overflow-hidden">
            <div className="divide-y divide-[#F1F1EC] max-h-[calc(100vh-280px)] min-h-[320px] overflow-y-auto">
              {recordings.length === 0 ? (
                <div className="p-10 text-center space-y-2">
                  <FileAudio className="w-6 h-6 text-[#B8B8B0] mx-auto" />
                  <p className="text-[13px] font-medium text-[#575B62]">No recordings match</p>
                  <p className="text-[11.5px] text-[#8A8F98]">Try clearing search or filters.</p>
                </div>
              ) : (
                recordings.map((rec) => {
                  const active = selected?.id === rec.id;
                  const hasFlags = rec.detection_count > 0;
                  const primaryLang = rec.detected_languages?.[0];
                  return (
                    <button
                      key={rec.id}
                      onClick={() => loadDetail(rec.id)}
                      className={`relative w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                        active ? "bg-[#F6F6F2]" : "hover:bg-[#FAFAF8]"
                      }`}
                    >
                      {active && (
                        <span
                          aria-hidden="true"
                          className="absolute left-0 top-0 bottom-0 w-[2.5px] bg-[#141619]"
                        />
                      )}

                      <div className="flex items-start justify-between gap-2.5">
                        <span
                          className={`text-[13px] leading-snug line-clamp-1 ${
                            active ? "font-semibold text-[#141619]" : "font-medium text-[#2A2D32]"
                          }`}
                        >
                          {rec.title}
                        </span>
                        {hasFlags ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-[#FEF3F2] border border-[#FECDCA] text-[10px] font-semibold text-[#B42318] shrink-0 tabular-nums">
                            <span className="w-1.5 h-1.5 rounded-full bg-[#B42318]" />
                            {rec.detection_count}
                          </span>
                        ) : (
                          <span className="text-[10.5px] text-[#8A8F98] shrink-0">Clean</span>
                        )}
                      </div>

                      <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-[#7C8088]">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-mono text-[#8A8F98] truncate">{rec.reference_code}</span>
                          {primaryLang && (
                            <span className="px-1.5 py-[1px] rounded bg-[#F1F1EC] text-[#575B62] font-semibold uppercase text-[9.5px] shrink-0">
                              {primaryLang}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0 tabular-nums">
                          {rec.created_at && (
                            <span className="text-[#8A8F98]">{formatShortDate(rec.created_at)}</span>
                          )}
                          <span className="font-mono font-medium text-[#3C4047]">
                            {formatDuration(rec.duration_seconds)}
                          </span>
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>

        {/* Right Inspector */}
        <div className="lg:col-span-8 space-y-5">
          {!selected ? (
            <div className="p360-card p-16 text-center space-y-2.5">
              <Volume2 className="w-6 h-6 text-[#B8B8B0] mx-auto" />
              <p className="text-[13.5px] font-medium text-[#3C4047]">Select a recording to inspect</p>
              <p className="text-[12px] text-[#8A8F98]">
                Play audio, verify SHA-256 integrity, and review flagged moments.
              </p>
            </div>
          ) : (
            <>
              <div className="p360-card p-5 sm:p-6 space-y-5">
                <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
                  <div className="min-w-0 space-y-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-[11px] font-medium text-[#575B62] bg-[#F4F4F0] px-2 py-0.5 rounded">
                        {selected.reference_code}
                      </span>
                      <StatusBadge status={selected.processing_status} />
                      <span
                        title="AES-256-GCM envelope encrypted at rest."
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-[#ECFDF3] text-[#067647] border border-[#ABEFC6]"
                      >
                        <Lock className="w-2.5 h-2.5" /> Encrypted
                      </span>
                      {selected.asr_engine_used && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-medium bg-[#F4F4F0] text-[#575B62]">
                          <Sparkles className="w-2.5 h-2.5 text-[#9A7424]" />
                          {selected.asr_engine_used}
                        </span>
                      )}
                    </div>

                    <h2 className="text-[19px] font-bold tracking-[-0.025em] text-[#141619] truncate">
                      {selected.title}
                    </h2>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-[#7C8088]">
                      <span className="inline-flex items-center gap-1.5">
                        <MapPin className="w-3.5 h-3.5" />
                        {selected.facility_zone}
                      </span>
                      <span className="inline-flex items-center gap-1.5 tabular-nums">
                        <Clock className="w-3.5 h-3.5" />
                        {formatDuration(selected.duration_seconds > 0 ? selected.duration_seconds : mediaDuration)}
                      </span>
                      {selected.file_size_bytes > 0 && (
                        <span className="inline-flex items-center gap-1.5 tabular-nums">
                          <HardDrive className="w-3.5 h-3.5" />
                          {formatBytes(selected.file_size_bytes)}
                        </span>
                      )}
                      <span
                        className={`inline-flex items-center gap-1.5 font-medium ${
                          flaggedDetections.length > 0 ? "text-[#B42318]" : "text-[#067647]"
                        }`}
                      >
                        {flaggedDetections.length > 0
                          ? `${flaggedDetections.length} flag${flaggedDetections.length !== 1 ? "s" : ""}`
                          : "No flags"}
                      </span>
                      {selected.prisoner_name && (
                        <span className="text-[#3C4047] font-medium">
                          {selected.prisoner_name} ({selected.prisoner_code})
                          {selected.visitor_name ? ` · ${selected.visitor_name}` : ""}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                    {selected.prisoner_id && (
                      <Link
                        href={`/recordings/visitor-history?prisoner_id=${selected.prisoner_id}${selected.visitor_id ? `&visitor_id=${selected.visitor_id}` : ""}`}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-[#FAFAF8] border border-[#E2E2DB] hover:border-[#141619] rounded-md text-[11.5px] font-medium text-[#3C4047] transition"
                      >
                        <History className="w-3.5 h-3.5" />
                        <span className="hidden xl:inline">History</span>
                      </Link>
                    )}
                    {selected.has_audio_file && (
                      <div className="inline-flex items-center bg-[#FAFAF8] border border-[#E2E2DB] rounded-md p-0.5">
                        <select
                          value={asrLang}
                          onChange={(e) => setAsrLang(e.target.value)}
                          className="pl-2 pr-1 py-1 text-[11.5px] font-medium bg-transparent text-[#3C4047] focus:outline-none cursor-pointer"
                          title="Language hint for re-transcription"
                        >
                          <option value="auto">Auto</option>
                          <option value="kn">KN</option>
                          <option value="hi">HI</option>
                          <option value="en">EN</option>
                          <option value="ta">TA</option>
                        </select>
                        <button
                          onClick={handleReprocess}
                          disabled={reprocessing}
                          title="Re-run Speech-to-Text"
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11.5px] font-medium text-[#3C4047] hover:text-[#141619] hover:bg-white rounded transition disabled:opacity-40 cursor-pointer"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${reprocessing ? "animate-spin text-[#9A7424]" : ""}`} />
                          <span className="hidden xl:inline">{reprocessing ? "Running…" : "Re-transcribe"}</span>
                        </button>
                      </div>
                    )}

                    <button
                      onClick={handleVerify}
                      disabled={verifying}
                      title="Verify SHA-256 Vault Integrity"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-[#ECFDF3] border border-[#ABEFC6] hover:bg-[#D1FADF] rounded-md text-[11.5px] font-medium text-[#067647] transition disabled:opacity-50 cursor-pointer"
                    >
                      <ShieldCheck className={`w-3.5 h-3.5 ${verifying ? "animate-pulse" : ""}`} />
                      <span className="hidden xl:inline">Verify</span>
                    </button>

                    {selected.has_audio_file && (
                      <button
                        onClick={handleIntegrityDemo}
                        disabled={demoLoading}
                        title="Demonstrate tamper detection on a safe temporary copy without modifying the original recording"
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-[#FFFAEB] border border-[#FEDF89] hover:bg-[#FEF0C7] rounded-md text-[11.5px] font-medium text-[#B54708] transition disabled:opacity-50 cursor-pointer"
                      >
                        <span>{demoLoading ? "Testing…" : "Tamper Demo"}</span>
                      </button>
                    )}

                    <button
                      onClick={toggleRetentionPanel}
                      title="Retention, Access & Deletion Policy"
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-[#FAFAF8] border border-[#E2E2DB] hover:border-[#141619] rounded-md text-[11.5px] font-medium text-[#3C4047] transition cursor-pointer"
                    >
                      <span>Privacy ({selected.retention_days}d)</span>
                    </button>

                    <button
                      onClick={handleReviewBundle}
                      title="Printable Review & Handover Bundle"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-[#141619] hover:bg-[#252930] rounded-md text-[11.5px] font-medium text-white transition cursor-pointer"
                    >
                      <FileText className="w-3.5 h-3.5" />
                      <span className="hidden xl:inline">Review Bundle</span>
                    </button>

                    <button
                      onClick={handleDelete}
                      title="Delete recording"
                      className="p-2 bg-white border border-[#E2E2DB] hover:bg-[#FEF3F2] hover:border-[#FECDCA] rounded-md text-[#7C8088] hover:text-[#B42318] transition cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {notice && (
                  <div
                    className={`px-3.5 py-2.5 rounded-lg border text-[12px] flex items-center justify-between gap-2 animate-p360-enter ${
                      notice.kind === "ok"
                        ? "bg-[#ECFDF3] border-[#ABEFC6] text-[#067647]"
                        : "bg-[#FEF3F2] border-[#FECDCA] text-[#B42318]"
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {notice.kind === "ok" ? (
                        <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      ) : (
                        <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                      )}
                      <span className="truncate">{notice.text}</span>
                    </div>
                    <button type="button" onClick={() => setNotice(null)} className="opacity-60 hover:opacity-100">
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {integrityDemo && (
                  <div className="p-3.5 rounded-lg border border-[#FEDF89] bg-[#FFFAEB]/75 space-y-2 text-[12px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#B54708]">
                        Integrity Demonstration (Safe In-Memory Copy — Original Untouched: {integrityDemo.original_untouched ? "YES" : "NO"})
                      </span>
                      <button type="button" onClick={() => setIntegrityDemo(null)} className="text-[#7C8088] hover:text-[#141619]">
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="grid sm:grid-cols-2 gap-2.5">
                      <div className="bg-white border border-[#ABEFC6] rounded p-2.5">
                        <div className="font-semibold text-[#067647]">
                          Original Vault Recording · {integrityDemo.original_verified ? "VERIFIED" : "FAILED"}
                        </div>
                        <div className="font-mono text-[10.5px] text-[#575B62] break-all mt-1">
                          SHA-256: {integrityDemo.original_sha256}
                        </div>
                      </div>
                      <div className="bg-white border border-[#FECDCA] rounded p-2.5">
                        <div className="font-semibold text-[#B42318]">
                          Modified Demo Copy (1 byte flipped) · {integrityDemo.tampered_copy_verified ? "VERIFIED" : "FAILED (Detected)"}
                        </div>
                        <div className="font-mono text-[10.5px] text-[#575B62] break-all mt-1">
                          SHA-256: {integrityDemo.tampered_copy_sha256}
                        </div>
                      </div>
                    </div>
                    <p className="text-[11.5px] text-[#575B62]">{integrityDemo.limits_explanation}</p>
                  </div>
                )}

                {showRetention && retentionPolicy && (
                  <div className="p-3.5 rounded-lg border border-[#E2E2DB] bg-[#FAFAF8] space-y-2 text-[12px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-[#141619]">
                        Retention &amp; Privacy Governance ({retentionPolicy.retention_days_default} Days · Auto-Purge: {retentionPolicy.auto_purge_enabled ? "ON" : "OFF"} · Encryption: {retentionPolicy.encryption_at_rest ? "AES-256-GCM" : "Vault Key Unset"})
                      </span>
                      <button type="button" onClick={() => setShowRetention(false)} className="text-[#7C8088] hover:text-[#141619]">
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div className="grid sm:grid-cols-3 gap-2 text-[11.5px]">
                      <div className="bg-white border border-[#E2E2DB] rounded p-2">
                        <div className="font-semibold text-[#141619]">Who Can Access</div>
                        <div className="text-[#575B62] mt-0.5">{retentionPolicy.who_can_access_recordings.join(", ")}</div>
                      </div>
                      <div className="bg-white border border-[#E2E2DB] rounded p-2">
                        <div className="font-semibold text-[#141619]">Who Can Export Bundles</div>
                        <div className="text-[#575B62] mt-0.5">{retentionPolicy.who_can_export_review_bundle.join(", ")}</div>
                      </div>
                      <div className="bg-white border border-[#E2E2DB] rounded p-2">
                        <div className="font-semibold text-[#141619]">Who Can Authorise Deletion</div>
                        <div className="text-[#575B62] mt-0.5">{retentionPolicy.who_can_authorise_deletion.join("; ")}</div>
                      </div>
                    </div>
                    <div className="text-[11px] text-[#575B62]">
                      Excluded roles: {retentionPolicy.excluded_roles.join(", ")}. {retentionPolicy.privacy_notes[0]}
                    </div>
                  </div>
                )}

                {/* Minimal Matte Charcoal Waveform Player */}
                <div className="bg-[#16181C] rounded-lg p-4 sm:p-5 text-white">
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
                          audioRef.current.play().catch(() => {});
                          setPlaying(true);
                        }
                      }}
                      aria-label={playing ? "Pause audio" : "Play audio"}
                      className="w-10 h-10 rounded-full bg-white text-[#141619] hover:bg-[#F1F1EC] active:scale-95 flex items-center justify-center shrink-0 disabled:opacity-35 transition cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
                    >
                      {playing ? (
                        <Pause className="w-4 h-4 fill-[#141619]" />
                      ) : (
                        <Play className="w-4 h-4 fill-[#141619] ml-0.5" />
                      )}
                    </button>

                    <div
                      className="relative flex-1 h-11 flex items-center gap-[3px] select-none"
                      onMouseLeave={() => setHoverSec(null)}
                    >
                      {(selected.waveform_peaks?.length ? selected.waveform_peaks : Array(48).fill(0.24)).map(
                        (peak, i, arr) => {
                          const barTime = (i / arr.length) * effectiveDuration;
                          const played = barTime <= currentTime;
                          const isFlaggedBar = flaggedDetections.some(
                            (d) => barTime >= d.start_time_sec && barTime <= d.end_time_sec
                          );
                          return (
                            <button
                              key={i}
                              type="button"
                              onClick={() => seekTo(barTime)}
                              onMouseEnter={() => setHoverSec(barTime)}
                              style={{ height: `${Math.max(18, Math.min(100, peak * 100))}%` }}
                              className={`flex-1 rounded-full transition-colors duration-100 cursor-pointer focus:outline-none ${
                                isFlaggedBar
                                  ? played
                                    ? "bg-[#F04438]"
                                    : "bg-[#D92D20]/70 hover:bg-[#F04438]"
                                  : played
                                  ? "bg-white"
                                  : "bg-white/25 hover:bg-white/45"
                              }`}
                              aria-label={`Seek to ${formatDuration(barTime)}`}
                            />
                          );
                        }
                      )}

                      <span
                        aria-hidden="true"
                        style={{ left: `${progressPct}%` }}
                        className="pointer-events-none absolute top-0 bottom-0 w-[1.5px] -translate-x-1/2 bg-[#D4A843] rounded-full"
                      />

                      {hoverSec !== null && (
                        <div
                          style={{ left: `${Math.max(4, Math.min(96, (hoverSec / effectiveDuration) * 100))}%` }}
                          className="pointer-events-none absolute -top-7 -translate-x-1/2 px-1.5 py-0.5 rounded bg-black/90 text-[10px] font-mono text-white"
                        >
                          {formatDuration(hoverSec)}
                        </div>
                      )}
                    </div>

                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <span className="font-mono text-[12px] text-white/90 tabular-nums">
                        {formatDuration(currentTime)}
                        <span className="text-white/40"> / {formatDuration(effectiveDuration)}</span>
                      </span>
                      <div className="flex items-center gap-0.5">
                        {SPEED_OPTIONS.map((sp) => (
                          <button
                            key={sp}
                            type="button"
                            onClick={() => setPlaybackRate(sp)}
                            className={`px-1.5 py-[1px] rounded text-[10px] font-mono transition cursor-pointer ${
                              playbackRate === sp
                                ? "bg-white/20 text-white font-semibold"
                                : "text-white/40 hover:text-white/80"
                            }`}
                          >
                            {sp}×
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {flaggedDetections.length > 0 && (
                    <div className="mt-4 pt-3 border-t border-white/10 flex items-center justify-between gap-3 flex-wrap">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[10px] uppercase tracking-wider font-semibold text-white/45 mr-1">
                          Flags
                        </span>
                        {flaggedDetections.map((d) => {
                          const isActive =
                            currentTime >= d.start_time_sec &&
                            currentTime <= Math.max(d.end_time_sec, d.start_time_sec + 0.5);
                          return (
                            <button
                              key={d.id}
                              type="button"
                              onClick={() => seekTo(d.start_time_sec, d.end_time_sec)}
                              className={`inline-flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-0.5 rounded-full border transition cursor-pointer ${
                                isActive
                                  ? "bg-[#D92D20] border-[#F04438] text-white"
                                  : "bg-white/[0.06] border-white/15 text-white/85 hover:bg-[#D92D20]/30 hover:border-[#F04438]/50"
                              }`}
                            >
                              <Play className="w-2.5 h-2.5 fill-current" />
                              <span className="font-mono">{formatDuration(d.start_time_sec)}</span>
                              <span className="opacity-50">·</span>
                              <span>{formatCategoryLabel(d.category_code)}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Clean Transcript Card */}
              <div className="p360-card overflow-hidden">
                <div className="px-5 sm:px-6 py-3.5 border-b border-[#ECECE7] flex items-center justify-between gap-3 flex-wrap">
                  <div className="flex items-center gap-2.5">
                    <h3 className="text-[14px] font-semibold text-[#141619]">Transcript</h3>
                    <span className="px-2 py-0.5 rounded-full bg-[#F4F4F0] text-[11px] font-medium text-[#575B62] tabular-nums">
                      {visibleSegments.length} line{visibleSegments.length !== 1 ? "s" : ""}
                    </span>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    <div className="inline-flex rounded-md border border-[#E2E2DB] bg-white p-0.5 text-[11.5px]">
                      {(
                        [
                          { id: "all", label: "All" },
                          { id: "flagged", label: `Flagged (${flaggedDetections.length})` },
                          { id: "suppressed", label: `Ignored / Suppressed (${suppressedCount})` },
                        ] as const
                      ).map((opt) => (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setTranscriptFilter(opt.id)}
                          className={`px-2 py-0.5 rounded font-medium transition cursor-pointer ${
                            transcriptFilter === opt.id
                              ? opt.id === "flagged"
                                ? "bg-[#FEF3F2] text-[#B42318]"
                                : opt.id === "suppressed"
                                ? "bg-[#FFFAEB] text-[#B54708]"
                                : "bg-[#141619] text-white"
                              : "text-[#575B62] hover:bg-[#FAFAF8]"
                          }`}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowAddSeg((v) => !v)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#E2E2DB] bg-white hover:bg-[#FAFAF8] text-[11.5px] font-medium text-[#3C4047] transition cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" /> Add line
                    </button>
                  </div>
                </div>

                {showAddSeg && (
                  <form onSubmit={handleAddSegment} className="p-5 bg-[#FAFAF8] border-b border-[#E2E2DB] space-y-3">
                    <textarea
                      required
                      rows={2}
                      value={segText}
                      onChange={(e) => setSegText(e.target.value)}
                      placeholder="Paste or type spoken line (English, ಕನ್ನಡ, हिन्दी, or code-mixed)…"
                      className="w-full px-3 py-2 bg-white border border-[#E2E2DB] rounded-md text-[13px] focus:outline-none focus:border-[#141619]"
                    />
                    <div className="flex items-center gap-2 flex-wrap">
                      <label className="text-[11.5px] text-[#7C8088]">Start (s)</label>
                      <input
                        type="number"
                        step="0.5"
                        min="0"
                        value={segStart}
                        onChange={(e) => setSegStart(e.target.value)}
                        className="w-20 px-2.5 py-1.5 bg-white border border-[#E2E2DB] rounded-md text-[12px] tabular-nums"
                      />
                      <label className="text-[11.5px] text-[#7C8088] ml-1">End (s)</label>
                      <input
                        type="number"
                        step="0.5"
                        min="0"
                        value={segEnd}
                        onChange={(e) => setSegEnd(e.target.value)}
                        className="w-20 px-2.5 py-1.5 bg-white border border-[#E2E2DB] rounded-md text-[12px] tabular-nums"
                      />
                      <button
                        type="submit"
                        className="ml-auto px-4 py-1.5 bg-[#141619] hover:bg-[#252930] text-white text-[12px] font-semibold rounded-md cursor-pointer"
                      >
                        Analyse Line
                      </button>
                    </div>
                  </form>
                )}

                <div className="divide-y divide-[#F1F1EC]">
                  {visibleSegments.length === 0 ? (
                    <div className="p-10 text-sm text-[#8A8F98] text-center">
                      {selected.segments.length === 0 ? (
                        <>
                          No transcript yet. Use <strong>Re-transcribe</strong> or <strong>+ Add line</strong>.
                        </>
                      ) : (
                        <>No flagged lines in this recording.</>
                      )}
                    </div>
                  ) : (
                    visibleSegments.map((seg) => {
                      const det = detectionsBySegment.get(seg.id);
                      const isSuppressed = Boolean(
                        det &&
                          (det.category_code === "ROUTINE" ||
                            det.evidence_strength === "SUPPRESSED_BY_CONTEXT" ||
                            det.context_classification === "HYPOTHETICAL" ||
                            det.context_classification === "REPORTED_SPEECH")
                      );
                      const isFlagged = Boolean(det && !isSuppressed);
                      const isUncertain = typeof seg.asr_confidence === "number" && seg.asr_confidence < 0.72;
                      const isPlayingNow =
                        selected.has_audio_file &&
                        playing &&
                        currentTime >= seg.start_time_sec &&
                        currentTime <= Math.max(seg.end_time_sec, seg.start_time_sec + 0.5);
                      const isExpanded = Boolean(expandedSegIds[seg.id]);

                      return (
                        <div
                          key={seg.id}
                          className={`relative px-5 sm:px-6 py-4 transition-colors ${
                            isPlayingNow
                              ? "bg-[#FFFAEB]/75"
                              : isFlagged
                              ? "bg-[#FEF3F2]/30 hover:bg-[#FEF3F2]/55"
                              : isSuppressed
                              ? "bg-[#FAFAF7] hover:bg-[#F5F5F0]"
                              : "hover:bg-[#FAFAF8]"
                          }`}
                        >
                          {(isPlayingNow || isFlagged || isSuppressed) && (
                            <span
                              aria-hidden="true"
                              className={`absolute left-0 top-0 bottom-0 w-[2.5px] ${
                                isPlayingNow ? "bg-[#B54708]" : isFlagged ? "bg-[#B42318]" : "bg-[#B54708]/55"
                              }`}
                            />
                          )}

                          <div className="flex items-start gap-3.5">
                            <button
                              type="button"
                              onClick={() => seekTo(seg.start_time_sec, seg.end_time_sec)}
                              title={`Play from ${formatDuration(seg.start_time_sec)}`}
                              className={`mt-0.5 inline-flex items-center gap-1 px-2 py-1 rounded font-mono text-[11px] font-medium shrink-0 tabular-nums transition cursor-pointer ${
                                isPlayingNow
                                  ? "bg-[#141619] text-white"
                                  : isFlagged
                                  ? "bg-[#FEF3F2] text-[#B42318] border border-[#FECDCA] hover:bg-[#B42318] hover:text-white"
                                  : "bg-[#F4F4F0] text-[#575B62] hover:bg-[#141619] hover:text-white"
                              }`}
                            >
                              <Play className="w-2.5 h-2.5 fill-current" />
                              {formatDuration(seg.start_time_sec)}
                            </button>

                            <div className="flex-1 min-w-0">
                              <div className="flex items-center justify-between gap-2 flex-wrap">
                                <div className="flex items-center gap-2 text-[12px]">
                                  <span
                                    className={`inline-flex items-center justify-center w-5 h-5 rounded-full text-[9.5px] font-bold border ${speakerStyle(
                                      seg.speaker_label
                                    )}`}
                                  >
                                    {speakerInitials(seg.speaker_label)}
                                  </span>
                                  <span className="font-semibold text-[#141619]">{seg.speaker_label}</span>
                                  {seg.speaker_uncertainty && (
                                    <span className="text-[10.5px] text-[#8A8F98]">unverified</span>
                                  )}
                                  <span className="px-1.5 py-0.5 rounded bg-[#F4F4F0] text-[10.5px] font-medium text-[#575B62]">
                                    {seg.language_label}
                                  </span>
                                  {isUncertain && (
                                    <span
                                      title="Low speech-to-text confidence — verify against original audio"
                                      className="text-[10px] font-semibold px-1.5 py-0.5 bg-[#FFFAEB] border border-[#FEDF89] rounded text-[#B54708]"
                                    >
                                      Uncertain ({Math.round((seg.asr_confidence || 0) * 100)}%)
                                    </span>
                                  )}
                                  {seg.text_mode === "ENGLISH_TRANSLATION" && (
                                    <span className="text-[10px] font-semibold px-1.5 py-0.5 bg-[#FFFAEB] border border-[#FEDF89] rounded text-[#B54708]">
                                      EN Translation
                                    </span>
                                  )}
                                </div>

                                {det && (
                                  <div className="flex items-center gap-1.5">
                                    <ContextBadge context={det.context_classification} />
                                    <PriorityBadge priority={det.priority} />
                                  </div>
                                )}
                              </div>

                              <p className="mt-2 text-[15px] leading-relaxed font-medium text-[#141619] break-words">
                                {det
                                  ? renderHighlightedText(seg.text, det.matched_signals || [])
                                  : seg.text}
                              </p>

                              {det && (
                                <div className="mt-2.5">
                                  <div className="flex items-center justify-between gap-2 flex-wrap">
                                    <div className="flex items-center gap-1.5 flex-wrap text-[11.5px]">
                                      <span className={`font-medium ${isFlagged ? "text-[#B42318]" : "text-[#B54708]"}`}>
                                        {isFlagged ? `Flagged: ${det.category_name}` : `Ignored / Suppressed (${det.context_classification.replace(/_/g, " ")})`}
                                      </span>
                                      {det.matched_signals?.length > 0 && (
                                        <>
                                          <span className="text-[#D4D4CC]">·</span>
                                          {det.matched_signals.map((sig, i) => (
                                            <span
                                              key={i}
                                              className={`px-1.5 py-0.5 rounded bg-white border font-mono text-[10.5px] font-medium ${
                                                isFlagged
                                                  ? "border-[#FECDCA] text-[#B42318]"
                                                  : "border-[#FEDF89] text-[#B54708]"
                                              }`}
                                            >
                                              {sig}
                                            </span>
                                          ))}
                                        </>
                                      )}
                                    </div>

                                    <button
                                      type="button"
                                      onClick={() => toggleExpand(seg.id)}
                                      className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#7C8088] hover:text-[#141619] transition cursor-pointer"
                                    >
                                      {isExpanded ? (
                                        <>
                                          Hide comparison <ChevronUp className="w-3.5 h-3.5" />
                                        </>
                                      ) : (
                                        <>
                                          Why {isFlagged ? "flagged" : "ignored"} <ChevronDown className="w-3.5 h-3.5" />
                                        </>
                                      )}
                                    </button>
                                  </div>

                                  {isExpanded && (
                                    <div className="mt-2.5 p-3 rounded-lg bg-white border border-[#E2E2DB] space-y-2 text-[12px] text-[#575B62] animate-p360-enter">
                                      <div className="flex items-center justify-between gap-2 flex-wrap">
                                        <span className={`font-semibold ${isFlagged ? "text-[#B42318]" : "text-[#B54708]"}`}>
                                          {isFlagged ? "Flag reason" : "Suppression / ignore reason"}
                                        </span>
                                        <button
                                          type="button"
                                          onClick={() => seekTo(seg.start_time_sec, seg.end_time_sec)}
                                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#141619] text-white text-[11px] font-medium cursor-pointer"
                                        >
                                          <Play className="w-2.5 h-2.5 fill-current" /> Replay ({formatDuration(seg.start_time_sec)})
                                        </button>
                                      </div>
                                      <p className="leading-relaxed">{det.explanation}</p>
                                      {det.surrounding_context && (
                                        <p className="text-[11.5px] text-[#575B62] bg-[#FAFAF8] border border-[#E2E2DB] rounded p-2">
                                          <span className="font-semibold text-[#141619] not-italic">Nearby dialogue: </span>
                                          “{det.surrounding_context.slice(0, 280)}”
                                        </p>
                                      )}
                                      <div className="flex items-center gap-3 pt-1 text-[10.5px] font-mono text-[#8A8F98] flex-wrap">
                                        <span>Timestamp: {formatDuration(seg.start_time_sec)}</span>
                                        <span>Engine: {det.model_name}</span>
                                        <span>Status: {det.review_status}</span>
                                      </div>
                                    </div>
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
            </>
          )}
        </div>
      </div>
    </div>
  );
}
