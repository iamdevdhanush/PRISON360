"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  Bell,
  Camera,
  CheckCircle2,
  ExternalLink,
  Mic,
  MicOff,
  Radio,
  Search,
  Send,
  ShieldCheck,
  Sparkles,
  User,
  Video,
  VideoOff,
  X,
} from "lucide-react";
import { API_BASE, apiFetch, getStoredToken, tunnelHeaders } from "@/lib/api";
import { formatDuration } from "@/lib/format";
import { ContextBadge, PriorityBadge, StatusBadge } from "@/components/Badges";
import { TranscriptLine } from "@/components/TranscriptLine";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/ui/Primitives";
import type { AlertItem, AudioSource, Detection, LiveSession, RecordingDetail, TranscriptSegment } from "@/types";

type StreamState = "DISCONNECTED" | "CONNECTING" | "RECEIVING" | "PROCESSING" | "STOPPED" | "INTERRUPTED";

const CHUNK_INTERVAL_MS = 8000;

export default function LiveMonitoringPage() {
  const [sources, setSources] = useState<AudioSource[]>([]);
  const [selectedSourceId, setSelectedSourceId] = useState("");
  const [prisoners, setPrisoners] = useState<{ id: string; prisoner_code: string; full_name: string }[]>([]);
  const [visitors, setVisitors] = useState<{ id: string; visitor_code: string; full_name: string; relationship_type: string }[]>([]);
  const [prisonerSearch, setPrisonerSearch] = useState("");
  const [selectedPrisonerId, setSelectedPrisonerId] = useState("");
  const [selectedVisitorId, setSelectedVisitorId] = useState("");
  const [promptOpen, setPromptOpen] = useState(false);
  const [chunkSeconds, setChunkSeconds] = useState(15);
  const [cctvEnabled, setCctvEnabled] = useState(true);
  const [cameraZone, setCameraZone] = useState("CAM-01 · Visitor Booth A");
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraNote, setCameraNote] = useState("");
  const [istClock, setIstClock] = useState("");
  const [snapshotToast, setSnapshotToast] = useState("");
  const [visionStats, setVisionStats] = useState<{
    subject_count: number;
    motion_pct: number;
    motion_level: "CALM" | "ACTIVE" | "HIGH_MOTION";
    active_subject: string | null;
  }>({ subject_count: 0, motion_pct: 0, motion_level: "CALM", active_subject: null });
  const overlayCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const visionBusyRef = useRef(false);
  const [asrStatus, setAsrStatus] = useState<{
    provider?: string;
    model_size?: string;
    is_cloud_api?: boolean;
    api_key_configured?: boolean;
    privacy_notice?: string;
  } | null>(null);
  const isSarvam = asrStatus?.provider === "sarvam";
  const engineLabel = isSarvam
    ? `Sarvam AI (${asrStatus?.model_size || "saaras:v4"})`
    : asrStatus?.provider === "faster_whisper"
      ? `Local faster-whisper (${asrStatus?.model_size || "small"})`
      : "Speech-to-Text Engine";
  const [state, setState] = useState<StreamState>("DISCONNECTED");
  const [statusMessage, setStatusMessage] = useState("Ready. Click Connect Mic to begin monitoring.");
  const [session, setSession] = useState<LiveSession | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [audioLevel, setAudioLevel] = useState(0);
  const [chunksProcessed, setChunksProcessed] = useState(0);
  const [error, setError] = useState("");
  const [savedRecording, setSavedRecording] = useState<RecordingDetail | null>(null);
  const [savingRecording, setSavingRecording] = useState(false);
  const [saveStage, setSaveStage] = useState<"idle" | "packaging" | "uploading" | "analyzing">("idle");
  const [saveProgress, setSaveProgress] = useState(0);

  const [segments, setSegments] = useState<Array<{ seg: TranscriptSegment; det: Detection }>>([]);
  const [alerts, setAlerts] = useState<AlertItem[]>([]);
  const [segmentInput, setSegmentInput] = useState("");
  const [investigating, setInvestigating] = useState(false);
  const [aiVerdict, setAiVerdict] = useState<{
    is_suspicious?: boolean;
    overall_category?: string;
    overall_priority?: string;
    executive_summary?: string;
    coded_or_disguised_phrases?: string[];
    cross_turn_links?: string[];
    mitigating_context?: string;
    newly_flagged_count?: number;
  } | null>(null);

  const streamRef = useRef<MediaStream | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const fullRecorderRef = useRef<MediaRecorder | null>(null);
  const fullChunksRef = useRef<Blob[]>([]);
  const chunkTimerRef = useRef<NodeJS.Timeout | null>(null);
  const activeChunkRecorderRef = useRef<MediaRecorder | null>(null);
  const isRunningRef = useRef(false);
  const elapsedRef = useRef(0);
  const transcriptLinesRef = useRef<string[]>([]);
  const sessionRef = useRef<LiveSession | null>(null);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<NodeJS.Timeout | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const langRef = useRef("auto");
  const chunkSecondsRef = useRef(15);

  useEffect(() => {
    chunkSecondsRef.current = chunkSeconds;
  }, [chunkSeconds]);

  useEffect(() => {
    const tick = () => {
      setIstClock(
        new Date().toLocaleTimeString("en-IN", {
          timeZone: "Asia/Kolkata",
          hour12: false,
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        }) + " IST"
      );
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, []);

  function captureSnapshot() {
    const vid = videoRef.current;
    if (!vid || !vid.videoWidth) return;
    const c = document.createElement("canvas");
    c.width = vid.videoWidth;
    c.height = vid.videoHeight;
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(vid, 0, 0, c.width, c.height);
    // Clean forensic watermark bar
    ctx.fillStyle = "rgba(15, 23, 42, 0.78)";
    ctx.fillRect(0, c.height - 38, c.width, 38);
    ctx.fillStyle = "#FFFFFF";
    ctx.font = "600 15px monospace";
    const label = `${cameraZone}  |  ${new Date().toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST  |  ${sessionRef.current?.session_code || "LIVE"}`;
    ctx.fillText(label, 14, c.height - 13);
    const link = document.createElement("a");
    link.href = c.toDataURL("image/png");
    link.download = `cctv_${cameraZone.replace(/[^A-Za-z0-9]+/g, "_")}_${Date.now()}.png`;
    link.click();
    setSnapshotToast("Snapshot saved");
    setTimeout(() => setSnapshotToast(""), 2500);
  }

  useEffect(() => {
    apiFetch<AudioSource[]>("/admin/sources")
      .then((list) => {
        setSources(list);
        if (list.length > 0) setSelectedSourceId(list[0].id);
      })
      .catch(() => setSources([]));

    apiFetch<{ asr?: typeof asrStatus }>("/intelligence/status")
      .then((res) => {
        if (res?.asr) setAsrStatus(res.asr);
      })
      .catch(() => {});

    apiFetch<{ id: string; prisoner_code: string; full_name: string }[]>("/visitor-history/prisoners")
      .then((list) => setPrisoners(Array.isArray(list) ? list : []))
      .catch(() => setPrisoners([]));

    apiFetch<{ id: string; visitor_code: string; full_name: string; relationship_type: string }[]>("/visitors?active_only=true")
      .then((list) => setVisitors(Array.isArray(list) ? list : []))
      .catch(() => setVisitors([]));

    return () => {
      isRunningRef.current = false;
      cleanupStreams();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function drawWaveform() {
    const analyser = analyserRef.current;
    const canvas = canvasRef.current;
    if (!analyser || !canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);

    const render = () => {
      analyser.getByteTimeDomainData(dataArray);
      let sum = 0;
      for (let i = 0; i < bufferLength; i++) {
        const v = (dataArray[i] - 128) / 128;
        sum += v * v;
      }
      setAudioLevel(Math.min(100, Math.round(Math.sqrt(sum / bufferLength) * 240)));

      ctx.fillStyle = "#F8FAFC";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      // Subtle center reference hairline
      ctx.lineWidth = 1;
      ctx.strokeStyle = "#E2E8F0";
      ctx.beginPath();
      ctx.moveTo(0, canvas.height / 2);
      ctx.lineTo(canvas.width, canvas.height / 2);
      ctx.stroke();
      // Crisp live audio waveform in Royal Cobalt
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#1D4ED8";
      ctx.beginPath();
      const sliceWidth = canvas.width / bufferLength;
      let x = 0;
      for (let i = 0; i < bufferLength; i++) {
        const y = ((dataArray[i] / 128.0) * canvas.height) / 2;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
        x += sliceWidth;
      }
      ctx.lineTo(canvas.width, canvas.height / 2);
      ctx.stroke();
      rafRef.current = requestAnimationFrame(render);
    };
    rafRef.current = requestAnimationFrame(render);
  }

  function cleanupStreams() {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    if (timerRef.current) clearInterval(timerRef.current);
    if (chunkTimerRef.current) clearTimeout(chunkTimerRef.current);
    if (activeChunkRecorderRef.current && activeChunkRecorderRef.current.state !== "inactive") {
      try { activeChunkRecorderRef.current.stop(); } catch { /* ignore */ }
    }
    if (fullRecorderRef.current && fullRecorderRef.current.state !== "inactive") {
      try { fullRecorderRef.current.stop(); } catch { /* ignore */ }
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => { });
      audioCtxRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
    if (overlayCanvasRef.current) {
      const ctx = overlayCanvasRef.current.getContext("2d");
      ctx?.clearRect(0, 0, overlayCanvasRef.current.width, overlayCanvasRef.current.height);
    }
    setVisionStats({ subject_count: 0, motion_pct: 0, motion_level: "CALM", active_subject: null });
    setCameraActive(false);
    setAudioLevel(0);
  }

  // Real-time OpenCV face-box + mouth-motion + scene-agitation polling (~2.2 fps, non-blocking)
  useEffect(() => {
    if (!cameraActive || !isRunning || !cctvEnabled) return;
    const grabCanvas = document.createElement("canvas");
    const intervalId = setInterval(() => {
      const vid = videoRef.current;
      const ov = overlayCanvasRef.current;
      if (!vid || !ov || vid.readyState < 2 || !vid.videoWidth || visionBusyRef.current) return;
      visionBusyRef.current = true;
      const tw = 480;
      const th = Math.max(180, Math.round((vid.videoHeight / vid.videoWidth) * tw));
      grabCanvas.width = tw;
      grabCanvas.height = th;
      const gctx = grabCanvas.getContext("2d");
      if (!gctx) {
        visionBusyRef.current = false;
        return;
      }
      gctx.drawImage(vid, 0, 0, tw, th);
      grabCanvas.toBlob(
        async (blob) => {
          try {
            if (!blob) return;
            const form = new FormData();
            form.append("file", blob, "frame.jpg");
            form.append("session_key", sessionRef.current?.id || "live");
            const res = await apiFetch<{
              subject_count: number;
              motion_pct: number;
              motion_level: "CALM" | "ACTIVE" | "HIGH_MOTION";
              subjects: Array<{
                label: string;
                x: number;
                y: number;
                w: number;
                h: number;
                mouth_motion: number;
                mouth_active_est: boolean;
              }>;
            }>("/vision/analyze-frame", { method: "POST", body: form });

            const activeSub = res.subjects.find((s) => s.mouth_active_est)?.label || null;
            setVisionStats({
              subject_count: res.subject_count,
              motion_pct: res.motion_pct,
              motion_level: res.motion_level,
              active_subject: activeSub,
            });

            // Draw crisp bounding boxes matching rendered video dimensions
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

            for (const s of res.subjects) {
              const bx = s.x * rect.width;
              const by = s.y * rect.height;
              const bw = s.w * rect.width;
              const bh = s.h * rect.height;
              const stroke = s.mouth_active_est ? "#10B981" : "#60A5FA";
              octx.strokeStyle = stroke;
              octx.lineWidth = s.mouth_active_est ? 2.5 : 2;
              octx.strokeRect(bx, by, bw, bh);

              const tag = s.mouth_active_est ? `${s.label} · Moving mouth?` : s.label;
              octx.font = "700 11px Inter, system-ui, sans-serif";
              const twLabel = octx.measureText(tag).width + 12;
              const ly = Math.max(0, by - 20);
              octx.fillStyle = s.mouth_active_est ? "rgba(5, 150, 105, 0.92)" : "rgba(15, 23, 42, 0.85)";
              octx.fillRect(bx, ly, twLabel, 18);
              octx.fillStyle = "#FFFFFF";
              octx.fillText(tag, bx + 6, ly + 13);
            }
            octx.restore();
          } catch {
            // Skip dropped frame silently — never disrupt audio stream
          } finally {
            visionBusyRef.current = false;
          }
        },
        "image/jpeg",
        0.65
      );
    }, 450);

    return () => {
      clearInterval(intervalId);
      visionBusyRef.current = false;
    };
  }, [cameraActive, isRunning, cctvEnabled]);

  async function sendChunkToBackend(blob: Blob, liveSessionId: string, startSec: number) {
    if (blob.size < 400 || !isRunningRef.current) return;
    setState("PROCESSING");
    setStatusMessage(
      isSarvam
        ? `Transcribing via ${engineLabel}…`
        : "Transcribing audio locally via Whisper…"
    );
    try {
      const form = new FormData();
      form.append("file", new File([blob], "chunk.webm", { type: blob.type || "audio/webm" }));
      form.append("language", langRef.current);
      form.append("start_time_sec", String(startSec));

      const res = await apiFetch<{
        status: string;
        engine?: string;
        note?: string;
        items: Array<{ seg: TranscriptSegment; det: Detection; alert: AlertItem | null; segment?: TranscriptSegment; detection?: Detection }>;
      }>(`/live/sessions/${liveSessionId}/transcribe-chunk`, {
        method: "POST",
        body: form,
      });

      setChunksProcessed((c) => c + 1);

      if (res.status === "COMPLETED") {
        for (const item of res.items || []) {
          const seg = (item.segment || item.seg) as TranscriptSegment;
          const det = (item.detection || item.det) as Detection;
          if (!seg) continue;
          transcriptLinesRef.current.push(seg.text);
          setSegments((prev) => [{ seg, det }, ...prev]);
          if (item.alert) {
            setAlerts((prev) => [item.alert!, ...prev]);
          }
        }
        if (isRunningRef.current) {
          setState("RECEIVING");
          setStatusMessage(`Listening live (${res.engine || engineLabel}) — native script preserved.`);
        }
      } else if (res.note && isRunningRef.current) {
        setStatusMessage(res.note);
      }
    } catch {
      if (isRunningRef.current) {
        setState("RECEIVING");
        setStatusMessage("Listening live — waiting for next audio chunk…");
      }
    }
  }

  // Records clean self-contained 4-second audio/webm files so PyAV/Whisper decodes every chunk cleanly!
  function recordNextChunk(mediaStream: MediaStream, liveSessionId: string) {
    if (!isRunningRef.current) return;
    const chunkStartSec = elapsedRef.current;
    const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "audio/webm";
    const chunkBlobs: Blob[] = [];
    const rec = new MediaRecorder(mediaStream, { mimeType });
    activeChunkRecorderRef.current = rec;

    rec.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunkBlobs.push(ev.data);
    };
    rec.onstop = () => {
      if (chunkBlobs.length > 0) {
        const blob = new Blob(chunkBlobs, { type: mimeType });
        sendChunkToBackend(blob, liveSessionId, chunkStartSec);
      }
      if (isRunningRef.current) {
        recordNextChunk(mediaStream, liveSessionId);
      }
    };

    rec.start();
    chunkTimerRef.current = setTimeout(() => {
      if (rec.state !== "inactive") rec.stop();
    }, chunkSecondsRef.current * 1000);
  }

  const selectedPrisoner = prisoners.find((p) => p.id === selectedPrisonerId) || null;
  const filteredPrisoners = prisoners.filter((p) => {
    const q = prisonerSearch.trim().toLowerCase();
    if (!q) return true;
    return `${p.prisoner_code} ${p.full_name}`.toLowerCase().includes(q);
  });

  function handleConnectClick() {
    if (!selectedPrisonerId && prisoners.length > 0) {
      setPromptOpen(true);
      return;
    }
    startMonitoring();
  }

  async function startMonitoring(overridePrisonerId?: string) {
    const pid = overridePrisonerId !== undefined ? overridePrisonerId : selectedPrisonerId;
    setPromptOpen(false);
    setError("");
    setSavedRecording(null);
    setState("CONNECTING");
    setStatusMessage(`Connecting microphone and starting ${engineLabel} session…`);
    setSegments([]);
    setAlerts([]);
    setAiVerdict(null);
    setElapsed(0);
    elapsedRef.current = 0;
    transcriptLinesRef.current = [];
    fullChunksRef.current = [];
    setChunksProcessed(0);

    try {
      const liveSession = await apiFetch<LiveSession>("/live/sessions", {
        method: "POST",
        body: JSON.stringify({
          source_id: selectedSourceId || null,
          prisoner_id: pid || null,
          visitor_id: selectedVisitorId || null,
          consent_confirmed: true,
          notes: `${engineLabel} live session (auto).`,
        }),
      });
      setSession(liveSession);
      sessionRef.current = liveSession;

      let mediaStream: MediaStream;
      setCameraNote("");
      if (cctvEnabled) {
        try {
          mediaStream = await navigator.mediaDevices.getUserMedia({
            audio: true,
            video: { width: { ideal: 1280 }, height: { ideal: 720 } },
          });
          setCameraActive(mediaStream.getVideoTracks().length > 0);
          if (videoRef.current && mediaStream.getVideoTracks().length > 0) {
            videoRef.current.srcObject = mediaStream;
            await videoRef.current.play().catch(() => {});
          }
        } catch {
          mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
          setCameraActive(false);
          setCameraNote("Camera unavailable — continuing with live microphone only.");
        }
      } else {
        mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
        setCameraActive(false);
      }
      streamRef.current = mediaStream;
      isRunningRef.current = true;

      // Audio-only stream so MediaRecorder & Sarvam AI receive clean audio/webm (never video bloat)
      const audioOnlyStream = new MediaStream(mediaStream.getAudioTracks());

      // Audio visualizer
      const audioCtx = new AudioContext();
      audioCtxRef.current = audioCtx;
      const sourceNode = audioCtx.createMediaStreamSource(audioOnlyStream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 1024;
      sourceNode.connect(analyser);
      analyserRef.current = analyser;
      drawWaveform();

      // Continuous full-session audio recorder (saved when stopping)
      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "audio/webm";
      const fullRec = new MediaRecorder(audioOnlyStream, { mimeType });
      fullRecorderRef.current = fullRec;
      fullRec.ondataavailable = (ev) => {
        if (ev.data.size > 0) fullChunksRef.current.push(ev.data);
      };
      fullRec.start(1000);

      timerRef.current = setInterval(() => {
        elapsedRef.current += 1;
        setElapsed(elapsedRef.current);
      }, 1000);

      setState("RECEIVING");
      setStatusMessage(
        cctvEnabled && mediaStream.getVideoTracks().length > 0
          ? `CCTV + Mic live (${cameraZone}) — screening audio every ${chunkSecondsRef.current}s.`
          : `Listening live — transcribing every ${chunkSecondsRef.current}s for full sentence context…`
      );
      recordNextChunk(audioOnlyStream, liveSession.id);
    } catch (err) {
      isRunningRef.current = false;
      cleanupStreams();
      setState("DISCONNECTED");
      setError(err instanceof Error ? err.message : "Could not access microphone.");
      setStatusMessage("Disconnected.");
    }
  }

  async function stopMonitoring() {
    isRunningRef.current = false;
    const activeSession = sessionRef.current;
    const lines = [...transcriptLinesRef.current];

    const fullRec = fullRecorderRef.current;
    let finalBlob: Blob | null = null;
    if (fullRec && fullRec.state !== "inactive") {
      finalBlob = await new Promise<Blob>((resolve) => {
        fullRec.onstop = () => {
          resolve(new Blob(fullChunksRef.current, { type: fullRec.mimeType || "audio/webm" }));
        };
        fullRec.stop();
      });
    } else if (fullChunksRef.current.length > 0) {
      finalBlob = new Blob(fullChunksRef.current, { type: "audio/webm" });
    }

    cleanupStreams();
    setState("STOPPED");

    if (activeSession) {
      await apiFetch(`/live/sessions/${activeSession.id}/stop`, { method: "POST" }).catch(() => { });
      if (finalBlob && finalBlob.size >= 100) {
        setSavingRecording(true);
        setSaveStage("packaging");
        setSaveProgress(10);
        setStatusMessage("Packaging audio stream for protected vault storage…");
        try {
          const form = new FormData();
          form.append("file", new File([finalBlob], `${activeSession.session_code}.webm`, { type: finalBlob.type || "audio/webm" }));
          const linkedName = selectedPrisoner ? `${selectedPrisoner.full_name} — ` : "";
          form.append("title", `Live Call — ${linkedName}${activeSession.session_code}`);
          form.append("facility_zone", "Live Monitoring");
          form.append("consent_status", "CONSENTED_LIVE_CAPTURE");
          if (selectedPrisonerId) form.append("prisoner_id", selectedPrisonerId);
          if (selectedVisitorId) form.append("visitor_id", selectedVisitorId);
          form.append("language", langRef.current);
          form.append("run_asr", lines.length === 0 ? "true" : "false");
          if (lines.length > 0) {
            form.append("manual_transcript", lines.join("\n"));
          }

          await new Promise((r) => setTimeout(r, 180));
          setSaveStage("uploading");
          setSaveProgress(18);
          setStatusMessage("Uploading recording to Evidence Vault…");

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
                const pct = Math.min(82, 18 + Math.round((ev.loaded / ev.total) * 64));
                setSaveProgress(pct);
                if (ev.loaded >= ev.total) {
                  setSaveStage("analyzing");
                  setStatusMessage(
                    lines.length === 0
                      ? `Transcribing via ${engineLabel} & hashing SHA-256…`
                      : "Running contextual analysis & computing SHA-256…"
                  );
                }
              }
            };
            xhr.upload.onload = () => {
              setSaveStage("analyzing");
              setSaveProgress(88);
              setStatusMessage(
                lines.length === 0
                  ? `Transcribing via ${engineLabel} & hashing SHA-256…`
                  : "Running contextual analysis & computing SHA-256…"
              );
            };
            xhr.onload = () => {
              if (xhr.status >= 200 && xhr.status < 300) {
                setSaveProgress(100);
                try {
                  resolve(JSON.parse(xhr.responseText));
                } catch {
                  reject(new Error("Invalid response while saving recording."));
                }
              } else {
                try {
                  reject(new Error(JSON.parse(xhr.responseText).detail || "Failed to save recording."));
                } catch {
                  reject(new Error("Failed to save recording."));
                }
              }
            };
            xhr.onerror = () => reject(new Error("Network error while saving recording."));
            xhr.send(form);
          });

          setSavedRecording(created);
          setStatusMessage("Saved! Running Sarvam 105B full-context analysis…");
          setSaveStage("analyzing");
          setSaveProgress(96);
          setInvestigating(true);
          try {
            const inv = await apiFetch<typeof aiVerdict>(
              `/recordings/${created.id}/investigate`,
              { method: "POST" }
            );
            if (inv) {
              setAiVerdict(inv);
              setStatusMessage(
                inv.is_suspicious
                  ? `Analysis complete — flagged ${inv.overall_category?.replace(/_/g, " ")} (${inv.overall_priority})`
                  : "Analysis complete — routine context, no suspicious activity found."
              );
            }
          } catch {
            setStatusMessage("Monitoring stopped and saved to Recorded Audio.");
          } finally {
            setInvestigating(false);
          }
        } catch (err) {
          setError(err instanceof Error ? err.message : "Could not save live recording.");
          setStatusMessage("Recording save failed — please try again.");
        } finally {
          setSavingRecording(false);
          setSaveStage("idle");
        }
      } else {
        setStatusMessage("Monitoring stopped (no audio data captured).");
      }
    } else {
      setStatusMessage("Monitoring stopped.");
    }
  }

  async function submitLiveSegment(e: React.FormEvent) {
    e.preventDefault();
    if (!segmentInput.trim() || !session) return;
    const txt = segmentInput.trim();
    transcriptLinesRef.current.push(txt);
    const res = await apiFetch<{ segment: TranscriptSegment; detection: Detection; alert: AlertItem | null }>(
      `/live/sessions/${session.id}/segment`,
      {
        method: "POST",
        body: JSON.stringify({
          text: txt,
          speaker_label: "Speaker 1",
          start_time_sec: elapsedRef.current,
          end_time_sec: elapsedRef.current + 4,
        }),
      }
    );
    setSegments((prev) => [{ seg: res.segment, det: res.detection }, ...prev]);
    if (res.alert) setAlerts((prev) => [res.alert!, ...prev]);
    setSegmentInput("");
  }

  const isRunning = ["CONNECTING", "RECEIVING", "PROCESSING"].includes(state);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Live Monitoring"
        actions={
          <div className="flex items-center gap-2.5">
            <StatusBadge status={state} />
            <span className="font-mono text-[13px] font-semibold px-2.5 py-1 bg-[#F1F5F9] border border-[#E2E8F0] rounded-lg text-[#0F172A] tabular-nums">
              {formatDuration(elapsed)}
            </span>
            {!isRunning ? (
              <button
                onClick={handleConnectClick}
                className="inline-flex items-center gap-2 px-4 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-semibold rounded-lg transition-colors shadow-sm cursor-pointer"
              >
                {cctvEnabled ? <Video className="w-4 h-4" /> : <Mic className="w-4 h-4" />}
                {cctvEnabled ? "Start CCTV + Mic" : "Connect Mic"}
              </button>
            ) : (
              <button
                onClick={stopMonitoring}
                className="inline-flex items-center gap-2 px-4 py-2 bg-[#DC2626] hover:bg-[#9E1F1F] text-white text-[13px] font-semibold rounded-lg transition-colors shadow-sm"
              >
                <MicOff className="w-4 h-4" /> Stop &amp; Save
              </button>
            )}
          </div>
        }
      />

      {error && (
        <div className="p-3 bg-critical-soft border border-critical/35 rounded-lg text-sm text-critical-dark flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" /> {error}
        </div>
      )}

      {savingRecording && (
        <div
          role="status"
          aria-live="polite"
          className="animate-p360-enter relative overflow-hidden rounded-xl bg-[#0F172A] border border-[#1E293B] text-white p-4 sm:p-5 shadow-[0_14px_34px_-18px_rgba(15,23,42,0.45)]"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="w-10 h-10 rounded-lg bg-[#1E293B] border border-[#334155] flex items-end justify-center gap-[3px] pb-2.5 px-2 shrink-0">
                <span className="w-[3px] h-4 bg-[#3B82F6] rounded-full animate-p360-bar" style={{ animationDelay: "0ms" }} />
                <span className="w-[3px] h-5 bg-[#3B82F6] rounded-full animate-p360-bar" style={{ animationDelay: "140ms" }} />
                <span className="w-[3px] h-3.5 bg-[#3B82F6] rounded-full animate-p360-bar" style={{ animationDelay: "280ms" }} />
                <span className="w-[3px] h-5 bg-[#3B82F6] rounded-full animate-p360-bar" style={{ animationDelay: "180ms" }} />
                <span className="w-[3px] h-3 bg-[#3B82F6] rounded-full animate-p360-bar" style={{ animationDelay: "320ms" }} />
              </div>

              <div className="min-w-0">
                <div className="font-display text-[14px] font-semibold text-white tracking-tight">
                  {saveStage === "packaging"
                    ? "Packaging live audio stream"
                    : saveStage === "uploading"
                      ? "Uploading to Evidence Vault"
                      : "Processing transcript & SHA-256 custody hash"}
                </div>
                <div className="text-[12px] text-[#A3A3A3] mt-0.5 truncate">
                  {statusMessage}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <div className="hidden md:flex items-center gap-2 text-[10.5px] font-mono uppercase tracking-wider">
                <span className={saveStage === "packaging" ? "text-[#3B82F6]" : "text-[#737373]"}>01 Pack</span>
                <span className="text-[#333333]">/</span>
                <span className={saveStage === "uploading" ? "text-[#3B82F6]" : saveStage === "analyzing" ? "text-white" : "text-[#525252]"}>02 Upload</span>
                <span className="text-[#333333]">/</span>
                <span className={saveStage === "analyzing" ? "text-[#3B82F6]" : "text-[#525252]"}>03 Vault</span>
              </div>
              <span className="font-mono text-[13px] font-semibold text-[#3B82F6] tabular-nums">
                {saveProgress}%
              </span>
            </div>
          </div>

          <div className="mt-4 h-[3px] w-full bg-[#1C1C1C] rounded-full overflow-hidden relative">
            <div
              style={{ width: `${Math.max(8, saveProgress)}%` }}
              className="h-full bg-[#3B82F6] rounded-full transition-[width] duration-300 ease-out relative overflow-hidden"
            >
              <span className="absolute inset-0 w-1/2 bg-gradient-to-r from-transparent via-white/50 to-transparent animate-p360-shimmer" />
            </div>
          </div>
        </div>
      )}

      {savedRecording && !savingRecording && (
        <div className="animate-p360-enter p-4 bg-success-soft border border-success/35 rounded-md text-[13px] text-success-dark flex items-center justify-between gap-3 flex-wrap shadow-[0_1px_2px_rgba(0,0,0,0.04)]">
          <span className="flex items-center gap-2.5">
            <CheckCircle2 className="w-5 h-5 shrink-0 text-success animate-p360-check" />
            <span>
              Saved &amp; SHA-256 verified as{" "}
              <strong className="font-mono text-[#0F172A]">{savedRecording.reference_code}</strong>{" "}
              <span className="text-success-dark/85">
                ({savedRecording.segment_count} segment{savedRecording.segment_count !== 1 ? "s" : ""},{" "}
                {savedRecording.detection_count} flag{savedRecording.detection_count !== 1 ? "s" : ""})
              </span>
            </span>
          </span>
          <Link
            href={`/recordings/${savedRecording.id}`}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[12px] font-semibold rounded-lg transition-colors"
          >
            Open Recording <ExternalLink className="w-3.5 h-3.5" />
          </Link>
        </div>
      )}

      {/* Clean Horizontal Control-Room Setup Strip */}
      <section className="bg-white border border-[#E2E8F0] rounded-xl p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3.5 items-end">
          <div className="md:col-span-5 space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label className="text-[11.5px] font-bold uppercase tracking-wider text-[#475569] flex items-center gap-1.5">
                <User className="w-3.5 h-3.5" /> Prisoner Profile
              </label>
              {selectedPrisoner && (
                <Link
                  href={`/prisoners/${selectedPrisoner.id}/360`}
                  className="text-[11.5px] font-bold text-[#1D4ED8] hover:underline"
                >
                  Open 360° ↗
                </Link>
              )}
            </div>
            <div className="flex items-center gap-2">
              <div className="relative w-32 shrink-0 hidden sm:block">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[#94A3B8]" />
                <input
                  value={prisonerSearch}
                  onChange={(e) => setPrisonerSearch(e.target.value)}
                  disabled={isRunning}
                  placeholder="ID / name"
                  className="w-full h-10 pl-8 pr-2.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg text-[13px] text-[#0F172A] focus:bg-white focus:outline-none focus:border-[#1D4ED8] disabled:opacity-50"
                />
              </div>
              <select
                value={selectedPrisonerId}
                onChange={(e) => setSelectedPrisonerId(e.target.value)}
                disabled={isRunning}
                className="flex-1 min-w-0 h-10 px-3 bg-[#F8FAFC] border border-[#CBD5E1] rounded-lg text-[13px] font-medium text-[#0F172A] focus:bg-white focus:outline-none focus:border-[#1D4ED8] disabled:opacity-50"
              >
                <option value="">Unlinked (Zone Monitor)</option>
                {filteredPrisoners.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.prisoner_code} · {p.full_name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="md:col-span-3 space-y-1">
            <label className="block text-[11.5px] font-bold uppercase tracking-wider text-[#475569]">
              Visitor (Optional)
            </label>
            <select
              value={selectedVisitorId}
              onChange={(e) => setSelectedVisitorId(e.target.value)}
              disabled={isRunning}
              className="w-full h-10 px-3 bg-[#F8FAFC] border border-[#CBD5E1] rounded-lg text-[13px] font-medium text-[#0F172A] focus:bg-white focus:outline-none focus:border-[#1D4ED8] disabled:opacity-50"
            >
              <option value="">Optional visitor</option>
              {visitors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.full_name} ({v.relationship_type})
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2 space-y-1">
            <label className="block text-[11.5px] font-bold uppercase tracking-wider text-[#475569]">
              Camera Zone
            </label>
            <select
              value={cameraZone}
              onChange={(e) => setCameraZone(e.target.value)}
              disabled={isRunning || !cctvEnabled}
              className="w-full h-10 px-2.5 bg-[#F8FAFC] border border-[#CBD5E1] rounded-lg text-[12.5px] font-medium text-[#0F172A] focus:bg-white focus:outline-none focus:border-[#1D4ED8] disabled:opacity-50"
            >
              <option value="CAM-01 · Visitor Booth A">CAM-01 · Booth A</option>
              <option value="CAM-02 · Block B Corridor">CAM-02 · Corridor B</option>
              <option value="CAM-03 · Intake Hall">CAM-03 · Intake Hall</option>
              <option value="CAM-04 · Legal Wing">CAM-04 · Legal Wing</option>
            </select>
          </div>

          <div className="md:col-span-2 space-y-1">
            <label className="block text-[11.5px] font-bold uppercase tracking-wider text-[#475569]">
              Sensor Mode
            </label>
            <button
              type="button"
              disabled={isRunning}
              onClick={() => setCctvEnabled((v) => !v)}
              className={`w-full h-10 px-3 rounded-lg border text-[12.5px] font-bold inline-flex items-center justify-center gap-1.5 transition cursor-pointer disabled:opacity-50 ${
                cctvEnabled
                  ? "bg-[#EFF6FF] border-[#BFDBFE] text-[#1D4ED8]"
                  : "bg-[#F8FAFC] border-[#CBD5E1] text-[#475569]"
              }`}
            >
              {cctvEnabled ? <Video className="w-4 h-4" /> : <VideoOff className="w-4 h-4" />}
              {cctvEnabled ? "CCTV + Mic" : "Audio Only"}
            </button>
          </div>
        </div>
        {(selectedPrisoner || session) && (
          <div className="mt-2.5 pt-2.5 border-t border-[#F1F5F9] flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
            {selectedPrisoner ? (
              <span className="inline-flex items-center gap-1.5 text-[#047857] font-medium">
                <CheckCircle2 className="w-3.5 h-3.5" />
                Auto-saves audio, transcript &amp; alerts to {selectedPrisoner.prisoner_code}
              </span>
            ) : (
              <span className="text-[#64748B]">Languages and suspicious context detected automatically via {engineLabel}.</span>
            )}
            {session && (
              <span className="font-mono text-[#64748B] tabular-nums">
                Session <span className="text-[#0F172A] font-medium">{session.session_code}</span> · {chunksProcessed} chunks transcribed
              </span>
            )}
          </div>
        )}
      </section>

      {/* Balanced 2-Column Monitoring Workspace (8 / 4) */}
      <div className="grid lg:grid-cols-12 gap-5 items-stretch">
        {/* LEFT: Live CCTV Camera Feed + Waveform & Transcript */}
        <section className="lg:col-span-8 bg-white border border-[#E2E8F0] rounded-xl flex flex-col overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          {cctvEnabled && (
            <div className="relative bg-[#0B1222] aspect-video max-h-[380px] w-full overflow-hidden border-b border-[#1E293B]">
              <video
                ref={videoRef}
                autoPlay
                muted
                playsInline
                className={`w-full h-full object-fill ${cameraActive ? "opacity-100" : "opacity-0"} transition-opacity duration-300`}
              />
              <canvas
                ref={overlayCanvasRef}
                className="pointer-events-none absolute inset-0 w-full h-full"
              />
              {!cameraActive && (
                <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-slate-400 px-4 text-center">
                  <div className="w-12 h-12 rounded-2xl bg-white/[0.06] border border-white/10 flex items-center justify-center">
                    <Video className="w-6 h-6 text-blue-400" />
                  </div>
                  <div className="text-[13px] font-bold text-slate-200">
                    {cameraZone} — Standby
                  </div>
                  <div className="text-[11.5px] text-slate-400 max-w-sm">
                    {cameraNote || "Click Start CCTV + Mic to activate fixed camera feed & ambient microphone monitoring."}
                  </div>
                </div>
              )}

              {/* Top CCTV Overlay */}
              <div className="pointer-events-none absolute top-3 left-3 right-3 flex flex-wrap items-center justify-between gap-2">
                <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-md bg-black/70 backdrop-blur-sm border border-white/15 text-[11px] font-mono font-semibold text-white">
                  {cameraActive && isRunning && (
                    <span className="w-2 h-2 rounded-full bg-[#EF4444] animate-pulse" />
                  )}
                  <span>{cameraActive && isRunning ? "REC · " : ""}{cameraZone}</span>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {cameraActive && (
                    <span
                      className={`px-2 py-1 rounded-md backdrop-blur-sm border text-[10.5px] font-bold font-mono tabular-nums ${
                        visionStats.motion_level === "HIGH_MOTION"
                          ? "bg-[#DC2626]/90 border-red-300/60 text-white animate-pulse"
                          : visionStats.motion_level === "ACTIVE"
                            ? "bg-[#D97706]/90 border-amber-200/60 text-white"
                            : "bg-black/70 border-emerald-400/40 text-emerald-300"
                      }`}
                    >
                      Motion {Math.round(visionStats.motion_pct)}% ·{" "}
                      {visionStats.motion_level === "HIGH_MOTION"
                        ? "HIGH ACTIVITY"
                        : visionStats.motion_level === "ACTIVE"
                          ? "ACTIVE"
                          : "CALM"}
                    </span>
                  )}
                  <span className="px-2 py-1 rounded-md bg-black/70 backdrop-blur-sm border border-white/15 text-[11px] font-mono text-white tabular-nums">
                    {istClock || "IST"}
                  </span>
                </div>
              </div>

              {/* Bottom Controls & Honest Vision Telemetry Overlay */}
              {cameraActive && (
                <div className="absolute bottom-3 left-3 right-3 flex flex-wrap items-center justify-between gap-2">
                  <div className="inline-flex items-center gap-2 px-2.5 py-1 rounded-md bg-black/70 backdrop-blur-sm border border-white/15 text-[10.5px] font-medium text-slate-100">
                    <span className="font-bold text-blue-300 tabular-nums">
                      {visionStats.subject_count} Subject{visionStats.subject_count !== 1 ? "s" : ""}
                    </span>
                    {visionStats.active_subject && (
                      <>
                        <span className="text-white/30">·</span>
                        <span className="text-emerald-300 font-semibold">
                          {visionStats.active_subject} moving mouth (est.)
                        </span>
                      </>
                    )}
                    <span className="text-white/30 hidden sm:inline">·</span>
                    <span className="text-slate-300 hidden sm:inline">
                      OpenCV Anonymous · Verify Audio
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={captureSnapshot}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white/95 hover:bg-white text-[#0F172A] text-[11.5px] font-bold shadow-md transition cursor-pointer"
                  >
                    <Camera className="w-3.5 h-3.5 text-[#1D4ED8]" />
                    {snapshotToast || "Capture Snapshot"}
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="p-4 border-b border-[#E2E8F0] space-y-2.5 bg-[#F8FAFC]">
            <div className="relative rounded-lg overflow-hidden border border-[#E2E8F0] bg-[#F8FAFC]">
              <canvas ref={canvasRef} width={760} height={84} className="w-full h-[84px] block bg-[#F8FAFC]" />
              {!isRunning && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center gap-2">
                  <Mic className="w-3.5 h-3.5 text-[#94A3B8]" />
                  <span className="text-[11px] font-mono uppercase tracking-[0.14em] text-[#64748B]">
                    Microphone Standby
                  </span>
                </div>
              )}
              {isRunning && (
                <div className="pointer-events-none absolute top-2 left-2.5 flex items-center gap-1.5 bg-white/90 border border-[#FECACA] px-2 py-0.5 rounded-full">
                  <span className="w-2 h-2 rounded-full bg-[#DC2626] animate-pulse" />
                  <span className="text-[10px] font-mono font-semibold uppercase tracking-[0.12em] text-[#DC2626]">LIVE</span>
                </div>
              )}
            </div>
            <div className="flex items-center justify-between gap-3 pt-0.5 text-[11.5px] leading-normal text-[#64748B]">
              <span className="flex items-center gap-1.5 truncate">
                <Radio className={`w-3.5 h-3.5 shrink-0 ${isRunning ? "text-[#059669]" : "text-[#94A3B8]"}`} />
                <span className="truncate">{statusMessage}</span>
              </span>
              <span className={`tabular-nums shrink-0 font-mono font-semibold px-2 py-0.5 rounded-md text-[10.5px] ${isRunning ? "bg-[#ECFDF5] text-[#047857] border border-[#A7F3D0]" : "bg-white border border-[#E2E8F0] text-[#64748B]"}`}>
                LVL {audioLevel}%
              </span>
            </div>
          </div>

          {session && (
            <form onSubmit={submitLiveSegment} className="p-3 border-b border-[#E2E8F0] bg-[#F8FAFC]/70 flex gap-2">
              <input
                value={segmentInput}
                onChange={(e) => setSegmentInput(e.target.value)}
                placeholder="Or type a spoken line to analyse immediately…"
                className="flex-1 h-9 px-3 bg-white border border-[#CBD5E1] rounded-lg text-[13px] focus:outline-none focus:border-[#1D4ED8]"
              />
              <button type="submit" className="h-9 px-3.5 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[12px] font-semibold rounded-lg inline-flex items-center gap-1.5 transition-colors">
                <Send className="w-3.5 h-3.5" /> Analyse
              </button>
            </form>
          )}

          <div className="flex-1 divide-y divide-[#F1F5F9] min-h-[320px] max-h-[540px] overflow-y-auto">
            {segments.length === 0 ? (
              <EmptyState
                icon={ShieldCheck}
                title={isRunning ? "Listening live" : "No live transcript"}
                description={`Speech is transcribed and screened automatically every ${chunkSeconds}s via ${engineLabel}.`}
              />
            ) : (
              segments.map(({ seg, det }) => (
                <TranscriptLine
                  key={seg.id}
                  speakerLabel={seg.speaker_label}
                  text={seg.text}
                  startSec={seg.start_time_sec}
                  endSec={seg.end_time_sec}
                  languageLabel={seg.language_label}
                  isFlagged={seg.is_flagged && det.category_code !== "ROUTINE"}
                  priority={det.priority}
                  categoryName={det.category_name}
                  contextLabel={det.context_classification}
                  explanation={det.explanation}
                  matchedSignals={det.matched_signals}
                  asrConfidence={seg.asr_confidence}
                  riskConfidence={det.confidence}
                  textMode={seg.text_mode}
                />
              ))
            )}
          </div>
        </section>

        {/* RIGHT: AI Review Flags */}
        <section className="lg:col-span-4 bg-white border border-[#E2E8F0] rounded-xl flex flex-col overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="px-4 py-3 bg-[#F8FAFC] border-b border-[#E2E8F0] text-[11px] font-bold uppercase tracking-wider flex items-center justify-between">
            <span className="flex items-center gap-2 text-[#0F172A]">
              <Bell className={`w-3.5 h-3.5 ${alerts.length > 0 ? "text-[#DC2626]" : "text-[#1D4ED8]"}`} />
              AI Review Flags
            </span>
            <span className={`font-mono text-[10.5px] px-2 py-0.5 rounded-full tabular-nums font-semibold ${alerts.length > 0 ? "bg-[#FEF2F2] text-[#DC2626] border border-[#FECACA]" : "bg-[#EFF6FF] text-[#1D4ED8] border border-[#BFDBFE]"}`}>
              {alerts.length}
            </span>
          </div>
          {/* Live / Post-Call Sarvam 105B Full-Context Verdict Card */}
          {(investigating || aiVerdict) && (
            <div className="p-4 border-b border-[#E2E8F0] bg-gradient-to-br from-[#0F172A] to-[#1E293B] text-white space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-blue-300">
                  <Sparkles className={`w-3.5 h-3.5 ${investigating ? "animate-spin" : ""}`} />
                  Sarvam 105B Context Verdict
                </span>
                {aiVerdict && !investigating && (
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10.5px] font-bold uppercase ${
                      aiVerdict.is_suspicious
                        ? aiVerdict.overall_priority === "CRITICAL" || aiVerdict.overall_priority === "HIGH"
                          ? "bg-[#DC2626] text-white"
                          : "bg-[#D97706] text-white"
                        : "bg-[#059669] text-white"
                    }`}
                  >
                    {aiVerdict.is_suspicious
                      ? `${(aiVerdict.overall_category || "SUSPICIOUS").replace(/_/g, " ")} · ${aiVerdict.overall_priority || "MEDIUM"}`
                      : "ROUTINE · CLEAN"}
                  </span>
                )}
              </div>
              {investigating ? (
                <p className="text-[12px] text-slate-300">
                  Analyzing all speaker turns for code words, veiled plans &amp; cross-turn clues…
                </p>
              ) : aiVerdict ? (
                <div className="space-y-2 text-[12px]">
                  <p className="text-slate-100 leading-relaxed">{aiVerdict.executive_summary}</p>
                  {aiVerdict.coded_or_disguised_phrases && aiVerdict.coded_or_disguised_phrases.length > 0 && (
                    <div className="space-y-1 pt-1">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-amber-300">
                        Coded / Veiled Phrases Detected
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {aiVerdict.coded_or_disguised_phrases.slice(0, 4).map((p, i) => (
                          <span
                            key={i}
                            className="px-2 py-0.5 rounded bg-amber-500/20 border border-amber-400/40 text-amber-100 text-[11px]"
                          >
                            “{p}”
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                  {savedRecording && (
                    <Link
                      href={`/recordings/${savedRecording.id}`}
                      className="inline-flex items-center gap-1 pt-1 text-[11.5px] font-semibold text-blue-300 hover:text-blue-200 hover:underline"
                    >
                      Open Full Evidence Report <ExternalLink className="w-3 h-3" />
                    </Link>
                  )}
                </div>
              ) : null}
            </div>
          )}

          <div className="flex-1 divide-y divide-[#F1F5F9] min-h-[320px] max-h-[540px] overflow-y-auto">
            {segments.length > 0 && !isRunning && !investigating && (
              <div className="px-4 py-2.5 bg-[#EFF6FF]/60 border-b border-[#BFDBFE] flex items-center justify-between gap-2">
                <span className="text-[11.5px] font-medium text-[#1E3A8A]">
                  Analyze all {segments.length} turns together for coded talk
                </span>
                <button
                  type="button"
                  onClick={async () => {
                    if (savedRecording) {
                      setInvestigating(true);
                      try {
                        const inv = await apiFetch<typeof aiVerdict>(
                          `/recordings/${savedRecording.id}/investigate`,
                          { method: "POST" }
                        );
                        if (inv) setAiVerdict(inv);
                      } finally {
                        setInvestigating(false);
                      }
                    } else {
                      const ordered = [...segments].reverse().map(({ seg }) => ({
                        speaker_label: seg.speaker_label,
                        text: seg.text,
                        start_time_sec: seg.start_time_sec,
                      }));
                      setInvestigating(true);
                      try {
                        const inv = await apiFetch<typeof aiVerdict>(
                          "/intelligence/investigate",
                          {
                            method: "POST",
                            body: JSON.stringify({ segments: ordered }),
                          }
                        );
                        if (inv) setAiVerdict(inv);
                      } finally {
                        setInvestigating(false);
                      }
                    }
                  }}
                  className="px-2.5 py-1 rounded-md bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <Sparkles className="w-3 h-3" /> Check Context
                </button>
              </div>
            )}
            {alerts.length === 0 && !aiVerdict ? (
              <EmptyState
                icon={Bell}
                title="No flags yet"
                description="Suspicious moments appear here automatically after each chunk is analysed."
              />
            ) : (
              alerts.map((a) => (
                <div key={a.id} className="p-4 space-y-1.5 hover:bg-[#F8FAFC] transition-colors">
                  <div className="flex items-center justify-between gap-2">
                    <PriorityBadge priority={a.priority} />
                    <span className="font-mono text-[10.5px] text-[#64748B] tabular-nums">{formatDuration(a.timestamp_sec)}</span>
                  </div>
                  <div className="text-[12.5px] font-semibold text-[#0F172A]">{a.summary}</div>
                  <p className="text-[12px] text-[#475569] line-clamp-2">“{a.excerpt}”</p>
                  <Link href="/alerts" className="inline-block text-[11.5px] text-[#1D4ED8] font-medium hover:underline pt-0.5">
                    Review in Alerts →
                  </Link>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
      {/* Optional Prisoner Profile Link Prompt Modal */}
      {promptOpen && (
        <div className="fixed inset-0 !m-0 z-50 flex items-center justify-center bg-[#0F172A]/45 backdrop-blur-[2px] p-4">
          <div className="w-full max-w-md bg-white rounded-2xl border border-[#E2E8F0] shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-[#E2E8F0] flex items-center justify-between">
              <div>
                <h2 className="text-[15.5px] font-semibold text-[#0F172A]">Link Prisoner Profile</h2>
                <p className="text-[12px] text-[#64748B]">Save this call and its evidence directly to a prisoner record.</p>
              </div>
              <button
                type="button"
                onClick={() => setPromptOpen(false)}
                className="p-1.5 text-[#64748B] hover:text-[#0F172A] rounded-lg cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3.5">
              <div>
                <label className="block text-[11.5px] font-medium text-[#475569] mb-1">Prisoner ID / Name</label>
                <select
                  value={selectedPrisonerId}
                  onChange={(e) => setSelectedPrisonerId(e.target.value)}
                  className="w-full h-10 px-3 bg-white border border-[#CBD5E1] rounded-lg text-[13px] focus:outline-none focus:border-[#1D4ED8]"
                >
                  <option value="">— Select prisoner —</option>
                  {prisoners.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.prisoner_code} · {p.full_name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11.5px] font-medium text-[#475569] mb-1">Visitor (Optional)</label>
                <select
                  value={selectedVisitorId}
                  onChange={(e) => setSelectedVisitorId(e.target.value)}
                  className="w-full h-10 px-3 bg-white border border-[#CBD5E1] rounded-lg text-[13px] focus:outline-none focus:border-[#1D4ED8]"
                >
                  <option value="">— Optional visitor —</option>
                  {visitors.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.full_name} ({v.relationship_type})
                    </option>
                  ))}
                </select>
              </div>

              <div className="pt-2 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => startMonitoring("")}
                  className="h-9 px-3.5 bg-white border border-[#CBD5E1] hover:bg-[#F8FAFC] text-[#334155] text-[12.5px] font-medium rounded-lg cursor-pointer"
                >
                  Continue Unlinked
                </button>
                <button
                  type="button"
                  disabled={!selectedPrisonerId}
                  onClick={() => startMonitoring(selectedPrisonerId)}
                  className="h-9 px-4 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[12.5px] font-semibold rounded-lg disabled:opacity-45 cursor-pointer"
                >
                  Link &amp; Start Mic
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
