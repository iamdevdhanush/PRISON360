"use client";

import React, { useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Camera,
  Circle,
  Eye,
  Flame,
  ShieldAlert,
  ShieldCheck,
  Square,
  Users,
  Video,
  VideoOff,
} from "lucide-react";
import { apiFetch } from "@/lib/api";

interface VisionSubject {
  label: string;
  x: number;
  y: number;
  w: number;
  h: number;
  cx: number;
  cy: number;
  mouth_motion: number;
  mouth_active_est: boolean;
}

interface ProximityPair {
  a_label: string;
  b_label: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  severity: "MEDIUM" | "HIGH";
}

interface VisionAnomaly {
  code: string;
  level: "WARNING" | "HIGH";
  title: string;
  detail: string;
}

interface VisionResponse {
  engine: string;
  subject_count: number;
  subjects: VisionSubject[];
  motion_pct: number;
  motion_level: "CALM" | "ACTIVE" | "HIGH_MOTION";
  peak_zone: string | null;
  heatmap: number[][];
  proximity_pairs: ProximityPair[];
  dwell_seconds: number;
  camera_status: "NORMAL" | "LOW_LIGHT" | "OBSTRUCTED" | "BLINDED";
  brightness: number;
  sharpness: number;
  anomalies: VisionAnomaly[];
}

interface VisualEvent {
  id: string;
  time: string;
  level: "INFO" | "WARNING" | "HIGH";
  title: string;
  detail: string;
}

const CAMERA_ZONES = [
  "CAM-01 · Visitor Booth A",
  "CAM-02 · Block B Corridor",
  "CAM-03 · Intake Hall",
  "CAM-04 · Legal Wing",
];

function nowIst(): string {
  return (
    new Date().toLocaleTimeString("en-IN", {
      timeZone: "Asia/Kolkata",
      hour12: false,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }) + " IST"
  );
}

export default function CctvMonitorPage() {
  const [zone, setZone] = useState(CAMERA_ZONES[0]);
  const [active, setActive] = useState(false);
  const [error, setError] = useState("");
  const [istClock, setIstClock] = useState("");
  const [snapshotToast, setSnapshotToast] = useState("");
  const [showHeatmap, setShowHeatmap] = useState(true);
  const [showBoxes, setShowBoxes] = useState(true);
  const [autoSnap, setAutoSnap] = useState(false);
  const [recordingClip, setRecordingClip] = useState(false);
  const [events, setEvents] = useState<VisualEvent[]>([]);
  const [motionHistory, setMotionHistory] = useState<number[]>(Array(32).fill(0));
  const [latest, setLatest] = useState<VisionResponse | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const overlayRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const clipRecRef = useRef<MediaRecorder | null>(null);
  const clipChunksRef = useRef<Blob[]>([]);
  const busyRef = useRef(false);
  const sessionKeyRef = useRef(`cctv-${Date.now()}`);
  const lastCodeAtRef = useRef<Record<string, number>>({});
  const autoSnapRef = useRef(false);
  const showHeatRef = useRef(true);
  const showBoxRef = useRef(true);

  useEffect(() => {
    autoSnapRef.current = autoSnap;
  }, [autoSnap]);
  useEffect(() => {
    showHeatRef.current = showHeatmap;
  }, [showHeatmap]);
  useEffect(() => {
    showBoxRef.current = showBoxes;
  }, [showBoxes]);

  useEffect(() => {
    const tick = () => setIstClock(nowIst());
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    return () => stopCamera();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function pushEvent(level: VisualEvent["level"], title: string, detail: string) {
    setEvents((prev) => [
      { id: `${Date.now()}-${Math.random()}`, time: nowIst(), level, title, detail },
      ...prev.slice(0, 39),
    ]);
  }

  async function startCamera() {
    setError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      streamRef.current = stream;
      sessionKeyRef.current = `cctv-${Date.now()}`;
      lastCodeAtRef.current = {};
      setEvents([]);
      setMotionHistory(Array(32).fill(0));
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      setActive(true);
      pushEvent("INFO", "Camera feed active", `Monitoring ${zone} — 7 OpenCV detectors running live.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not access webcam.");
    }
  }

  function stopCamera() {
    if (clipRecRef.current && clipRecRef.current.state !== "inactive") {
      try {
        clipRecRef.current.stop();
      } catch {
        // ignore
      }
    }
    setRecordingClip(false);
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    if (overlayRef.current) {
      overlayRef.current.getContext("2d")?.clearRect(0, 0, overlayRef.current.width, overlayRef.current.height);
    }
    setActive(false);
    setLatest(null);
  }

  function captureSnapshot(reason?: string) {
    const vid = videoRef.current;
    if (!vid || !vid.videoWidth) return;
    const c = document.createElement("canvas");
    c.width = vid.videoWidth;
    c.height = vid.videoHeight;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(vid, 0, 0, c.width, c.height);
    ctx.fillStyle = "rgba(15, 23, 42, 0.85)";
    ctx.fillRect(0, c.height - 42, c.width, 42);
    ctx.fillStyle = "#FFFFFF";
    ctx.font = "600 15px monospace";
    const meta = latest ? `Subjects: ${latest.subject_count} | Motion: ${Math.round(latest.motion_pct)}%` : "";
    ctx.fillText(
      `${zone}  |  ${new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST  |  ${meta}${reason ? `  |  ${reason}` : ""}`,
      14,
      c.height - 15
    );
    const link = document.createElement("a");
    link.href = c.toDataURL("image/png");
    link.download = `cctv_${zone.replace(/[^A-Za-z0-9]+/g, "_")}_${Date.now()}.png`;
    link.click();
    setSnapshotToast(reason ? "Auto-Saved!" : "Saved!");
    pushEvent("INFO", reason ? `Auto-snapshot (${reason})` : "Snapshot captured", `Frame saved from ${zone}.`);
    setTimeout(() => setSnapshotToast(""), 2000);
  }

  function toggleRecordClip() {
    if (!streamRef.current) return;
    if (recordingClip && clipRecRef.current) {
      clipRecRef.current.stop();
      setRecordingClip(false);
      return;
    }
    const mime = MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
      ? "video/webm;codecs=vp9"
      : "video/webm";
    clipChunksRef.current = [];
    const rec = new MediaRecorder(streamRef.current, { mimeType: mime });
    clipRecRef.current = rec;
    rec.ondataavailable = (ev) => {
      if (ev.data.size > 0) clipChunksRef.current.push(ev.data);
    };
    rec.onstop = () => {
      const blob = new Blob(clipChunksRef.current, { type: mime });
      if (blob.size > 500) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `cctv_clip_${zone.replace(/[^A-Za-z0-9]+/g, "_")}_${Date.now()}.webm`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        pushEvent("INFO", "Video clip saved", `Downloaded ${(blob.size / (1024 * 1024)).toFixed(2)} MB evidence clip.`);
      }
    };
    rec.start(500);
    setRecordingClip(true);
    pushEvent("INFO", "Clip recording started", `Capturing live evidence clip from ${zone}.`);
  }

  // Real-time OpenCV frame polling (~2.5 fps)
  useEffect(() => {
    if (!active) return;
    const grab = document.createElement("canvas");
    const timer = setInterval(() => {
      const vid = videoRef.current;
      const ov = overlayRef.current;
      if (!vid || !ov || vid.readyState < 2 || !vid.videoWidth || busyRef.current) return;
      busyRef.current = true;
      const tw = 480;
      const th = Math.max(180, Math.round((vid.videoHeight / vid.videoWidth) * tw));
      grab.width = tw;
      grab.height = th;
      const gctx = grab.getContext("2d");
      if (!gctx) {
        busyRef.current = false;
        return;
      }
      gctx.drawImage(vid, 0, 0, tw, th);
      grab.toBlob(
        async (blob) => {
          try {
            if (!blob) return;
            const form = new FormData();
            form.append("file", blob, "frame.jpg");
            form.append("session_key", sessionKeyRef.current);
            const res = await apiFetch<VisionResponse>("/vision/analyze-frame", {
              method: "POST",
              body: form,
            });
            setLatest(res);
            setMotionHistory((prev) => [...prev.slice(1), Math.round(res.motion_pct)]);

            // Debounced event logging + optional auto-snapshot on HIGH anomaly
            const nowMs = Date.now();
            for (const an of res.anomalies) {
              const lastAt = lastCodeAtRef.current[an.code] || 0;
              if (nowMs - lastAt > 5000) {
                lastCodeAtRef.current[an.code] = nowMs;
                pushEvent(an.level, an.title, an.detail);
                if (autoSnapRef.current && an.level === "HIGH") {
                  captureSnapshot(an.code);
                }
              }
            }

            // Draw Heatmap + Proximity Lines + Subject Bounding Boxes
            const rect = ov.getBoundingClientRect();
            const dpr = window.devicePixelRatio || 1;
            const cw = Math.max(1, Math.round(rect.width * dpr));
            const ch = Math.max(1, Math.round(rect.height * dpr));
            if (ov.width !== cw || ov.height !== ch) {
              ov.width = cw;
              ov.height = ch;
            }
            const octx = ov.getContext("2d");
            if (!octx) return;
            octx.clearRect(0, 0, cw, ch);
            octx.save();
            octx.scale(dpr, dpr);

            // 1. Live Motion Heatmap Grid
            if (showHeatRef.current && res.heatmap && res.heatmap.length > 0) {
              const rows = res.heatmap.length;
              const cols = res.heatmap[0].length;
              const cellW = rect.width / cols;
              const cellH = rect.height / rows;
              for (let r = 0; r < rows; r++) {
                for (let c = 0; c < cols; c++) {
                  const v = res.heatmap[r][c];
                  if (v < 0.14) continue;
                  const alpha = Math.min(0.46, v * 0.65);
                  octx.fillStyle =
                    v > 0.55
                      ? `rgba(239, 68, 68, ${alpha})`
                      : v > 0.3
                        ? `rgba(245, 158, 11, ${alpha})`
                        : `rgba(59, 130, 246, ${alpha * 0.7})`;
                  octx.fillRect(c * cellW, r * cellH, cellW, cellH);
                }
              }
            }

            // 2. Proximity / Scuffle Connectors
            if (showBoxRef.current && res.proximity_pairs.length > 0) {
              for (const p of res.proximity_pairs) {
                octx.save();
                octx.setLineDash([6, 4]);
                octx.strokeStyle = p.severity === "HIGH" ? "#EF4444" : "#F59E0B";
                octx.lineWidth = p.severity === "HIGH" ? 3 : 2;
                octx.beginPath();
                octx.moveTo(p.x1 * rect.width, p.y1 * rect.height);
                octx.lineTo(p.x2 * rect.width, p.y2 * rect.height);
                octx.stroke();
                const mx = ((p.x1 + p.x2) / 2) * rect.width;
                const my = ((p.y1 + p.y2) / 2) * rect.height;
                const lbl = p.severity === "HIGH" ? "SCUFFLE?" : "HUDDLE";
                octx.setLineDash([]);
                octx.font = "700 10px Inter, system-ui, sans-serif";
                const lw = octx.measureText(lbl).width + 10;
                octx.fillStyle = p.severity === "HIGH" ? "#DC2626" : "#D97706";
                octx.fillRect(mx - lw / 2, my - 9, lw, 17);
                octx.fillStyle = "#FFFFFF";
                octx.fillText(lbl, mx - lw / 2 + 5, my + 3);
                octx.restore();
              }
            }

            // 3. Subject Bounding Boxes
            if (showBoxRef.current) {
              for (const s of res.subjects) {
                const bx = s.x * rect.width;
                const by = s.y * rect.height;
                const bw = s.w * rect.width;
                const bh = s.h * rect.height;
                octx.strokeStyle = s.mouth_active_est ? "#10B981" : "#60A5FA";
                octx.lineWidth = s.mouth_active_est ? 2.8 : 2;
                octx.strokeRect(bx, by, bw, bh);

                const tag = s.mouth_active_est ? `${s.label} · Active` : s.label;
                octx.font = "700 11px Inter, system-ui, sans-serif";
                const twLabel = octx.measureText(tag).width + 12;
                const ly = Math.max(0, by - 21);
                octx.fillStyle = s.mouth_active_est ? "rgba(5, 150, 105, 0.92)" : "rgba(15, 23, 42, 0.88)";
                octx.fillRect(bx, ly, twLabel, 19);
                octx.fillStyle = "#FFFFFF";
                octx.fillText(tag, bx + 6, ly + 13);
              }
            }
            octx.restore();
          } catch {
            // Skip dropped frame silently
          } finally {
            busyRef.current = false;
          }
        },
        "image/jpeg",
        0.65
      );
    }, 400);

    return () => {
      clearInterval(timer);
      busyRef.current = false;
    };
  }, [active, zone]);

  const camStatus = latest?.camera_status || "NORMAL";
  const motionPct = latest?.motion_pct ?? 0;
  const motionLevel = latest?.motion_level ?? "CALM";
  const activeAnomalies = latest?.anomalies || [];

  return (
    <div className="space-y-5 animate-p360-enter">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-[30px] font-extrabold tracking-[-0.035em] text-[#0F172A] leading-tight">
            CCTV Video Monitor
          </h1>
          <p className="text-[13.5px] font-medium text-[#64748B] mt-0.5">
            Real-time OpenCV detection: subjects, motion heatmap, close huddles/scuffles, crowd gathering, camera tampering &amp; dwell time.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={zone}
            onChange={(e) => setZone(e.target.value)}
            disabled={active}
            className="h-10 px-3 bg-white border border-[#CBD5E1] rounded-lg text-[13px] font-medium text-[#0F172A] disabled:opacity-50"
          >
            {CAMERA_ZONES.map((z) => (
              <option key={z} value={z}>
                {z}
              </option>
            ))}
          </select>

          {!active ? (
            <button
              type="button"
              onClick={startCamera}
              className="h-10 px-4 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-bold rounded-lg inline-flex items-center gap-2 shadow-sm cursor-pointer transition"
            >
              <Video className="w-4 h-4" /> Start Camera
            </button>
          ) : (
            <button
              type="button"
              onClick={stopCamera}
              className="h-10 px-4 bg-[#DC2626] hover:bg-[#B91C1C] text-white text-[13px] font-bold rounded-lg inline-flex items-center gap-2 shadow-sm cursor-pointer transition"
            >
              <VideoOff className="w-4 h-4" /> Stop Camera
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="p-3 bg-[#FEF2F2] border border-[#FECACA] rounded-xl text-[13px] text-[#DC2626] flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" /> {error}
        </div>
      )}

      {/* 4 Live Multi-Color Telemetry KPI Cards */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="relative overflow-hidden rounded-xl border border-[#BFDBFE] bg-gradient-to-br from-[#EFF6FF] via-white to-white px-4 py-3.5 shadow-sm">
          <span aria-hidden="true" className="absolute top-0 left-0 right-0 h-[3px] bg-[#1D4ED8]" />
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#1E40AF]">Subjects</span>
            <Users className="w-4 h-4 text-[#1D4ED8]" />
          </div>
          <div className="font-display text-[32px] font-extrabold text-[#1E3A8A] tabular-nums mt-1 leading-none">
            {latest?.subject_count ?? 0}
          </div>
          <div className="text-[11.5px] font-medium text-[#475569] mt-1.5">
            {(latest?.subject_count ?? 0) >= 3
              ? "Group gathering"
              : (latest?.dwell_seconds ?? 0) > 0
                ? `Dwell: ${latest?.dwell_seconds}s`
                : "Anonymous tracking"}
          </div>
        </div>

        <div
          className={`relative overflow-hidden rounded-xl border px-4 py-3.5 shadow-sm ${
            motionLevel === "HIGH_MOTION"
              ? "border-[#FECACA] bg-gradient-to-br from-[#FEF2F2] via-white to-white"
              : motionLevel === "ACTIVE"
                ? "border-[#FDE68A] bg-gradient-to-br from-[#FFFBEB] via-white to-white"
                : "border-[#A7F3D0] bg-gradient-to-br from-[#ECFDF5] via-white to-white"
          }`}
        >
          <span
            aria-hidden="true"
            className={`absolute top-0 left-0 right-0 h-[3px] ${
              motionLevel === "HIGH_MOTION" ? "bg-[#DC2626]" : motionLevel === "ACTIVE" ? "bg-[#D97706]" : "bg-[#059669]"
            }`}
          />
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#334155]">Motion</span>
            <Activity className="w-4 h-4 text-[#475569]" />
          </div>
          <div
            className={`font-display text-[32px] font-extrabold tabular-nums mt-1 leading-none ${
              motionLevel === "HIGH_MOTION" ? "text-[#B91C1C]" : motionLevel === "ACTIVE" ? "text-[#92400E]" : "text-[#065F46]"
            }`}
          >
            {Math.round(motionPct)}%
          </div>
          <div className="text-[11.5px] font-semibold text-[#475569] mt-1.5">
            {latest?.peak_zone ? `Peak: ${latest.peak_zone}` : motionLevel}
          </div>
        </div>

        <div
          className={`relative overflow-hidden rounded-xl border px-4 py-3.5 shadow-sm ${
            (latest?.proximity_pairs.length ?? 0) > 0
              ? "border-[#FECACA] bg-gradient-to-br from-[#FEF2F2] via-white to-white"
              : "border-[#FDE68A] bg-gradient-to-br from-[#FFFBEB] via-white to-white"
          }`}
        >
          <span
            aria-hidden="true"
            className={`absolute top-0 left-0 right-0 h-[3px] ${
              (latest?.proximity_pairs.length ?? 0) > 0 ? "bg-[#DC2626]" : "bg-[#D97706]"
            }`}
          />
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#92400E]">Close Contact</span>
            <ShieldAlert className="w-4 h-4 text-[#D97706]" />
          </div>
          <div className="font-display text-[32px] font-extrabold text-[#92400E] tabular-nums mt-1 leading-none">
            {latest?.proximity_pairs.length ?? 0}
          </div>
          <div className="text-[11.5px] font-medium text-[#475569] mt-1.5">
            {(latest?.proximity_pairs.length ?? 0) > 0 ? "Huddle / scuffle alert" : "Clear spacing"}
          </div>
        </div>

        <div
          className={`relative overflow-hidden rounded-xl border px-4 py-3.5 shadow-sm ${
            camStatus === "OBSTRUCTED" || camStatus === "BLINDED"
              ? "border-[#FECACA] bg-gradient-to-br from-[#FEF2F2] via-white to-white"
              : camStatus === "LOW_LIGHT"
                ? "border-[#FDE68A] bg-gradient-to-br from-[#FFFBEB] via-white to-white"
                : "border-[#C7D2FE] bg-gradient-to-br from-[#EEF2FF] via-white to-white"
          }`}
        >
          <span
            aria-hidden="true"
            className={`absolute top-0 left-0 right-0 h-[3px] ${
              camStatus === "OBSTRUCTED" || camStatus === "BLINDED" ? "bg-[#DC2626]" : camStatus === "LOW_LIGHT" ? "bg-[#D97706]" : "bg-[#4F46E5]"
            }`}
          />
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#3730A3]">Lens Health</span>
            <ShieldCheck className="w-4 h-4 text-[#4338CA]" />
          </div>
          <div
            className={`font-display text-[22px] font-extrabold mt-2 leading-tight ${
              camStatus === "OBSTRUCTED" || camStatus === "BLINDED" ? "text-[#B91C1C]" : camStatus === "LOW_LIGHT" ? "text-[#92400E]" : "text-[#312E81]"
            }`}
          >
            {camStatus.replace("_", " ")}
          </div>
          <div className="text-[11.5px] font-medium text-[#475569] mt-1">
            {latest ? `Light ${Math.round(latest.brightness)} · Sharp ${Math.round(latest.sharpness)}` : "Tamper monitor ready"}
          </div>
        </div>
      </section>

      {/* Main Split: CCTV Feed + Controls (8) | Active Anomalies + Event Log (4) */}
      <div className="grid lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-8 space-y-3">
          <section className="bg-[#0B1222] border border-[#1E293B] rounded-2xl overflow-hidden relative aspect-video shadow-lg">
            <video
              ref={videoRef}
              autoPlay
              muted
              playsInline
              className={`w-full h-full object-fill ${active ? "opacity-100" : "opacity-0"} transition-opacity`}
            />
            <canvas ref={overlayRef} className="pointer-events-none absolute inset-0 w-full h-full" />

            {!active && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 text-slate-300 px-6 text-center">
                <div className="w-16 h-16 rounded-2xl bg-white/[0.06] border border-white/10 flex items-center justify-center">
                  <Video className="w-8 h-8 text-blue-400" />
                </div>
                <div className="text-[17px] font-bold text-white">{zone} — Standby</div>
                <p className="text-[13px] text-slate-400 max-w-md">
                  Try standing close together, waving/scuffling, having 3+ friends enter frame, or covering the lens with your hand to watch real OpenCV alerts trigger!
                </p>
              </div>
            )}

            {/* Top Overlay */}
            <div className="pointer-events-none absolute top-3.5 left-3.5 right-3.5 flex items-center justify-between gap-2 flex-wrap">
              <span className="inline-flex items-center gap-2 px-3 py-1 rounded-md bg-black/70 backdrop-blur-sm border border-white/15 text-[11.5px] font-mono font-semibold text-white">
                {active && <span className={`w-2 h-2 rounded-full animate-pulse ${recordingClip ? "bg-red-500" : "bg-emerald-400"}`} />}
                {recordingClip ? "REC CLIP · " : active ? "LIVE · " : ""}{zone}
              </span>
              <div className="flex items-center gap-1.5">
                {activeAnomalies.length > 0 && (
                  <span className="px-2.5 py-1 rounded-md bg-[#DC2626] text-white text-[11px] font-bold uppercase animate-pulse">
                    {activeAnomalies[0].title}
                  </span>
                )}
                <span className="px-2.5 py-1 rounded-md bg-black/70 backdrop-blur-sm border border-white/15 text-[11.5px] font-mono text-white tabular-nums">
                  {istClock || "IST"}
                </span>
              </div>
            </div>

            {/* Bottom Policy Overlay */}
            {active && (
              <div className="pointer-events-none absolute bottom-3 left-3.5 right-3.5 flex items-center justify-between gap-2">
                <span className="px-2.5 py-1 rounded-md bg-black/70 backdrop-blur-sm border border-white/15 text-[10.5px] text-slate-200">
                  Anonymous OpenCV · No Face ID · Officer Verification Mandatory
                </span>
              </div>
            )}
          </section>

          {/* Interactive CCTV Control Bar + Motion Sparkline */}
          <div className="bg-white border border-[#E2E8F0] rounded-xl p-3 flex flex-wrap items-center justify-between gap-3 shadow-sm">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowHeatmap((v) => !v)}
                className={`h-8 px-3 rounded-lg border text-[12px] font-bold inline-flex items-center gap-1.5 cursor-pointer transition ${
                  showHeatmap ? "bg-[#FEF2F2] border-[#FECACA] text-[#DC2626]" : "bg-[#F8FAFC] border-[#CBD5E1] text-[#475569]"
                }`}
              >
                <Flame className="w-3.5 h-3.5" /> Heatmap
              </button>
              <button
                type="button"
                onClick={() => setShowBoxes((v) => !v)}
                className={`h-8 px-3 rounded-lg border text-[12px] font-bold inline-flex items-center gap-1.5 cursor-pointer transition ${
                  showBoxes ? "bg-[#EFF6FF] border-[#BFDBFE] text-[#1D4ED8]" : "bg-[#F8FAFC] border-[#CBD5E1] text-[#475569]"
                }`}
              >
                <Eye className="w-3.5 h-3.5" /> Boxes
              </button>
              <button
                type="button"
                onClick={() => setAutoSnap((v) => !v)}
                className={`h-8 px-3 rounded-lg border text-[12px] font-bold inline-flex items-center gap-1.5 cursor-pointer transition ${
                  autoSnap ? "bg-[#ECFDF5] border-[#A7F3D0] text-[#047857]" : "bg-[#F8FAFC] border-[#CBD5E1] text-[#475569]"
                }`}
              >
                <Camera className="w-3.5 h-3.5" /> Auto-Snap
              </button>
              <button
                type="button"
                disabled={!active}
                onClick={() => captureSnapshot()}
                className="h-8 px-3 rounded-lg border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-[#0F172A] text-[12px] font-bold inline-flex items-center gap-1.5 disabled:opacity-45 cursor-pointer"
              >
                <Camera className="w-3.5 h-3.5 text-[#1D4ED8]" /> {snapshotToast || "Snapshot"}
              </button>
              <button
                type="button"
                disabled={!active}
                onClick={toggleRecordClip}
                className={`h-8 px-3 rounded-lg text-[12px] font-bold inline-flex items-center gap-1.5 disabled:opacity-45 cursor-pointer transition ${
                  recordingClip ? "bg-[#DC2626] text-white" : "bg-[#0F172A] hover:bg-[#1E293B] text-white"
                }`}
              >
                {recordingClip ? <Square className="w-3 h-3 fill-white" /> : <Circle className="w-3 h-3 fill-red-400 text-red-400" />}
                {recordingClip ? "Stop & Save Clip" : "Record Clip"}
              </button>
            </div>

            {/* Live Motion Sparkline */}
            <div className="flex items-end gap-[2px] h-7 px-2 py-1 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]" title="Live motion intensity history">
              {motionHistory.map((v, i) => (
                <span
                  key={i}
                  style={{ height: `${Math.max(12, Math.min(100, v))}%` }}
                  className={`w-1.5 rounded-t transition-all ${
                    v >= 42 ? "bg-[#DC2626]" : v >= 15 ? "bg-[#D97706]" : "bg-[#1D4ED8]/60"
                  }`}
                />
              ))}
            </div>
          </div>
        </div>

        {/* Right: Live Event Log */}
        <section className="lg:col-span-4 bg-white border border-[#E2E8F0] rounded-2xl flex flex-col overflow-hidden shadow-sm">
          <div className="px-4 py-3.5 bg-[#F8FAFC] border-b border-[#E2E8F0] flex items-center justify-between">
            <span className="text-[12px] font-bold uppercase tracking-wider text-[#0F172A]">
              Visual Anomaly Log
            </span>
            <span className="font-mono text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#EFF6FF] text-[#1D4ED8] border border-[#BFDBFE] tabular-nums">
              {events.length}
            </span>
          </div>

          <div className="flex-1 divide-y divide-[#F1F5F9] max-h-[520px] overflow-y-auto">
            {events.length === 0 ? (
              <div className="p-8 text-center text-[13px] text-[#64748B] space-y-2">
                <p className="font-semibold text-[#334155]">No anomalies yet</p>
                <p className="text-[12px]">
                  Triggers automatically on: <strong>Motion Spikes</strong>, <strong>Close Huddles / Scuffles</strong>, <strong>3+ Crowd Gathering</strong>, <strong>Lens Covering / Tamper</strong>, and <strong>Loitering</strong>.
                </p>
              </div>
            ) : (
              events.map((ev) => (
                <div key={ev.id} className="p-3.5 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                        ev.level === "HIGH"
                          ? "bg-[#FEF2F2] text-[#DC2626] border border-[#FECACA]"
                          : ev.level === "WARNING"
                            ? "bg-[#FFFBEB] text-[#B45309] border border-[#FDE68A]"
                            : "bg-[#EFF6FF] text-[#1D4ED8] border border-[#BFDBFE]"
                      }`}
                    >
                      {ev.level}
                    </span>
                    <span className="font-mono text-[10.5px] text-[#64748B] tabular-nums">
                      {ev.time}
                    </span>
                  </div>
                  <div className="text-[13px] font-bold text-[#0F172A]">{ev.title}</div>
                  <div className="text-[12px] text-[#475569]">{ev.detail}</div>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
