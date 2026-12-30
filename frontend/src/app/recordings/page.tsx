"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileAudio,
  History,
  Lock,
  Search,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import { API_BASE, apiFetch, getStoredToken, tunnelHeaders } from "@/lib/api";
import { formatDuration } from "@/lib/format";
import { EmptyState } from "@/components/EmptyState";
import { StatusBadge } from "@/components/Badges";
import type { Recording, RecordingDetail } from "@/types";

const ALLOWED_EXTS = [".wav", ".mp3", ".m4a", ".ogg", ".webm", ".flac"];

function formatShortDate(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" });
}

export default function RecordingsIndexPage() {
  const router = useRouter();
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [flaggedOnly, setFlaggedOnly] = useState(false);
  const [statusFilter, setStatusFilter] = useState("");

  // Upload modal state
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadStage, setUploadStage] = useState<"idle" | "uploading" | "transcribing" | "done">("idle");
  const [uploadFileMeta, setUploadFileMeta] = useState<{ name: string; sizeLabel: string } | null>(null);
  const [uploadElapsed, setUploadElapsed] = useState(0);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [uploadError, setUploadError] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [title, setTitle] = useState("");
  const [zone, setZone] = useState("Visitor Wing A");
  const [manualTranscript, setManualTranscript] = useState("");
  const [runAsr, setRunAsr] = useState(true);
  const [selectedPrisonerId, setSelectedPrisonerId] = useState("");
  const [selectedVisitorId, setSelectedVisitorId] = useState("");
  const [linkedAssignmentId, setLinkedAssignmentId] = useState("");
  const [prisonerOpts, setPrisonerOpts] = useState<{ id: string; prisoner_code: string; full_name: string }[]>([]);
  const [visitorOpts, setVisitorOpts] = useState<{ id: string; visitor_code: string; full_name: string; relationship_type: string }[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Redirect legacy deep-links `/recordings?id=XYZ&t=3` cleanly to `/recordings/XYZ?t=3`
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const id = params.get("id");
    if (id) {
      const t = params.get("t");
      router.replace(`/recordings/${encodeURIComponent(id)}${t ? `?t=${encodeURIComponent(t)}` : ""}`);
      return;
    }
    const aid = params.get("assignment_id");
    if (aid) setLinkedAssignmentId(aid);
    if (params.get("upload") === "1") {
      setUploadError("");
      setUploadOpen(true);
    }
  }, [router]);

  const loadList = useCallback(async () => {
    setLoading(true);
    try {
      const p = new URLSearchParams();
      if (search.trim()) p.set("search", search.trim());
      if (statusFilter) p.set("status", statusFilter);
      if (flaggedOnly) p.set("flagged_only", "true");
      const list = await apiFetch<Recording[]>(`/recordings?${p.toString()}`);
      setRecordings(list);
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, flaggedOnly]);

  useEffect(() => {
    loadList();
  }, [loadList]);

  useEffect(() => {
    if (!uploadOpen) return;
    apiFetch<{ id: string; prisoner_code: string; full_name: string }[]>("/visitor-history/prisoners")
      .then((list) => setPrisonerOpts(Array.isArray(list) ? list : []))
      .catch(() => setPrisonerOpts([]));
    apiFetch<{ id: string; visitor_code: string; full_name: string; relationship_type: string }[]>("/visitors?active_only=true")
      .then((list) => setVisitorOpts(Array.isArray(list) ? list : []))
      .catch(() => setVisitorOpts([]));
  }, [uploadOpen]);

  useEffect(() => {
    if (!uploading || uploadStage === "done") return;
    const t0 = Date.now();
    setUploadElapsed(0);
    const id = setInterval(() => {
      setUploadElapsed((Date.now() - t0) / 1000);
    }, 100);
    return () => clearInterval(id);
  }, [uploading, uploadStage]);

  const flaggedCount = useMemo(
    () => recordings.filter((r) => r.detection_count > 0).length,
    [recordings]
  );

  async function handleUpload(file: File) {
    setUploadError("");
    const lower = file.name.toLowerCase();
    if (!ALLOWED_EXTS.some((ext) => lower.endsWith(ext))) {
      setUploadError(`Unsupported format. Use: ${ALLOWED_EXTS.join(", ")}`);
      return;
    }
    const sizeLabel =
      file.size >= 1024 * 1024
        ? `${(file.size / (1024 * 1024)).toFixed(1)} MB`
        : `${Math.max(1, Math.round(file.size / 1024))} KB`;
    setUploadFileMeta({ name: file.name, sizeLabel });
    setUploading(true);
    setUploadStage("uploading");
    setUploadProgress(6);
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
        for (const [k, v] of Object.entries(tunnelHeaders())) {
          xhr.setRequestHeader(k, v);
        }
        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable && ev.total > 0) {
            const pct = Math.min(96, Math.max(8, Math.round((ev.loaded / ev.total) * 100)));
            setUploadProgress(pct);
            if (ev.loaded >= ev.total) {
              setUploadStage("transcribing");
            }
          }
        };
        xhr.upload.onload = () => {
          setUploadProgress(100);
          setUploadStage("transcribing");
        };
        xhr.onload = () => {
          try {
            const parsed = JSON.parse(xhr.responseText || "{}");
            if (xhr.status >= 200 && xhr.status < 300) resolve(parsed);
            else reject(new Error(parsed.detail || `Upload failed (${xhr.status})`));
          } catch {
            reject(new Error(`Upload failed (${xhr.status})`));
          }
        };
        xhr.onerror = () => reject(new Error("Network error while uploading audio."));
        xhr.send(form);
      });

      setUploadProgress(100);
      setUploadStage("done");
      await new Promise((r) => setTimeout(r, 750));
      setUploadOpen(false);
      setUploadStage("idle");
      setUploadFileMeta(null);
      setTitle("");
      setManualTranscript("");
      router.push(`/recordings/${created.id}`);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Upload failed.");
      setUploadStage("idle");
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Clean Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="font-display text-[26px] font-bold tracking-[-0.03em] text-[#0F172A]">
              Recordings
            </h1>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-white border border-[#E2E8F0] text-[11.5px] font-medium text-[#475569] tabular-nums">
              {recordings.length} total
              {flaggedCount > 0 && (
                <>
                  <span className="text-[#CBD5E1]">·</span>
                  <span className="text-[#DC2626] font-semibold">{flaggedCount} flagged</span>
                </>
              )}
            </span>
          </div>
          <p className="text-[13px] text-[#64748B] mt-1">
            Select any recording to open its audio player, transcript, AI investigation, and evidence controls.
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <Link
            href="/recordings/visitor-history"
            className="h-9 px-3.5 inline-flex items-center gap-1.5 bg-white border border-[#E2E8F0] hover:border-[#CBD5E1] text-[#334155] text-[12.5px] font-medium rounded-lg transition"
          >
            <History className="w-3.5 h-3.5" /> Visitor History
          </Link>
          <button
            onClick={() => {
              setUploadError("");
              setUploadOpen(true);
            }}
            className="h-9 px-4 inline-flex items-center gap-2 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[12.5px] font-semibold rounded-lg shadow-[0_1px_2px_rgba(29,78,216,0.25)] transition cursor-pointer"
          >
            <Upload className="w-3.5 h-3.5" /> Upload Audio
          </button>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="p360-card p-3 flex flex-wrap items-center gap-2.5">
        <div className="inline-flex items-center bg-[#F1F5F9] p-0.5 rounded-lg">
          <button
            type="button"
            onClick={() => setFlaggedOnly(false)}
            className={`px-3 py-1 text-[12px] font-medium rounded-md transition cursor-pointer ${
              !flaggedOnly ? "bg-white text-[#0F172A] shadow-sm" : "text-[#64748B] hover:text-[#0F172A]"
            }`}
          >
            All
          </button>
          <button
            type="button"
            onClick={() => setFlaggedOnly(true)}
            className={`px-3 py-1 text-[12px] font-medium rounded-md transition cursor-pointer ${
              flaggedOnly ? "bg-white text-[#DC2626] shadow-sm font-semibold" : "text-[#64748B] hover:text-[#0F172A]"
            }`}
          >
            Flagged
          </button>
        </div>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          aria-label="Filter by status"
          className="h-8 px-2.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg text-[12px] text-[#334155]"
        >
          <option value="">All statuses</option>
          <option value="COMPLETED">Completed</option>
          <option value="PROCESSING">Processing</option>
          <option value="FAILED">Failed</option>
        </select>

        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[#64748B]" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search title, ID, or spoken words…"
            className="w-full h-8 pl-8 pr-8 bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg text-[12.5px] focus:bg-white focus:outline-none focus:border-[#1D4ED8]"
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

      {/* Clean Scannable Recordings Table */}
      <div className="p360-card overflow-hidden">
        {loading ? (
          <div className="p-12 text-center text-[13px] text-[#64748B]">Loading recordings…</div>
        ) : recordings.length === 0 ? (
          <EmptyState
            icon={FileAudio}
            title="No recordings found"
            description="Upload an audio file or clear your search filters."
          />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC]">
                  <th className="py-3 pl-5 pr-3">Recording</th>
                  <th className="py-3 px-3 hidden md:table-cell">Language</th>
                  <th className="py-3 px-3 hidden lg:table-cell">Zone</th>
                  <th className="py-3 px-3 hidden sm:table-cell">Date</th>
                  <th className="py-3 px-3">Duration</th>
                  <th className="py-3 px-3">Flags</th>
                  <th className="py-3 px-3 hidden xl:table-cell">Status</th>
                  <th className="py-3 pl-3 pr-5 text-right">Open</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1F5F9]">
                {recordings.map((rec) => {
                  const hasFlags = rec.detection_count > 0;
                  const primaryLang = (rec.detected_languages || [])[0];
                  return (
                    <tr
                      key={rec.id}
                      onClick={() => router.push(`/recordings/${rec.id}`)}
                      className="hover:bg-[#F8FAFC] transition cursor-pointer group"
                    >
                      <td className="py-3.5 pl-5 pr-3">
                        <div className="font-semibold text-[13.5px] text-[#0F172A] group-hover:text-[#1D4ED8] transition">
                          {rec.title}
                        </div>
                        <div className="font-mono text-[11px] text-[#64748B] mt-0.5">{rec.reference_code}</div>
                      </td>
                      <td className="py-3.5 px-3 hidden md:table-cell">
                        {primaryLang ? (
                          <span className="px-2 py-0.5 rounded bg-[#F1F5F9] text-[10.5px] font-semibold uppercase text-[#475569]">
                            {primaryLang}
                          </span>
                        ) : (
                          <span className="text-[12px] text-[#94A3B8]">—</span>
                        )}
                      </td>
                      <td className="py-3.5 px-3 hidden lg:table-cell text-[12.5px] text-[#475569]">
                        {rec.facility_zone}
                      </td>
                      <td className="py-3.5 px-3 hidden sm:table-cell text-[12.5px] text-[#64748B] whitespace-nowrap">
                        {formatShortDate(rec.created_at)}
                      </td>
                      <td className="py-3.5 px-3 font-mono text-[12px] text-[#334155] tabular-nums whitespace-nowrap">
                        <span className="inline-flex items-center gap-1">
                          <Clock className="w-3 h-3 text-[#94A3B8]" />
                          {formatDuration(rec.duration_seconds)}
                        </span>
                      </td>
                      <td className="py-3.5 px-3 whitespace-nowrap">
                        {hasFlags ? (
                          <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#FEF2F2] border border-[#FECACA] text-[11px] font-semibold text-[#DC2626] tabular-nums">
                            <span className="w-1.5 h-1.5 rounded-full bg-[#DC2626]" />
                            {rec.detection_count} flag{rec.detection_count !== 1 ? "s" : ""}
                          </span>
                        ) : (
                          <span className="inline-flex items-center px-2.5 py-0.5 rounded-full bg-[#ECFDF5] border border-[#A7F3D0] text-[11px] font-medium text-[#059669]">
                            Clean
                          </span>
                        )}
                      </td>
                      <td className="py-3.5 px-3 hidden xl:table-cell">
                        <StatusBadge status={rec.processing_status} />
                      </td>
                      <td className="py-3.5 pl-3 pr-5 text-right">
                        <ChevronRight className="w-4 h-4 text-[#94A3B8] group-hover:text-[#1D4ED8] group-hover:translate-x-0.5 transition inline-block" />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Upload Audio Modal */}
      {uploadOpen && (
        <div className="fixed inset-0 !m-0 z-50 flex items-center justify-center bg-[#0F172A]/45 backdrop-blur-[2px] p-4">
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
            className={`w-full max-w-lg bg-white rounded-2xl border shadow-2xl overflow-hidden ${
              isDragging ? "border-[#1D4ED8] ring-2 ring-[#1D4ED8]/20" : "border-[#E2E8F0]"
            }`}
          >
            <div className="px-6 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
              <div>
                <h2 className="text-[15.5px] font-semibold text-[#0F172A]">Upload Audio Recording</h2>
                <p className="text-[12px] text-[#64748B]">Validated server-side &amp; encrypted with AES-256-GCM.</p>
              </div>
              <button
                type="button"
                disabled={uploading}
                onClick={() => setUploadOpen(false)}
                className="p-1.5 text-[#64748B] hover:text-[#0F172A] hover:bg-[#F1F5F9] rounded-lg disabled:opacity-40 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {uploading || uploadStage === "done" ? (
              <div className="p-7 space-y-6 animate-p360-enter">
                <div className="flex flex-col items-center text-center space-y-3">
                  {uploadStage === "done" ? (
                    <div className="w-16 h-16 rounded-2xl bg-[#ECFDF5] border border-[#A7F3D0] flex items-center justify-center shadow-sm animate-p360-check">
                      <CheckCircle2 className="w-9 h-9 text-[#059669]" />
                    </div>
                  ) : (
                    <div className="relative w-16 h-16 rounded-2xl bg-[#EFF6FF] border border-[#BFDBFE] flex items-end justify-center gap-[4px] pb-4 px-3 shadow-sm">
                      <span className="absolute -inset-1 rounded-2xl border-2 border-[#1D4ED8]/25 animate-ping" style={{ animationDuration: "1.8s" }} />
                      <span className="w-[4px] h-5 bg-[#1D4ED8] rounded-full animate-p360-bar" style={{ animationDelay: "0ms" }} />
                      <span className="w-[4px] h-7 bg-[#2563EB] rounded-full animate-p360-bar" style={{ animationDelay: "120ms" }} />
                      <span className="w-[4px] h-6 bg-[#1D4ED8] rounded-full animate-p360-bar" style={{ animationDelay: "240ms" }} />
                      <span className="w-[4px] h-8 bg-[#3B82F6] rounded-full animate-p360-bar" style={{ animationDelay: "160ms" }} />
                      <span className="w-[4px] h-4 bg-[#1D4ED8] rounded-full animate-p360-bar" style={{ animationDelay: "300ms" }} />
                    </div>
                  )}

                  <div>
                    <h3 className="font-display text-[18px] font-bold text-[#0F172A]">
                      {uploadStage === "uploading"
                        ? "Uploading audio to vault…"
                        : uploadStage === "transcribing"
                          ? runAsr
                            ? "Transcribing & screening speech…"
                            : "Sealing audio & running checks…"
                          : "Verified & sealed"}
                    </h3>
                    {uploadFileMeta && (
                      <div className="mt-1.5 inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#F1F5F9] border border-[#E2E8F0] text-[12px] font-medium text-[#334155]">
                        <FileAudio className="w-3.5 h-3.5 text-[#1D4ED8]" />
                        <span className="max-w-[230px] truncate">{uploadFileMeta.name}</span>
                        <span className="text-[#64748B] font-mono text-[11px]">{uploadFileMeta.sizeLabel}</span>
                      </div>
                    )}
                  </div>
                </div>

                {/* Animated Progress Track */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-[12.5px] font-semibold">
                    <span className={uploadStage === "done" ? "text-[#059669]" : "text-[#1D4ED8]"}>
                      {uploadStage === "uploading"
                        ? "Transferring encrypted stream"
                        : uploadStage === "transcribing"
                          ? "Sarvam AI (saaras:v4) + SHA-256"
                          : "Opening recording workspace…"}
                    </span>
                    <span className="font-mono text-[#0F172A] tabular-nums">
                      {uploadStage === "done"
                        ? "100%"
                        : uploadStage === "transcribing"
                          ? `${uploadElapsed.toFixed(1)}s`
                          : `${uploadProgress}%`}
                    </span>
                  </div>
                  <div className="h-2.5 w-full bg-[#E2E8F0] rounded-full overflow-hidden relative">
                    <div
                      style={{ width: uploadStage === "uploading" ? `${Math.max(8, uploadProgress)}%` : "100%" }}
                      className={`h-full rounded-full transition-[width] duration-300 ease-out relative overflow-hidden ${
                        uploadStage === "done" ? "bg-[#059669]" : "bg-[#1D4ED8]"
                      }`}
                    >
                      {uploadStage !== "done" && (
                        <span className="absolute inset-0 w-1/2 bg-gradient-to-r from-transparent via-white/55 to-transparent animate-p360-shimmer" />
                      )}
                    </div>
                  </div>
                </div>

                {/* 3-Step Visual Pipeline */}
                <div className="grid grid-cols-3 gap-2 pt-1">
                  {[
                    { key: "uploading", label: "Upload", icon: Upload, done: uploadStage === "transcribing" || uploadStage === "done", active: uploadStage === "uploading" },
                    { key: "transcribing", label: "AI Transcribe", icon: Sparkles, done: uploadStage === "done", active: uploadStage === "transcribing" },
                    { key: "done", label: "AES-256 Seal", icon: Lock, done: uploadStage === "done", active: false },
                  ].map((st) => {
                    const StIcon = st.icon;
                    return (
                      <div
                        key={st.key}
                        className={`rounded-xl border px-2.5 py-2.5 flex flex-col items-center gap-1 transition-all ${
                          st.done
                            ? "bg-[#ECFDF5] border-[#A7F3D0] text-[#047857]"
                            : st.active
                              ? "bg-[#EFF6FF] border-[#BFDBFE] text-[#1D4ED8] shadow-sm"
                              : "bg-[#F8FAFC] border-[#E2E8F0] text-[#94A3B8]"
                        }`}
                      >
                        {st.done ? (
                          <CheckCircle2 className="w-4 h-4 text-[#059669]" />
                        ) : (
                          <StIcon className={`w-4 h-4 ${st.active ? "animate-pulse" : ""}`} />
                        )}
                        <span className="text-[11px] font-bold">{st.label}</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
            <div className="p-6 space-y-4">
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11.5px] font-medium text-[#475569] mb-1">Title (optional)</label>
                  <input
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="e.g. Booth Call — Bay A"
                    className="w-full h-9 px-3 bg-white border border-[#CBD5E1] rounded-lg text-[13px]"
                  />
                </div>
                <div>
                  <label className="block text-[11.5px] font-medium text-[#475569] mb-1">Facility Zone</label>
                  <input
                    value={zone}
                    onChange={(e) => setZone(e.target.value)}
                    className="w-full h-9 px-3 bg-white border border-[#CBD5E1] rounded-lg text-[13px]"
                  />
                </div>
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11.5px] font-medium text-[#475569] mb-1">Prisoner (optional)</label>
                  <select
                    value={selectedPrisonerId}
                    onChange={(e) => setSelectedPrisonerId(e.target.value)}
                    className="w-full h-9 px-2.5 bg-white border border-[#CBD5E1] rounded-lg text-[12.5px]"
                  >
                    <option value="">— Optional Prisoner —</option>
                    {prisonerOpts.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.full_name} ({p.prisoner_code})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11.5px] font-medium text-[#475569] mb-1">Visitor (optional)</label>
                  <select
                    value={selectedVisitorId}
                    onChange={(e) => setSelectedVisitorId(e.target.value)}
                    className="w-full h-9 px-2.5 bg-white border border-[#CBD5E1] rounded-lg text-[12.5px]"
                  >
                    <option value="">— Optional Visitor —</option>
                    {visitorOpts.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.full_name} ({v.relationship_type})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[11.5px] font-medium text-[#475569] mb-1">Manual transcript override (optional)</label>
                <textarea
                  rows={2}
                  value={manualTranscript}
                  onChange={(e) => setManualTranscript(e.target.value)}
                  placeholder="Optional transcript lines (one per segment) for instant screening."
                  className="w-full px-3 py-2 bg-white border border-[#CBD5E1] rounded-lg text-[12.5px]"
                />
              </div>

              <label className="flex items-center gap-2 text-[12.5px] text-[#334155] cursor-pointer">
                <input
                  type="checkbox"
                  checked={runAsr}
                  onChange={(e) => setRunAsr(e.target.checked)}
                  className="rounded border-[#CBD5E1] text-[#1D4ED8]"
                />
                Run automatic speech-to-text (Sarvam AI · fallback local Whisper)
              </label>

              <input
                ref={fileInputRef}
                type="file"
                accept={ALLOWED_EXTS.join(",")}
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleUpload(f);
                  e.target.value = "";
                }}
              />

              {uploading && (
                <div className="space-y-1.5">
                  <div className="flex justify-between text-[11.5px] text-[#475569]">
                    <span>Uploading &amp; sealing audio…</span>
                    <span className="font-mono font-semibold">{uploadProgress}%</span>
                  </div>
                  <div className="h-2 bg-[#E2E8F0] rounded-full overflow-hidden">
                    <div className="h-full bg-[#1D4ED8] transition-all" style={{ width: `${uploadProgress}%` }} />
                  </div>
                </div>
              )}

              {uploadError && (
                <div className="p-3 bg-[#FEF2F2] border border-[#FECACA] text-[12.5px] text-[#DC2626] rounded-lg flex items-center gap-2">
                  <AlertCircle className="w-4 h-4 shrink-0" /> {uploadError}
                </div>
              )}

              <button
                type="button"
                disabled={uploading}
                onClick={() => fileInputRef.current?.click()}
                className="w-full py-6 border-2 border-dashed border-[#CBD5E1] hover:border-[#1D4ED8] hover:bg-[#EFF6FF]/40 bg-[#F8FAFC] rounded-xl text-[13px] font-medium text-[#334155] transition disabled:opacity-50 flex flex-col items-center gap-1.5 cursor-pointer"
              >
                <Upload className="w-5 h-5 text-[#1D4ED8]" />
                <span>Choose or drop an audio file</span>
                <span className="text-[11px] font-normal text-[#64748B]">
                  WAV · MP3 · M4A · FLAC · OGG · WebM (max 100 MB)
                </span>
              </button>
            </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
