"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  FileAudio,
  HardDrive,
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
  if (n % 3 === 2) return "bg-indigo-100 text-indigo-800 border-indigo-200";
  if (n % 3 === 0) return "bg-emerald-100 text-emerald-800 border-emerald-200";
  return "bg-slate-900 text-amber-300 border-slate-800";
}

function formatCategoryLabel(code: string): string {
  return (code || "")
    .replace(/_/g, " ")
    .toLowerCase()
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

/**
 * Pure visual highlighting of matched signal terms inside a transcript line.
 * Never alters stored transcript text.
 */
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
        className="bg-rose-100 text-rose-900 border border-rose-200/80 px-1 py-0 rounded font-semibold not-italic"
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

  // Search & optional filters
  const [search, setSearch] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const [statusFilter, setStatusFilter] = useState("");
  const [flaggedOnly, setFlaggedOnly] = useState(false);

  // Transcript view state
  const [transcriptFlaggedOnly, setTranscriptFlaggedOnly] = useState(false);
  const [expandedSegIds, setExpandedSegIds] = useState<Record<string, boolean>>({});

  // Upload modal
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadError, setUploadError] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [title, setTitle] = useState("");
  const [zone, setZone] = useState("Visitor Wing A");
  const [manualTranscript, setManualTranscript] = useState("");
  const [runAsr, setRunAsr] = useState(true);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Detail actions
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);
  const [reprocessing, setReprocessing] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [asrLang, setAsrLang] = useState("auto");
  const [showAddSeg, setShowAddSeg] = useState(false);
  const [segText, setSegText] = useState("");
  const [segStart, setSegStart] = useState("0");
  const [segEnd, setSegEnd] = useState("6");

  // Audio playback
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
    setTranscriptFlaggedOnly(false);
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
      if (d.segment_id && d.category_code !== "ROUTINE") {
        map.set(d.segment_id, d);
      }
    }
    return map;
  }, [selected]);

  const visibleSegments = useMemo(() => {
    const segs = selected?.segments || [];
    if (!transcriptFlaggedOnly) return segs;
    return segs.filter((s) => s.is_flagged || detectionsBySegment.has(s.id));
  }, [selected, transcriptFlaggedOnly, detectionsBySegment]);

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
      {/* Executive Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="flex items-center gap-2.5">
            <h1 className="text-[26px] font-bold tracking-tight text-slate-950">Recordings</h1>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-white border border-slate-200 text-[11.5px] font-medium text-slate-600 shadow-sm tabular-nums">
              <FileAudio className="w-3 h-3 text-slate-400" />
              {recordings.length} total
              {flaggedRecordingsCount > 0 && (
                <>
                  <span className="text-slate-300">·</span>
                  <span className="text-rose-600 font-semibold">{flaggedRecordingsCount} flagged</span>
                </>
              )}
            </span>
          </div>
          <p className="text-[13.5px] text-slate-500 mt-1">
            Review encrypted audio evidence, scan native-script transcripts, and jump straight to flagged moments.
          </p>
        </div>

        <button
          onClick={() => {
            setUploadError("");
            setUploadOpen(true);
          }}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 p360-btn-primary text-white text-[13px] font-semibold rounded-lg shadow-sm hover:shadow transition-all shrink-0 cursor-pointer"
        >
          <Upload className="w-4 h-4 text-[#E5B84B]" /> Upload Audio
        </button>
      </div>

      {/* Upload Modal */}
      {uploadOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-[2px] p-4">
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
              isDragging ? "border-amber-400 ring-2 ring-amber-200" : "border-slate-200"
            } rounded-xl shadow-2xl overflow-hidden animate-p360-enter`}
          >
            <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/70">
              <div>
                <h2 className="text-[15px] font-semibold text-slate-950">Upload Audio Recording</h2>
                <p className="text-[12px] text-slate-500 mt-0.5">
                  Validated on server &amp; stored with AES-256-GCM encryption.
                </p>
              </div>
              <button
                onClick={() => setUploadOpen(false)}
                className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 transition"
                aria-label="Close modal"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 space-y-4">
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11.5px] font-medium text-slate-600 mb-1">Title (optional)</label>
                  <input
                    type="text"
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g. Booth Call – Bay A"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-[13px] focus:bg-white focus:outline-none focus:border-slate-900"
                  />
                </div>
                <div>
                  <label className="block text-[11.5px] font-medium text-slate-600 mb-1">Facility Zone</label>
                  <input
                    type="text"
                    value={zone}
                    onChange={(e) => setZone(e.target.value)}
                    placeholder="Visitor Wing A"
                    className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-[13px] focus:bg-white focus:outline-none focus:border-slate-900"
                  />
                </div>
              </div>

              <div>
                <label className="block text-[11.5px] font-medium text-slate-600 mb-1">
                  Manual transcript override (optional)
                </label>
                <textarea
                  value={manualTranscript}
                  onChange={(e) => setManualTranscript(e.target.value)}
                  rows={3}
                  placeholder="Optional transcript lines (one per segment) for instant screening."
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-200 rounded-lg text-[13px] focus:bg-white focus:outline-none focus:border-slate-900"
                />
              </div>

              <label className="flex items-center gap-2.5 text-[12.5px] text-slate-600 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={runAsr}
                  onChange={(e) => setRunAsr(e.target.checked)}
                  className="rounded border-slate-300"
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
                <div className="space-y-1.5 bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <div className="flex items-center justify-between text-[12px]">
                    <span className="font-medium text-slate-700 flex items-center gap-2">
                      <RefreshCw className="w-3.5 h-3.5 animate-spin text-amber-500" />
                      Uploading, encrypting &amp; transcribing…
                    </span>
                    <span className="font-mono font-semibold text-slate-900 tabular-nums">{uploadProgress}%</span>
                  </div>
                  <div className="h-1.5 bg-slate-200 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-gradient-to-r from-slate-900 via-amber-500 to-amber-400 transition-all duration-200 rounded-full"
                      style={{ width: `${uploadProgress}%` }}
                    />
                  </div>
                </div>
              )}

              {uploadError && (
                <div className="p-3 bg-rose-50 border border-rose-200 text-[12.5px] text-rose-800 rounded-lg flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" /> {uploadError}
                </div>
              )}

              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                className="w-full py-5 border-2 border-dashed border-slate-300 hover:border-slate-900 hover:bg-slate-50 bg-slate-50/50 rounded-xl text-[13px] font-medium text-slate-700 transition-all disabled:opacity-50 flex flex-col items-center gap-1.5 cursor-pointer"
              >
                <Upload className="w-5 h-5 text-slate-500" />
                <span>{uploading ? "Processing audio…" : "Choose or drop an audio file"}</span>
                <span className="text-[11px] font-normal text-slate-400">
                  WAV · MP3 · M4A · FLAC · OGG · WebM (max 100 MB)
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Main 2-column workspace */}
      <div className="grid lg:grid-cols-12 gap-5 items-start">
        {/* Left column: Search + Quick filter + Recordings Queue */}
        <div className="lg:col-span-4 space-y-3 lg:sticky lg:top-4">
          <div className="p360-card p-3 space-y-2.5">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Search title, ID or spoken words…"
                  className="w-full pl-8 pr-7 py-2 bg-slate-50 border border-slate-200 rounded-lg text-[13px] placeholder:text-slate-400 focus:bg-white focus:outline-none focus:border-slate-900 transition"
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
                    aria-label="Clear search"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setShowFilters((v) => !v)}
                className={`p-2 border rounded-lg transition-colors cursor-pointer ${
                  showFilters || statusFilter
                    ? "bg-slate-900 text-white border-slate-900"
                    : "bg-slate-50 text-slate-600 border-slate-200 hover:bg-white hover:text-slate-900"
                }`}
                title="Status filter"
              >
                <SlidersHorizontal className="w-4 h-4" />
              </button>
            </div>

            {/* Quick All / Flagged segment pills */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setFlaggedOnly(false)}
                className={`flex-1 py-1.5 text-[12px] font-medium rounded-md transition cursor-pointer ${
                  !flaggedOnly
                    ? "bg-slate-900 text-white shadow-sm"
                    : "bg-slate-100/80 text-slate-600 hover:bg-slate-200/70"
                }`}
              >
                All recordings
              </button>
              <button
                type="button"
                onClick={() => setFlaggedOnly(true)}
                className={`flex-1 py-1.5 text-[12px] font-medium rounded-md transition inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                  flaggedOnly
                    ? "bg-rose-600 text-white shadow-sm"
                    : "bg-slate-100/80 text-slate-600 hover:bg-rose-50 hover:text-rose-700"
                }`}
              >
                <ShieldAlert className="w-3 h-3" />
                Flagged only
              </button>
            </div>

            {showFilters && (
              <div className="pt-2 border-t border-slate-100">
                <label className="block text-[11px] font-medium text-slate-500 mb-1">Processing status</label>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-[12.5px] focus:bg-white focus:outline-none focus:border-slate-900"
                >
                  <option value="">All Statuses</option>
                  <option value="COMPLETED">Completed</option>
                  <option value="TRANSCRIPTION_PENDING">Pending Transcription</option>
                </select>
              </div>
            )}
          </div>

          {/* Scrollable Recordings List */}
          <div className="p360-card overflow-hidden">
            <div className="divide-y divide-slate-100 max-h-[calc(100vh-290px)] min-h-[320px] overflow-y-auto">
              {recordings.length === 0 ? (
                <div className="p-10 text-center space-y-2">
                  <FileAudio className="w-7 h-7 text-slate-300 mx-auto" />
                  <p className="text-[13px] font-medium text-slate-600">No recordings match</p>
                  <p className="text-[12px] text-slate-400">Try clearing search or switching to All recordings.</p>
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
                      className={`relative w-full text-left px-4 py-3.5 transition-all cursor-pointer ${
                        active
                          ? "bg-gradient-to-r from-slate-900/[0.06] via-slate-50 to-white"
                          : "hover:bg-slate-50/90"
                      }`}
                    >
                      {active && (
                        <span
                          aria-hidden="true"
                          className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r-full bg-gradient-to-b from-slate-900 to-[#D4A843]"
                        />
                      )}

                      <div className="flex items-start justify-between gap-2.5">
                        <span
                          className={`text-[13px] leading-snug line-clamp-1 ${
                            active ? "font-semibold text-slate-950" : "font-medium text-slate-800"
                          }`}
                        >
                          {rec.title}
                        </span>
                        {hasFlags ? (
                          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-rose-50 border border-rose-200/80 text-[10.5px] font-semibold text-rose-700 shrink-0 tabular-nums">
                            <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
                            {rec.detection_count}
                          </span>
                        ) : (
                          <span className="text-[10.5px] font-medium text-slate-400 shrink-0">Clean</span>
                        )}
                      </div>

                      <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-slate-500">
                        <div className="flex items-center gap-1.5 min-w-0">
                          <span className="font-mono text-slate-400 truncate">{rec.reference_code}</span>
                          {primaryLang && (
                            <span className="px-1.5 py-[1px] rounded bg-slate-100 text-slate-600 font-semibold uppercase text-[10px] shrink-0">
                              {primaryLang}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 shrink-0 tabular-nums">
                          {rec.created_at && (
                            <span className="text-slate-400">{formatShortDate(rec.created_at)}</span>
                          )}
                          <span className="font-mono font-medium text-slate-600 bg-slate-100/90 px-1.5 py-[1px] rounded">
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

        {/* Right column: Studio Inspector + Clean Transcript */}
        <div className="lg:col-span-8 space-y-5">
          {!selected ? (
            <div className="p360-card p-16 text-center space-y-3">
              <div className="w-12 h-12 rounded-xl bg-slate-100 flex items-center justify-center mx-auto">
                <Volume2 className="w-6 h-6 text-slate-400" />
              </div>
              <p className="text-[14px] font-medium text-slate-700">Select a recording to inspect</p>
              <p className="text-[12.5px] text-slate-400">
                Choose an item from the queue to play audio, verify integrity, and review flagged moments.
              </p>
            </div>
          ) : (
            <>
              {/* Inspector Header + Studio Waveform Card */}
              <div className="p360-card p-5 sm:p-6 space-y-5">
                <div className="flex flex-col md:flex-row md:items-start justify-between gap-4">
                  <div className="min-w-0 space-y-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-[11px] font-medium text-slate-500 bg-slate-100 px-2 py-0.5 rounded">
                        {selected.reference_code}
                      </span>
                      <StatusBadge status={selected.processing_status} />
                      <span
                        title="Stored encrypted at rest using AES-256-GCM envelope encryption."
                        className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-emerald-50 text-emerald-700 border border-emerald-200/70"
                      >
                        <Lock className="w-2.5 h-2.5" /> Vault Encrypted
                      </span>
                      {selected.asr_engine_used && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium bg-slate-100 text-slate-600">
                          <Sparkles className="w-2.5 h-2.5 text-amber-500" />
                          {selected.asr_engine_used}
                        </span>
                      )}
                    </div>

                    <h2 className="text-[20px] font-bold tracking-tight text-slate-950 truncate">
                      {selected.title}
                    </h2>

                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[12px] text-slate-500">
                      <span className="inline-flex items-center gap-1.5">
                        <MapPin className="w-3.5 h-3.5 text-slate-400" />
                        {selected.facility_zone}
                      </span>
                      <span className="inline-flex items-center gap-1.5 tabular-nums">
                        <Clock className="w-3.5 h-3.5 text-slate-400" />
                        {formatDuration(selected.duration_seconds > 0 ? selected.duration_seconds : mediaDuration)}
                      </span>
                      {selected.file_size_bytes > 0 && (
                        <span className="inline-flex items-center gap-1.5 tabular-nums">
                          <HardDrive className="w-3.5 h-3.5 text-slate-400" />
                          {formatBytes(selected.file_size_bytes)}
                        </span>
                      )}
                      <span
                        className={`inline-flex items-center gap-1.5 font-medium ${
                          flaggedDetections.length > 0 ? "text-rose-600" : "text-emerald-700"
                        }`}
                      >
                        {flaggedDetections.length > 0 ? (
                          <>
                            <ShieldAlert className="w-3.5 h-3.5" />
                            {flaggedDetections.length} flag{flaggedDetections.length !== 1 ? "s" : ""}
                          </>
                        ) : (
                          <>
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            No flags
                          </>
                        )}
                      </span>
                    </div>
                  </div>

                  {/* Clean grouped action toolbar */}
                  <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                    {selected.has_audio_file && (
                      <div className="inline-flex items-center bg-slate-50 border border-slate-200 rounded-lg p-0.5">
                        <select
                          value={asrLang}
                          onChange={(e) => setAsrLang(e.target.value)}
                          className="pl-2 pr-1 py-1 text-[12px] font-medium bg-transparent text-slate-700 focus:outline-none cursor-pointer"
                          title="Language hint for re-running Speech-to-Text"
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
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[12px] font-medium text-slate-700 hover:text-slate-950 hover:bg-white rounded-md transition disabled:opacity-40 cursor-pointer"
                        >
                          <RefreshCw className={`w-3.5 h-3.5 ${reprocessing ? "animate-spin text-amber-500" : ""}`} />
                          <span className="hidden xl:inline">{reprocessing ? "Running…" : "Re-transcribe"}</span>
                        </button>
                      </div>
                    )}

                    <button
                      onClick={handleVerify}
                      disabled={verifying}
                      title="Verify SHA-256 Evidence Integrity"
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-emerald-50 border border-emerald-200/80 hover:bg-emerald-100 rounded-lg text-[12px] font-medium text-emerald-800 transition disabled:opacity-50 cursor-pointer"
                    >
                      <ShieldCheck className={`w-3.5 h-3.5 ${verifying ? "animate-pulse" : ""}`} />
                      <span className="hidden xl:inline">Verify</span>
                    </button>

                    <button
                      onClick={handleDelete}
                      title="Delete recording"
                      className="p-2 bg-white border border-slate-200 hover:bg-rose-50 hover:border-rose-300 rounded-lg text-slate-500 hover:text-rose-700 transition cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {notice && (
                  <div
                    className={`px-3.5 py-2.5 rounded-lg border text-[12.5px] flex items-center justify-between gap-2 animate-p360-enter ${
                      notice.kind === "ok"
                        ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                        : "bg-rose-50 border-rose-200 text-rose-800"
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {notice.kind === "ok" ? (
                        <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
                      ) : (
                        <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
                      )}
                      <span className="truncate">{notice.text}</span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setNotice(null)}
                      className="opacity-60 hover:opacity-100 shrink-0"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}

                {/* Dark Studio Waveform Player */}
                <div className="p360-hero-gradient rounded-xl p-4 sm:p-5 text-white shadow-md">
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
                    {/* Play/Pause Button (clean circular brass gradient, no clashing blue box) */}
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
                      className="w-11 h-11 rounded-full bg-gradient-to-br from-[#F3CF7A] to-[#C8942E] text-slate-950 hover:brightness-110 active:scale-95 flex items-center justify-center shrink-0 disabled:opacity-35 shadow-lg shadow-black/30 transition-all cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/80 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-900"
                    >
                      {playing ? <Pause className="w-4 h-4 fill-slate-950" /> : <Play className="w-4 h-4 fill-slate-950 ml-0.5" />}
                    </button>

                    {/* Interactive Waveform with playhead & hover timestamp */}
                    <div
                      className="relative flex-1 h-12 flex items-center gap-[3px] select-none"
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
                                    ? "bg-rose-400"
                                    : "bg-rose-500/75 hover:bg-rose-400"
                                  : played
                                  ? "bg-[#E5B84B]"
                                  : "bg-white/25 hover:bg-white/45"
                              }`}
                              aria-label={`Seek to ${formatDuration(barTime)}`}
                            />
                          );
                        }
                      )}

                      {/* Crisp playhead cursor */}
                      <span
                        aria-hidden="true"
                        style={{ left: `${progressPct}%` }}
                        className="pointer-events-none absolute top-0 bottom-0 w-[2px] -translate-x-1/2 bg-white shadow-[0_0_8px_rgba(255,255,255,0.85)] rounded-full transition-[left] duration-75"
                      />

                      {/* Hover timestamp tooltip */}
                      {hoverSec !== null && (
                        <div
                          style={{ left: `${Math.max(4, Math.min(96, (hoverSec / effectiveDuration) * 100))}%` }}
                          className="pointer-events-none absolute -top-7 -translate-x-1/2 px-1.5 py-0.5 rounded bg-slate-950/95 border border-white/15 text-[10px] font-mono text-amber-200 shadow"
                        >
                          {formatDuration(hoverSec)}
                        </div>
                      )}
                    </div>

                    {/* Timecode + Speed toggle */}
                    <div className="flex flex-col items-end gap-1 shrink-0">
                      <span className="font-mono text-[12px] text-white/90 tabular-nums">
                        {formatDuration(currentTime)}
                        <span className="text-white/40"> / {formatDuration(effectiveDuration)}</span>
                      </span>
                      <div className="flex items-center gap-1">
                        {SPEED_OPTIONS.map((sp) => (
                          <button
                            key={sp}
                            type="button"
                            onClick={() => setPlaybackRate(sp)}
                            className={`px-1.5 py-[1px] rounded text-[10px] font-mono transition cursor-pointer ${
                              playbackRate === sp
                                ? "bg-white/20 text-[#F3CF7A] font-semibold"
                                : "text-white/45 hover:text-white/80"
                            }`}
                          >
                            {sp}×
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  {/* Flagged Moments Jump Strip */}
                  {flaggedDetections.length > 0 && (
                    <div className="mt-4 pt-3.5 border-t border-white/10 flex items-center justify-between gap-3 flex-wrap">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[10.5px] uppercase tracking-wider font-semibold text-white/50 mr-1">
                          Jump to flag
                        </span>
                        {flaggedDetections.map((d) => {
                          const isActive =
                            currentTime >= d.start_time_sec && currentTime <= Math.max(d.end_time_sec, d.start_time_sec + 0.5);
                          return (
                            <button
                              key={d.id}
                              type="button"
                              onClick={() => seekTo(d.start_time_sec, d.end_time_sec)}
                              className={`inline-flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-1 rounded-full border transition cursor-pointer ${
                                isActive
                                  ? "bg-rose-500 border-rose-400 text-white shadow-sm"
                                  : "bg-rose-500/15 border-rose-400/35 text-rose-100 hover:bg-rose-500/30"
                              }`}
                            >
                              <Play className="w-2.5 h-2.5 fill-current" />
                              <span className="font-mono">{formatDuration(d.start_time_sec)}</span>
                              <span className="opacity-60">·</span>
                              <span>{formatCategoryLabel(d.category_code)}</span>
                            </button>
                          );
                        })}
                      </div>
                      <div className="hidden sm:flex items-center gap-3 text-[10.5px] text-white/45">
                        <span className="inline-flex items-center gap-1">
                          <span className="w-2 h-2 rounded-full bg-rose-500/85" /> Flagged
                        </span>
                        <span className="inline-flex items-center gap-1">
                          <span className="w-2 h-2 rounded-full bg-[#E5B84B]" /> Played
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              {/* Clean, Scannable Transcript Card */}
              <div className="p360-card overflow-hidden">
                <div className="px-5 sm:px-6 py-4 border-b border-slate-100 flex items-center justify-between gap-3 flex-wrap">
                  <div className="flex items-center gap-2.5">
                    <h3 className="text-[14.5px] font-semibold text-slate-950">Transcript</h3>
                    <span className="px-2 py-0.5 rounded-full bg-slate-100 text-[11px] font-medium text-slate-600 tabular-nums">
                      {visibleSegments.length} line{visibleSegments.length !== 1 ? "s" : ""}
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    {flaggedDetections.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setTranscriptFlaggedOnly((v) => !v)}
                        className={`px-2.5 py-1 rounded-md text-[12px] font-medium border transition cursor-pointer ${
                          transcriptFlaggedOnly
                            ? "bg-rose-50 border-rose-200 text-rose-700"
                            : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"
                        }`}
                      >
                        {transcriptFlaggedOnly ? "Showing flagged only" : "Flagged only"}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowAddSeg((v) => !v)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-slate-200 bg-white hover:bg-slate-50 text-[12px] font-medium text-slate-700 transition cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" /> Add line
                    </button>
                  </div>
                </div>

                {/* Single calm AI guardrail strip (replaces repetitive 3-line boilerplate on every card!) */}
                {flaggedDetections.length > 0 && (
                  <div className="px-5 sm:px-6 py-2 bg-amber-50/70 border-b border-amber-100 flex items-center gap-2 text-[11.5px] text-amber-900">
                    <Info className="w-3.5 h-3.5 shrink-0 text-amber-600" />
                    <span>
                      Flags are preliminary rule-based indicators (not calibrated probabilities). Human officer verification is required. Click <strong>Details</strong> on any flagged line for full context.
                    </span>
                  </div>
                )}

                {showAddSeg && (
                  <form
                    onSubmit={handleAddSegment}
                    className="p-5 bg-slate-50 border-b border-slate-200 space-y-3"
                  >
                    <textarea
                      required
                      rows={2}
                      value={segText}
                      onChange={(e) => setSegText(e.target.value)}
                      placeholder="Paste or type spoken line (English, ಕನ್ನಡ, हिन्दी, or code-mixed)…"
                      className="w-full px-3 py-2 bg-white border border-slate-200 rounded-lg text-[13px] focus:outline-none focus:border-slate-900"
                    />
                    <div className="flex items-center gap-2 flex-wrap">
                      <label className="text-[11.5px] text-slate-500">Start (s)</label>
                      <input
                        type="number"
                        step="0.5"
                        min="0"
                        value={segStart}
                        onChange={(e) => setSegStart(e.target.value)}
                        className="w-20 px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-[12px] tabular-nums"
                      />
                      <label className="text-[11.5px] text-slate-500 ml-1">End (s)</label>
                      <input
                        type="number"
                        step="0.5"
                        min="0"
                        value={segEnd}
                        onChange={(e) => setSegEnd(e.target.value)}
                        className="w-20 px-2.5 py-1.5 bg-white border border-slate-200 rounded-lg text-[12px] tabular-nums"
                      />
                      <button
                        type="submit"
                        className="ml-auto px-4 py-1.5 p360-btn-primary text-white text-[12px] font-semibold rounded-lg cursor-pointer"
                      >
                        Analyse Line
                      </button>
                    </div>
                  </form>
                )}

                <div className="divide-y divide-slate-100">
                  {visibleSegments.length === 0 ? (
                    <div className="p-10 text-sm text-slate-400 text-center">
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
                      const isFlagged = Boolean(det);
                      const isPlayingNow =
                        selected.has_audio_file &&
                        playing &&
                        currentTime >= seg.start_time_sec &&
                        currentTime <= Math.max(seg.end_time_sec, seg.start_time_sec + 0.5);
                      const isExpanded = Boolean(expandedSegIds[seg.id]);

                      return (
                        <div
                          key={seg.id}
                          className={`group relative px-5 sm:px-6 py-4 transition-colors ${
                            isPlayingNow
                              ? "bg-amber-50/80"
                              : isFlagged
                              ? "bg-rose-50/35 hover:bg-rose-50/60"
                              : "hover:bg-slate-50/70"
                          }`}
                        >
                          {/* Subtle left status rail */}
                          {(isPlayingNow || isFlagged) && (
                            <span
                              aria-hidden="true"
                              className={`absolute left-0 top-0 bottom-0 w-[3px] ${
                                isPlayingNow ? "bg-amber-500" : "bg-rose-500"
                              }`}
                            />
                          )}

                          <div className="flex items-start gap-3.5">
                            {/* Timestamp Play Gutter */}
                            <button
                              type="button"
                              onClick={() => seekTo(seg.start_time_sec, seg.end_time_sec)}
                              title={`Play from ${formatDuration(seg.start_time_sec)}`}
                              className={`mt-0.5 inline-flex items-center gap-1 px-2 py-1 rounded-md font-mono text-[11.5px] font-medium shrink-0 tabular-nums transition cursor-pointer ${
                                isPlayingNow
                                  ? "bg-slate-900 text-[#F3CF7A]"
                                  : isFlagged
                                  ? "bg-rose-100/90 text-rose-800 hover:bg-rose-600 hover:text-white"
                                  : "bg-slate-100 text-slate-600 hover:bg-slate-900 hover:text-white"
                              }`}
                            >
                              <Play className="w-2.5 h-2.5 fill-current" />
                              {formatDuration(seg.start_time_sec)}
                            </button>

                            {/* Main Content */}
                            <div className="flex-1 min-w-0">
                              {/* Meta row */}
                              <div className="flex items-center justify-between gap-2 flex-wrap">
                                <div className="flex items-center gap-2 text-[12px]">
                                  <span
                                    className={`inline-flex items-center justify-center w-5 h-5 rounded-full text-[9.5px] font-bold border ${speakerStyle(
                                      seg.speaker_label
                                    )}`}
                                  >
                                    {speakerInitials(seg.speaker_label)}
                                  </span>
                                  <span
                                    className="font-semibold text-slate-800"
                                    title={
                                      seg.speaker_uncertainty
                                        ? "Anonymous acoustic heuristic label — unverified, not proof of identity."
                                        : undefined
                                    }
                                  >
                                    {seg.speaker_label}
                                  </span>
                                  {seg.speaker_uncertainty && (
                                    <span className="text-[10.5px] text-slate-400">unverified</span>
                                  )}
                                  <span className="px-1.5 py-0.5 rounded bg-slate-100 text-[10.5px] font-medium text-slate-500">
                                    {seg.language_label}
                                  </span>
                                  {seg.text_mode === "ENGLISH_TRANSLATION" && (
                                    <span className="text-[10px] font-semibold px-1.5 py-0.5 bg-amber-100 border border-amber-200 rounded text-amber-900">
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

                              {/* Spoken Transcript — Front & Center */}
                              <p className="mt-2 text-[15px] leading-relaxed font-medium text-slate-900 break-words">
                                {det
                                  ? renderHighlightedText(seg.text, det.matched_signals || [])
                                  : seg.text}
                              </p>

                              {/* Compact Flag Summary + Expandable Audit Details */}
                              {det && (
                                <div className="mt-2.5">
                                  <div className="flex items-center justify-between gap-2 flex-wrap">
                                    <div className="flex items-center gap-1.5 flex-wrap text-[11.5px]">
                                      <span className="font-medium text-rose-800">
                                        {det.category_name}
                                      </span>
                                      {det.matched_signals?.length > 0 && (
                                        <>
                                          <span className="text-slate-300">·</span>
                                          <span className="text-slate-500">Signals:</span>
                                          {det.matched_signals.map((sig, i) => (
                                            <span
                                              key={i}
                                              className="px-1.5 py-0.5 rounded bg-white border border-rose-200 text-rose-700 font-mono text-[10.5px] font-medium"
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
                                      className="inline-flex items-center gap-1 text-[11.5px] font-medium text-slate-500 hover:text-slate-900 transition cursor-pointer"
                                    >
                                      {isExpanded ? (
                                        <>
                                          Hide details <ChevronUp className="w-3.5 h-3.5" />
                                        </>
                                      ) : (
                                        <>
                                          Details <ChevronDown className="w-3.5 h-3.5" />
                                        </>
                                      )}
                                    </button>
                                  </div>

                                  {isExpanded && (
                                    <div className="mt-2.5 p-3 rounded-lg bg-white border border-slate-200/90 space-y-1.5 text-[12px] text-slate-600 animate-p360-enter">
                                      <p className="leading-relaxed">{det.explanation}</p>
                                      {det.surrounding_context && (
                                        <p className="text-[11.5px] text-slate-500 border-t border-slate-100 pt-1.5 italic">
                                          Context window: “{det.surrounding_context.slice(0, 220)}”
                                        </p>
                                      )}
                                      <div className="flex items-center gap-3 pt-1 text-[10.5px] font-mono text-slate-400">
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
