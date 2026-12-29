"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  CheckCircle2,
  FileAudio,
  FileText,
  History,
  Loader2,
  Pause,
  Play,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
} from "lucide-react";
import { API_BASE, apiFetch, getStoredToken, protectedAudioUrl } from "@/lib/api";
import { formatDateTime, formatDuration } from "@/lib/format";
import { ContextBadge, PriorityBadge, StatusBadge } from "@/components/Badges";
import type { Recording, RecordingDetail } from "@/types";

const ALLOWED_EXTS = [".mp3", ".wav", ".m4a", ".ogg", ".webm", ".flac"];

interface RecordingStatusRes {
  id: string;
  reference_code: string;
  processing_status: string;
  processing_progress: number;
  processing_stage: string;
  processing_note: string;
  review_status: string;
  asr_engine_used?: string | null;
  detected_languages: string[];
  segment_count: number;
  detection_count: number;
}

function reviewBadge(status?: string, processingStatus?: string) {
  const ps = (processingStatus || "").toUpperCase();
  if (ps === "FAILED") {
    return <span className="px-2 py-0.5 text-[11px] font-semibold rounded-sm bg-[#FCECEC] text-[#8A2424]">Analysis Failed</span>;
  }
  if (ps === "TRANSCRIPTION_PENDING") {
    return <span className="px-2 py-0.5 text-[11px] font-semibold rounded-sm bg-[#FEF2DA] text-[#8A4D09]">Pending Analysis</span>;
  }
  const s = (status || "NONE").toUpperCase();
  if (s === "PENDING_REVIEW") return <span className="px-2 py-0.5 text-[11px] font-semibold rounded-sm bg-[#FCECEC] text-[#8A2424]">Pending Review</span>;
  if (s === "IN_REVIEW") return <span className="px-2 py-0.5 text-[11px] font-semibold rounded-sm bg-[#FEF2DA] text-[#8A4D09]">In Review</span>;
  if (s === "REVIEWED") return <span className="px-2 py-0.5 text-[11px] font-semibold rounded-sm bg-[#EAF3ED] text-[#254C33]">Reviewed</span>;
  return <span className="px-2 py-0.5 text-[11px] font-medium rounded-sm bg-[#F3F2EC] text-[#66766B]">No Flags</span>;
}

export default function RecordingsPage() {
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [selected, setSelected] = useState<RecordingDetail | null>(null);

  // Search & filters
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [langFilter, setLangFilter] = useState("all");
  const [reviewFilter, setReviewFilter] = useState("");
  const [flaggedOnly, setFlaggedOnly] = useState(false);

  // Inline Upload Audio Section
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadError, setUploadError] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [title, setTitle] = useState("");
  const [zone, setZone] = useState("Visitor Wing A");
  const [uploadLang, setUploadLang] = useState("auto");
  const [manualTranscript, setManualTranscript] = useState("");
  const [runAsr, setRunAsr] = useState(true);
  const [showManualBox, setShowManualBox] = useState(false);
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

  // Detail actions
  const [notice, setNotice] = useState("");
  const [reprocessing, setReprocessing] = useState(false);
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
  const stopAtRef = useRef<number | null>(null);

  const loadList = useCallback(async () => {
    const p = new URLSearchParams();
    if (search.trim()) p.set("search", search.trim());
    if (statusFilter) p.set("status", statusFilter);
    if (langFilter && langFilter !== "all") p.set("language", langFilter);
    if (reviewFilter) p.set("review_status", reviewFilter);
    if (flaggedOnly) p.set("flagged_only", "true");
    const list = await apiFetch<Recording[]>(`/recordings?${p.toString()}`);
    setRecordings(list);
    return list;
  }, [search, statusFilter, langFilter, reviewFilter, flaggedOnly]);

  const loadDetail = useCallback(async (id: string) => {
    setNotice("");
    stopAtRef.current = null;
    const detail = await apiFetch<RecordingDetail>(`/recordings/${id}`);
    setSelected(detail);
    setPlaying(false);
    setCurrentTime(0);
    setShowAddSeg(false);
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

  // Real-time polling while any recording is QUEUED or PROCESSING
  useEffect(() => {
    const activeIds = recordings
      .filter((r) => r.processing_status === "QUEUED" || r.processing_status === "PROCESSING")
      .map((r) => r.id);
    if (
      selected &&
      (selected.processing_status === "QUEUED" || selected.processing_status === "PROCESSING") &&
      !activeIds.includes(selected.id)
    ) {
      activeIds.push(selected.id);
    }
    if (activeIds.length === 0) return;

    const timer = setInterval(async () => {
      let anyFinished = false;
      for (const id of activeIds) {
        try {
          const st = await apiFetch<RecordingStatusRes>(`/recordings/${id}/status`);
          setRecordings((prev) =>
            prev.map((r) =>
              r.id === id
                ? {
                    ...r,
                    processing_status: st.processing_status,
                    processing_progress: st.processing_progress,
                    processing_stage: st.processing_stage,
                    processing_note: st.processing_note,
                    review_status: st.review_status,
                    asr_engine_used: st.asr_engine_used,
                    detected_languages: st.detected_languages,
                    segment_count: st.segment_count,
                    detection_count: st.detection_count,
                  }
                : r
            )
          );
          if (selected?.id === id) {
            setSelected((prev) =>
              prev
                ? {
                    ...prev,
                    processing_status: st.processing_status,
                    processing_progress: st.processing_progress,
                    processing_stage: st.processing_stage,
                    processing_note: st.processing_note,
                    review_status: st.review_status,
                  }
                : prev
            );
          }
          if (st.processing_status !== "QUEUED" && st.processing_status !== "PROCESSING") {
            anyFinished = true;
            if (selected?.id === id) {
              await loadDetail(id);
              setNotice(st.processing_note || "Analysis complete.");
            }
          }
        } catch {
          // ignore transient poll error
        }
      }
      if (anyFinished) {
        await loadList();
      }
    }, 2000);

    return () => clearInterval(timer);
  }, [recordings, selected, loadDetail, loadList]);

  async function handleUpload(file: File) {
    setUploadError("");
    const lower = file.name.toLowerCase();
    if (!ALLOWED_EXTS.some((ext) => lower.endsWith(ext))) {
      setUploadError(`Unsupported format. Please upload MP3, WAV, M4A (also supports OGG, WebM, FLAC).`);
      return;
    }
    if (file.size === 0) {
      setUploadError("The selected audio file is empty.");
      return;
    }
    setUploading(true);
    setUploadProgress(0);
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("title", title);
      form.append("facility_zone", zone);
      form.append("language", uploadLang);
      if (selectedPrisonerId) form.append("prisoner_id", selectedPrisonerId);
      if (selectedVisitorId) form.append("visitor_id", selectedVisitorId);
      if (linkedAssignmentId) form.append("assignment_id", linkedAssignmentId);
      form.append("manual_transcript", manualTranscript);
      form.append("run_asr", String(runAsr));
      form.append("async_process", String(runAsr && !manualTranscript.trim()));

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
      if (fileInputRef.current) fileInputRef.current.value = "";
      await loadList();
      setSelected(created);
      setNotice(
        created.processing_status === "QUEUED"
          ? "Uploaded! Background transcription & AI analysis started."
          : created.processing_note || "Recording uploaded."
      );
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Upload failed.");
    } finally {
      setUploading(false);
    }
  }

  async function handleReprocess() {
    if (!selected?.has_audio_file) return;
    setReprocessing(true);
    setNotice("");
    try {
      const updated = await apiFetch<RecordingDetail>(
        `/recordings/${selected.id}/reprocess?language=${encodeURIComponent(asrLang)}&async_process=true`,
        { method: "POST" }
      );
      setSelected(updated);
      await loadList();
      setNotice("Re-analysis queued. Progress will update automatically.");
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not run transcription.");
    } finally {
      setReprocessing(false);
    }
  }

  async function handleVerify() {
    if (!selected) return;
    const res = await apiFetch<{ verified: boolean; reason?: string; checked_at?: string }>(
      `/recordings/${selected.id}/verify-integrity`,
      { method: "POST" }
    );
    setNotice(res.verified ? `SHA-256 verified (${formatDateTime(res.checked_at)})` : res.reason || "Verification failed.");
  }

  async function handleCourtBundle() {
    if (!selected) return;
    try {
      const token = getStoredToken() || "";
      const res = await fetch(`${API_BASE}/reports/court-bundle/${selected.id}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (!res.ok) throw new Error("Failed to generate court evidence bundle.");
      const htmlText = await res.text();
      const blob = new Blob([htmlText], { type: "text/html;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank", "noopener,noreferrer");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      setNotice(err instanceof Error ? err.message : "Could not open court bundle.");
    }
  }

  async function handleDelete(recId?: string, refCode?: string) {
    const targetId = recId || selected?.id;
    const code = refCode || selected?.reference_code;
    if (!targetId || !window.confirm(`Delete ${code}?`)) return;
    await apiFetch(`/recordings/${targetId}`, { method: "DELETE" });
    if (selected?.id === targetId) setSelected(null);
    const list = await loadList();
    if (selected?.id === targetId && list.length > 0) loadDetail(list[0].id);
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
      audioRef.current.play().catch(() => {});
      setPlaying(true);
    }
    setCurrentTime(sec);
  }

  const flaggedDetections = useMemo(
    () => (selected?.detections || []).filter((d) => d.category_code !== "ROUTINE"),
    [selected]
  );

  const isSelectedActiveJob =
    selected?.processing_status === "QUEUED" || selected?.processing_status === "PROCESSING";

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">Recorded Audio Analysis</h1>
          <p className="text-[13.5px] text-ink-secondary mt-0.5">
            Upload MP3, WAV, or M4A recordings for multilingual speech-to-text, contextual AI screening, and timestamped review.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <Link
            href="/recordings/visitor-history"
            className="inline-flex items-center gap-1.5 text-[12px] font-medium px-3 py-1.5 bg-white border border-[#DCD8C8] hover:border-[#4A5D3F] text-[#36462E] rounded-sm"
          >
            <History className="w-3.5 h-3.5" /> Visitor History
          </Link>
          <span className="text-[11.5px] font-medium px-2.5 py-1 bg-[#FAF6E6] border border-[#E2DCC5] text-[#36462E] rounded-sm">
            Human Verification Required
          </span>
        </div>
      </div>

      {/* 1. Upload Audio Section (Inline Drag & Drop) */}
      <section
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
        className={`bg-white border-2 border-dashed rounded-sm p-5 transition-colors ${
          isDragging ? "border-[#4A5D3F] bg-[#FAF6E6]/60" : "border-[#DCD8C8]"
        }`}
      >
        <div className="grid lg:grid-cols-12 gap-4 items-center">
          <div className="lg:col-span-5 flex items-center gap-3.5">
            <div className="w-11 h-11 rounded-sm bg-[#FAF6E6] border border-[#E2DCC5] flex items-center justify-center text-[#36462E] shrink-0">
              <Upload className="w-5 h-5" />
            </div>
            <div>
              <div className="text-[14px] font-semibold text-ink">Upload Audio Recording</div>
              <p className="text-[12px] text-ink-secondary">
                Drag &amp; drop <strong>MP3, WAV, or M4A</strong> here, or click Browse. Supports Kannada, English &amp; mixed speech.
                {linkedAssignmentId && (
                  <span className="ml-1.5 px-1.5 py-0.5 bg-[#EAF3ED] text-[#254C33] font-mono text-[10.5px] rounded-sm">
                    Linked to Visit
                  </span>
                )}
              </p>
            </div>
          </div>

          <div className="lg:col-span-5 grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Title (optional)"
              className="px-2.5 py-2 bg-canvas border border-canvas-border rounded-sm text-[12.5px]"
            />
            <input
              type="text"
              value={zone}
              onChange={(e) => setZone(e.target.value)}
              placeholder="Facility zone"
              className="px-2.5 py-2 bg-canvas border border-canvas-border rounded-sm text-[12.5px]"
            />
            <select
              value={uploadLang}
              onChange={(e) => setUploadLang(e.target.value)}
              className="px-2.5 py-2 bg-canvas border border-canvas-border rounded-sm text-[12.5px]"
              aria-label="Audio Language"
            >
              <option value="auto">Auto (KN / EN / HI)</option>
              <option value="kn">Kannada (ಕನ್ನಡ)</option>
              <option value="en">English</option>
              <option value="hi">Hindi (हिन्दी)</option>
            </select>
            <select
              value={selectedPrisonerId}
              onChange={(e) => setSelectedPrisonerId(e.target.value)}
              className="px-2.5 py-2 bg-canvas border border-canvas-border rounded-sm text-[12.5px]"
              aria-label="Prisoner ID / Name"
            >
              <option value="">-- Prisoner ID / Name (Optional) --</option>
              {prisonerOpts.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.prisoner_code} — {p.full_name}
                </option>
              ))}
            </select>
            {visitorOpts.length > 0 && (
              <select
                value={selectedVisitorId}
                onChange={(e) => setSelectedVisitorId(e.target.value)}
                className="px-2.5 py-2 bg-canvas border border-canvas-border rounded-sm text-[12.5px] sm:col-span-2"
                aria-label="Visitor ID / Name"
              >
                <option value="">-- Visitor ID / Name (Optional) --</option>
                {visitorOpts.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.visitor_code} — {v.full_name} ({v.relationship_type})
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="lg:col-span-2 flex justify-end">
            <input
              ref={fileInputRef}
              type="file"
              accept=".mp3,.wav,.m4a,.ogg,.webm,.flac,audio/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleUpload(f);
              }}
            />
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              className="w-full lg:w-auto px-4 py-2 bg-obsidian hover:bg-obsidian-soft text-white text-[13px] font-medium rounded-sm disabled:opacity-50 inline-flex items-center justify-center gap-2"
            >
              {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileAudio className="w-4 h-4" />}
              {uploading ? `${uploadProgress}%` : "Browse Audio"}
            </button>
          </div>
        </div>

        <div className="mt-3 pt-3 border-t border-[#ECE9DC] flex flex-wrap items-center justify-between gap-2 text-[12px]">
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-1.5 text-ink-secondary cursor-pointer">
              <input type="checkbox" checked={runAsr} onChange={(e) => setRunAsr(e.target.checked)} />
              Run automatic Speech-to-Text (background async with live progress)
            </label>
            <button
              type="button"
              onClick={() => setShowManualBox((v) => !v)}
              className="text-[#36462E] font-medium hover:underline"
            >
              {showManualBox ? "Hide optional transcript" : "+ Optional manual transcript"}
            </button>
          </div>
        </div>

        {showManualBox && (
          <textarea
            value={manualTranscript}
            onChange={(e) => setManualTranscript(e.target.value)}
            rows={2}
            placeholder="Optional transcript lines (one per segment) for immediate contextual screening…"
            className="mt-2 w-full px-3 py-2 bg-canvas border border-canvas-border rounded-sm text-[12.5px]"
          />
        )}

        {uploading && (
          <div className="mt-2 space-y-1">
            <div className="h-1.5 bg-canvas-subtle rounded-sm overflow-hidden">
              <div className="h-full bg-[#4A5D3F] transition-all" style={{ width: `${uploadProgress}%` }} />
            </div>
            <div className="text-[11px] text-ink-secondary text-right font-mono">Uploading: {uploadProgress}%</div>
          </div>
        )}

        {uploadError && (
          <div className="mt-2 p-2.5 bg-critical-soft border border-critical/30 text-[12px] text-critical-dark rounded-sm flex items-center gap-2">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" /> {uploadError}
          </div>
        )}
      </section>

      {/* 2. Search & Filter Bar + Recording History Table */}
      <section className="bg-white border border-canvas-border rounded-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-canvas-border flex flex-wrap items-center gap-2.5">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-ink-tertiary" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search title, reference code, filename, zone, or transcript text…"
              className="w-full pl-8 pr-3 py-1.5 bg-canvas border border-canvas-border rounded-sm text-[12.5px]"
            />
          </div>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="px-2.5 py-1.5 bg-canvas border border-canvas-border rounded-sm text-[12.5px]"
          >
            <option value="">All Analysis Status</option>
            <option value="QUEUED">Queued</option>
            <option value="PROCESSING">Processing</option>
            <option value="COMPLETED">Completed</option>
            <option value="TRANSCRIPTION_PENDING">Pending Transcription</option>
            <option value="FAILED">Failed</option>
          </select>
          <select
            value={langFilter}
            onChange={(e) => setLangFilter(e.target.value)}
            className="px-2.5 py-1.5 bg-canvas border border-canvas-border rounded-sm text-[12.5px]"
          >
            <option value="all">All Languages</option>
            <option value="kn">Kannada (KN)</option>
            <option value="en">English (EN)</option>
            <option value="hi">Hindi (HI)</option>
          </select>
          <select
            value={reviewFilter}
            onChange={(e) => setReviewFilter(e.target.value)}
            className="px-2.5 py-1.5 bg-canvas border border-canvas-border rounded-sm text-[12.5px]"
          >
            <option value="">All Review Status</option>
            <option value="PENDING_REVIEW">Pending Review</option>
            <option value="IN_REVIEW">In Review</option>
            <option value="REVIEWED">Reviewed</option>
            <option value="NONE">No Flags</option>
          </select>
          <label className="flex items-center gap-1.5 text-[12px] text-ink-secondary cursor-pointer px-1">
            <input type="checkbox" checked={flaggedOnly} onChange={(e) => setFlaggedOnly(e.target.checked)} />
            Flagged only
          </label>
        </div>

        <div className="overflow-x-auto max-h-[280px] overflow-y-auto">
          <table className="w-full text-left border-collapse text-[12.5px]">
            <thead className="bg-[#FAF6E6] border-b border-canvas-border sticky top-0">
              <tr>
                <th className="p-3">Recording</th>
                <th className="p-3">Prisoner / Visitor</th>
                <th className="p-3">Zone</th>
                <th className="p-3">Duration</th>
                <th className="p-3">Language</th>
                <th className="p-3">Analysis Status</th>
                <th className="p-3">Review Status</th>
                <th className="p-3">Flags</th>
                <th className="p-3 text-right">History / Uploaded</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-canvas-border">
              {recordings.length === 0 ? (
                <tr>
                  <td colSpan={9} className="p-8 text-center text-ink-tertiary">
                    No recordings found. Upload an MP3, WAV, or M4A file above to start analysis.
                  </td>
                </tr>
              ) : (
                recordings.map((rec) => {
                  const active = selected?.id === rec.id;
                  const running = rec.processing_status === "QUEUED" || rec.processing_status === "PROCESSING";
                  return (
                    <tr
                      key={rec.id}
                      onClick={() => loadDetail(rec.id)}
                      className={`cursor-pointer transition-colors ${
                        active ? "bg-[#FAF6E6] font-medium" : "hover:bg-[#FAF6E6]/40"
                      }`}
                    >
                      <td className="p-3">
                        <div className="text-ink font-medium">{rec.title}</div>
                        <div className="text-[11px] font-mono text-ink-tertiary">{rec.reference_code} · {rec.original_filename}</div>
                      </td>
                      <td className="p-3">
                        {rec.prisoner_name ? (
                          <div>
                            <div className="text-ink font-medium">{rec.prisoner_name}</div>
                            <div className="text-[11px] font-mono text-ink-secondary">
                              {rec.prisoner_code}
                              {rec.visitor_name ? ` ↔ ${rec.visitor_name} (${rec.visitor_code})` : ""}
                            </div>
                          </div>
                        ) : (
                          <span className="text-[11.5px] text-ink-tertiary">{rec.participant_label || "Unlinked"}</span>
                        )}
                      </td>
                      <td className="p-3 text-ink-secondary">{rec.facility_zone}</td>
                      <td className="p-3 font-mono tabular-nums">{formatDuration(rec.duration_seconds)}</td>
                      <td className="p-3 text-ink-secondary">
                        {rec.detected_languages?.length ? rec.detected_languages.join(", ") : "—"}
                      </td>
                      <td className="p-3">
                        <div className="space-y-1">
                          <StatusBadge status={rec.processing_status} />
                          {running && (
                            <div className="w-28 space-y-0.5">
                              <div className="h-1.5 bg-[#E6E3D5] rounded-full overflow-hidden">
                                <div
                                  className="h-full bg-[#4A5D3F] transition-all"
                                  style={{ width: `${rec.processing_progress || 5}%` }}
                                />
                              </div>
                              <div className="text-[10px] font-mono text-ink-tertiary">
                                {rec.processing_stage || "PROCESSING"} · {rec.processing_progress || 0}%
                              </div>
                            </div>
                          )}
                        </div>
                      </td>
                      <td className="p-3">{reviewBadge(rec.review_status, rec.processing_status)}</td>
                      <td className="p-3 font-mono tabular-nums">
                        {rec.detection_count > 0 ? (
                          <span className="text-critical-dark font-bold">{rec.detection_count}</span>
                        ) : (
                          <span className="text-ink-tertiary">0</span>
                        )}
                      </td>
                      <td className="p-3 text-right text-[11.5px] text-ink-tertiary tabular-nums space-y-1">
                        {rec.prisoner_id && (
                          <div>
                            <Link
                              href={`/recordings/visitor-history?prisoner_id=${rec.prisoner_id}${rec.visitor_id ? `&visitor_id=${rec.visitor_id}` : ""}`}
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-1 px-2 py-0.5 bg-[#FAF6E6] border border-[#D4A843] text-[#36462E] rounded-sm font-semibold hover:bg-[#F3EBD0]"
                            >
                              <History className="w-3 h-3" /> View History
                            </Link>
                          </div>
                        )}
                        <div>{formatDateTime(rec.created_at)}</div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* 3. Selected Recording: Audio Player + Highlighted Flagged Statements + Timestamped Transcript */}
      {!selected ? (
        <div className="bg-white border border-canvas-border rounded-sm p-12 text-center text-sm text-ink-secondary">
          Select a recording from the history table above to play audio and inspect its timestamped transcript.
        </div>
      ) : (
        <div className="space-y-5">
          <div className="bg-white border border-canvas-border rounded-sm p-6 space-y-5">
            <div className="flex items-start justify-between gap-4 flex-wrap">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono text-[11.5px] text-ink-secondary">{selected.reference_code}</span>
                  <StatusBadge status={selected.processing_status} />
                  {reviewBadge(selected.review_status, selected.processing_status)}
                </div>
                <h2 className="text-lg font-semibold text-ink mt-1.5">{selected.title}</h2>
                <div className="text-[12px] text-ink-secondary mt-1 flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span>
                    {selected.facility_zone} · {formatDuration(selected.duration_seconds)} · Engine: {selected.asr_engine_used || "pending"} · {flaggedDetections.length} flag{flaggedDetections.length !== 1 ? "s" : ""}
                  </span>
                  {selected.prisoner_name && (
                    <span className="font-medium text-ink">
                      · Prisoner: <strong>{selected.prisoner_name}</strong> ({selected.prisoner_code})
                      {selected.visitor_name ? ` · Visitor: ${selected.visitor_name} (${selected.visitor_code})` : ""}
                    </span>
                  )}
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {selected.prisoner_id && (
                  <Link
                    href={`/recordings/visitor-history?prisoner_id=${selected.prisoner_id}${selected.visitor_id ? `&visitor_id=${selected.visitor_id}` : ""}`}
                    className="px-2.5 py-1.5 bg-[#FAF6E6] border border-[#D4A843] hover:bg-[#F3EBD0] text-[#36462E] rounded-sm text-[11.5px] font-semibold inline-flex items-center gap-1"
                  >
                    <History className="w-3.5 h-3.5" /> View Visitor History
                  </Link>
                )}
                {selected.has_audio_file && (
                  <>
                    <select
                      value={asrLang}
                      onChange={(e) => setAsrLang(e.target.value)}
                      className="px-2 py-1.5 text-[12px] bg-canvas border border-canvas-border rounded-sm"
                      title="Language for Re-run Speech-to-Text"
                    >
                      <option value="auto">Auto</option>
                      <option value="kn">KN</option>
                      <option value="hi">HI</option>
                      <option value="en">EN</option>
                      <option value="ta">TA</option>
                    </select>
                    <button
                      onClick={handleReprocess}
                      disabled={reprocessing || isSelectedActiveJob}
                      title="Re-run Speech-to-Text (async)"
                      className="p-2 bg-canvas border border-canvas-border hover:border-obsidian rounded-sm text-ink disabled:opacity-40"
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${reprocessing || isSelectedActiveJob ? "animate-spin" : ""}`} />
                    </button>
                  </>
                )}
                <button
                  onClick={handleCourtBundle}
                  title="Court-Ready Evidence Bundle (Print / PDF)"
                  className="px-2.5 py-1.5 bg-[#153523] hover:bg-[#1E4A31] text-white rounded-sm text-[11.5px] font-medium inline-flex items-center gap-1"
                >
                  <FileText className="w-3.5 h-3.5 text-[#D4A843]" /> Court Bundle
                </button>
                <button
                  onClick={handleVerify}
                  title="Verify SHA-256 Integrity"
                  className="p-2 bg-canvas border border-canvas-border hover:border-obsidian rounded-sm text-success"
                >
                  <ShieldCheck className="w-3.5 h-3.5" />
                </button>
                <button
                  onClick={() => handleDelete()}
                  title="Delete recording"
                  className="p-2 bg-canvas border border-canvas-border hover:border-critical rounded-sm text-critical-dark"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {/* Live Async Processing Progress */}
            {isSelectedActiveJob && (
              <div className="p-3.5 bg-[#FAF6E6] border border-[#E2DCC5] rounded-sm space-y-1.5">
                <div className="flex items-center justify-between text-[12px] font-semibold text-[#36462E]">
                  <span className="inline-flex items-center gap-2">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Stage: {selected.processing_stage || selected.processing_status}
                  </span>
                  <span className="font-mono">{selected.processing_progress || 0}%</span>
                </div>
                <div className="h-2 bg-[#E6E3D5] rounded-full overflow-hidden">
                  <div
                    className="h-full bg-[#4A5D3F] transition-all duration-500"
                    style={{ width: `${selected.processing_progress || 5}%` }}
                  />
                </div>
                {selected.processing_note && (
                  <p className="text-[11.5px] text-[#525E49]">{selected.processing_note}</p>
                )}
              </div>
            )}

            {notice && !isSelectedActiveJob && (
              <div className="px-3 py-2 bg-success-soft border border-success/25 rounded-sm text-[12px] text-success-dark flex items-center gap-2">
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                {notice}
              </div>
            )}

            {/* Audio Player */}
            <div className="bg-[#FAF6E6] border border-[#E2DCC5] rounded-sm p-4 text-ink">
              {selected.has_audio_file && (
                <audio
                  ref={audioRef}
                  src={protectedAudioUrl(selected.id)}
                  onLoadedMetadata={(e) => {
                    const d = e.currentTarget.duration;
                    if (Number.isFinite(d) && d > 0) setMediaDuration(d);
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
              <div className="flex items-center gap-4">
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
                      audioRef.current.play().catch(() => {});
                      setPlaying(true);
                    }
                  }}
                  className="w-9 h-9 rounded-sm bg-obsidian text-white flex items-center justify-center shrink-0 disabled:opacity-35"
                >
                  {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
                </button>

                <div className="flex-1 flex items-center gap-[3px] h-10 overflow-hidden">
                  {(selected.waveform_peaks?.length ? selected.waveform_peaks : Array(40).fill(0.2)).map((peak, i, arr) => {
                    const pct = (i / arr.length) * (selected.duration_seconds || 1);
                    const active = pct <= currentTime;
                    const flagged = flaggedDetections.some((d) => pct >= d.start_time_sec && pct <= d.end_time_sec);
                    return (
                      <button
                        key={i}
                        type="button"
                        onClick={() => seekTo(pct)}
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
                  {formatDuration(currentTime)} / {formatDuration(selected.duration_seconds > 0 ? selected.duration_seconds : mediaDuration)}
                </span>
              </div>

              {flaggedDetections.length > 0 && (
                <div className="mt-3 pt-3 border-t border-[#E2DCC5] space-y-1.5">
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-[#8A2424]">
                    Jump to Flagged Statements
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {flaggedDetections.map((d) => (
                      <button
                        key={d.id}
                        onClick={() => seekTo(d.start_time_sec, d.end_time_sec)}
                        className="text-[11px] font-mono px-2 py-0.5 rounded-sm bg-[#FCECEC] border border-critical/35 text-critical-dark hover:bg-critical/15"
                      >
                        ▶ {formatDuration(d.start_time_sec)} · {d.category_code} ({d.priority})
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* Timestamped Transcript */}
          <div className="bg-white border border-canvas-border rounded-sm">
            <div className="px-6 py-3.5 border-b border-canvas-border flex items-center justify-between">
              <h3 className="text-[13.5px] font-semibold text-ink">
                Timestamped Transcript ({selected.segments.length})
              </h3>
              <button
                onClick={() => setShowAddSeg((v) => !v)}
                className="inline-flex items-center gap-1 text-[12px] font-medium text-ink-secondary hover:text-ink"
              >
                <Plus className="w-3.5 h-3.5" /> Add line
              </button>
            </div>

            {showAddSeg && (
              <form onSubmit={handleAddSegment} className="p-4 bg-canvas border-b border-canvas-border space-y-2.5">
                <textarea
                  required
                  rows={2}
                  value={segText}
                  onChange={(e) => setSegText(e.target.value)}
                  placeholder="Paste or type spoken line (English, ಕನ್ನಡ, हिन्दी, or mixed)…"
                  className="w-full px-3 py-2 bg-white border border-canvas-border rounded-sm text-[13px]"
                />
                <div className="flex items-center gap-2">
                  <input type="number" step="0.5" min="0" value={segStart} onChange={(e) => setSegStart(e.target.value)} placeholder="Start (s)" className="w-24 px-2.5 py-1.5 bg-white border border-canvas-border rounded-sm text-[12px]" />
                  <input type="number" step="0.5" min="0" value={segEnd} onChange={(e) => setSegEnd(e.target.value)} placeholder="End (s)" className="w-24 px-2.5 py-1.5 bg-white border border-canvas-border rounded-sm text-[12px]" />
                  <button type="submit" className="ml-auto px-3.5 py-1.5 bg-obsidian text-white text-[12px] font-medium rounded-sm">
                    Analyse Line
                  </button>
                </div>
              </form>
            )}

            <div className="divide-y divide-canvas-border">
              {selected.segments.length === 0 ? (
                <div className="p-8 text-sm text-ink-tertiary text-center">
                  {isSelectedActiveJob
                    ? "Processing audio in background — transcript segments will appear automatically when ready."
                    : "No transcript yet. Use Re-run Speech-to-Text or + Add line."}
                </div>
              ) : (
                selected.segments.map((seg) => {
                  const det = selected.detections.find((d) => d.segment_id === seg.id);
                  const isPlayingNow = selected.has_audio_file && playing && currentTime >= seg.start_time_sec && currentTime <= seg.end_time_sec;
                  return (
                    <div
                      key={seg.id}
                      className={`px-6 py-4 transition-colors ${
                        isPlayingNow
                          ? "bg-amberx-soft/60 border-l-2 border-l-amberx"
                          : seg.is_flagged
                            ? "bg-critical-soft/30 border-l-2 border-l-critical"
                            : ""
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2.5 text-[12px] text-ink-secondary">
                          <button
                            onClick={() => seekTo(seg.start_time_sec, seg.end_time_sec)}
                            className="font-mono hover:text-amberx-dark underline decoration-dotted"
                          >
                            {formatDuration(seg.start_time_sec)}
                          </button>
                          <span className="font-medium text-ink">
                            {seg.speaker_label}
                            {seg.speaker_uncertainty && (
                              <span className="ml-1 text-[10px] font-normal text-ink-tertiary">(unverified)</span>
                            )}
                          </span>
                          <span className="text-[11px] text-ink-tertiary">{seg.language_label}</span>
                        </div>
                        {det && det.category_code !== "ROUTINE" && (
                          <div className="flex items-center gap-1.5">
                            <ContextBadge context={det.context_classification} />
                            <PriorityBadge priority={det.priority} />
                          </div>
                        )}
                      </div>
                      <p className="mt-1.5 text-[14px] leading-relaxed text-ink">{seg.text}</p>
                      {det && det.category_code !== "ROUTINE" && (
                        <div className="mt-1.5 space-y-1 text-[12px] text-ink-secondary">
                          <p>{det.explanation}</p>
                          {det.surrounding_context && (
                            <p className="text-[11px] text-ink-tertiary italic">
                              Context window: “{det.surrounding_context.slice(0, 180)}”
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
