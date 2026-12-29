"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  AlertCircle,
  Bell,
  CheckCircle2,
  ExternalLink,
  Mic,
  MicOff,
  Radio,
  Send,
  ShieldCheck,
} from "lucide-react";
import { API_BASE, apiFetch, getStoredToken } from "@/lib/api";
import { formatDuration } from "@/lib/format";
import { ContextBadge, PriorityBadge, StatusBadge } from "@/components/Badges";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/ui/Primitives";
import type { AlertItem, AudioSource, Detection, LiveSession, RecordingDetail, TranscriptSegment } from "@/types";

type StreamState = "DISCONNECTED" | "CONNECTING" | "RECEIVING" | "PROCESSING" | "STOPPED" | "INTERRUPTED";

const CHUNK_INTERVAL_MS = 8000;

export default function LiveMonitoringPage() {
  const [sources, setSources] = useState<AudioSource[]>([]);
  const [selectedSourceId, setSelectedSourceId] = useState("");
  const [consentConfirmed, setConsentConfirmed] = useState(false);
  const [speechLang, setSpeechLang] = useState("auto");
  const [chunkSeconds, setChunkSeconds] = useState(15);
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
  const [statusMessage, setStatusMessage] = useState("No live audio source connected. Confirm consent and click Connect Mic.");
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

  const streamRef = useRef<MediaStream | null>(null);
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
    langRef.current = speechLang;
  }, [speechLang]);

  useEffect(() => {
    chunkSecondsRef.current = chunkSeconds;
  }, [chunkSeconds]);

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

      ctx.fillStyle = "#080808";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      // Subtle center reference hairline
      ctx.lineWidth = 1;
      ctx.strokeStyle = "rgba(212, 168, 67, 0.22)";
      ctx.beginPath();
      ctx.moveTo(0, canvas.height / 2);
      ctx.lineTo(canvas.width, canvas.height / 2);
      ctx.stroke();
      // Crisp live audio waveform in muted brass
      ctx.lineWidth = 2;
      ctx.strokeStyle = "#D4A843";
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
    setAudioLevel(0);
  }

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

  async function startMonitoring() {
    setError("");
    setSavedRecording(null);
    if (!consentConfirmed) {
      setError("Confirm authorised/consented capture before connecting.");
      return;
    }
    setState("CONNECTING");
    setStatusMessage(`Connecting microphone and starting ${engineLabel} session…`);
    setSegments([]);
    setAlerts([]);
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
          consent_confirmed: true,
          notes: `${engineLabel} live session (${speechLang}).`,
        }),
      });
      setSession(liveSession);
      sessionRef.current = liveSession;

      const mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = mediaStream;
      isRunningRef.current = true;

      // Audio visualizer
      const audioCtx = new AudioContext();
      audioCtxRef.current = audioCtx;
      const sourceNode = audioCtx.createMediaStreamSource(mediaStream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 1024;
      sourceNode.connect(analyser);
      analyserRef.current = analyser;
      drawWaveform();

      // Continuous full-session recorder (saved when stopping)
      const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus") ? "audio/webm;codecs=opus" : "audio/webm";
      const fullRec = new MediaRecorder(mediaStream, { mimeType });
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
      setStatusMessage(`Listening live — transcribing every ${chunkSecondsRef.current}s for full sentence context…`);
      recordNextChunk(mediaStream, liveSession.id);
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
          form.append("title", `Live Session ${activeSession.session_code}`);
          form.append("facility_zone", "Live Monitoring");
          form.append("consent_status", "CONSENTED_LIVE_CAPTURE");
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
          setStatusMessage("Monitoring stopped and saved to Recorded Audio.");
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
            <span className="font-mono text-[13px] font-semibold px-2.5 py-1 bg-[#F5F5F3] border border-[#E0E0DA] rounded-sm text-[#0A0A0A] tabular-nums">
              {formatDuration(elapsed)}
            </span>
            {!isRunning ? (
              <button
                onClick={startMonitoring}
                className="inline-flex items-center gap-2 px-4 py-2 bg-[#0A0A0A] hover:bg-[#1F1F1F] text-white text-[13px] font-semibold rounded-sm transition-colors shadow-sm"
              >
                <Mic className="w-4 h-4 text-[#D4A843]" /> Connect Mic
              </button>
            ) : (
              <button
                onClick={stopMonitoring}
                className="inline-flex items-center gap-2 px-4 py-2 bg-[#C62828] hover:bg-[#9E1F1F] text-white text-[13px] font-semibold rounded-sm transition-colors shadow-sm"
              >
                <MicOff className="w-4 h-4" /> Stop &amp; Save
              </button>
            )}
          </div>
        }
      />

      {isSarvam && (
        <div className="px-3.5 py-2.5 bg-[#FFF9EB] border border-[#E8CFA0] border-l-2 border-l-[#D4A843] rounded-sm text-[12px] text-[#5C3D0E] flex items-center gap-2.5">
          <AlertCircle className="w-4 h-4 text-[#B7791F] shrink-0" />
          <span>
            <strong className="text-[#3D2808]">Cloud API Active ({engineLabel})</strong> — Consented demo mode only. Audio chunks are sent to Sarvam AI API for native-script transcription (no English translation).
          </span>
        </div>
      )}

      {error && (
        <div className="p-3 bg-critical-soft border border-critical/35 rounded-sm text-sm text-critical-dark flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" /> {error}
        </div>
      )}

      {savingRecording && (
        <div
          role="status"
          aria-live="polite"
          className="animate-p360-enter relative overflow-hidden rounded-md bg-[#000000] border border-[#262626] text-white p-4 sm:p-5 shadow-[0_14px_34px_-18px_rgba(0,0,0,0.65)]"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="flex items-center gap-3.5 min-w-0">
              <div className="w-10 h-10 rounded-sm bg-[#141414] border border-[#2B2B2B] flex items-end justify-center gap-[3px] pb-2.5 px-2 shrink-0">
                <span className="w-[3px] h-4 bg-[#D4A843] rounded-full animate-p360-bar" style={{ animationDelay: "0ms" }} />
                <span className="w-[3px] h-5 bg-[#D4A843] rounded-full animate-p360-bar" style={{ animationDelay: "140ms" }} />
                <span className="w-[3px] h-3.5 bg-[#D4A843] rounded-full animate-p360-bar" style={{ animationDelay: "280ms" }} />
                <span className="w-[3px] h-5 bg-[#D4A843] rounded-full animate-p360-bar" style={{ animationDelay: "180ms" }} />
                <span className="w-[3px] h-3 bg-[#D4A843] rounded-full animate-p360-bar" style={{ animationDelay: "320ms" }} />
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
                <span className={saveStage === "packaging" ? "text-[#D4A843]" : "text-[#737373]"}>01 Pack</span>
                <span className="text-[#333333]">/</span>
                <span className={saveStage === "uploading" ? "text-[#D4A843]" : saveStage === "analyzing" ? "text-white" : "text-[#525252]"}>02 Upload</span>
                <span className="text-[#333333]">/</span>
                <span className={saveStage === "analyzing" ? "text-[#D4A843]" : "text-[#525252]"}>03 Vault</span>
              </div>
              <span className="font-mono text-[13px] font-semibold text-[#D4A843] tabular-nums">
                {saveProgress}%
              </span>
            </div>
          </div>

          <div className="mt-4 h-[3px] w-full bg-[#1C1C1C] rounded-full overflow-hidden relative">
            <div
              style={{ width: `${Math.max(8, saveProgress)}%` }}
              className="h-full bg-[#D4A843] rounded-full transition-[width] duration-300 ease-out relative overflow-hidden"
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
              <strong className="font-mono text-[#0A0A0A]">{savedRecording.reference_code}</strong>{" "}
              <span className="text-success-dark/85">
                ({savedRecording.segment_count} segment{savedRecording.segment_count !== 1 ? "s" : ""},{" "}
                {savedRecording.detection_count} flag{savedRecording.detection_count !== 1 ? "s" : ""})
              </span>
            </span>
          </span>
          <Link
            href={`/recordings?id=${savedRecording.id}`}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#0A0A0A] hover:bg-[#262626] text-white text-[12px] font-semibold rounded-sm transition-colors"
          >
            Open Recording <ExternalLink className="w-3.5 h-3.5 text-[#D4A843]" />
          </Link>
        </div>
      )}

      <div className="grid lg:grid-cols-12 gap-5 items-stretch">
        {/* LEFT PANEL */}
        <section className="lg:col-span-3 bg-white border border-canvas-border border-t-2 border-t-[#0A0A0A] rounded-sm flex flex-col shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
          <div className="px-4 py-3 bg-[#FAFAFA] border-b border-canvas-border text-[11px] font-bold uppercase tracking-wider text-[#0A0A0A] flex items-center justify-between">
            <span>Audio Sources</span>
            <span className="w-1.5 h-1.5 rounded-full bg-[#D4A843]" />
          </div>
          <div className="p-4 space-y-4 flex-1">
            <div>
              <label className="block text-[11px] uppercase tracking-wider text-ink-tertiary mb-1.5">
                Language Hint
              </label>
              <select
                value={speechLang}
                onChange={(e) => setSpeechLang(e.target.value)}
                disabled={isRunning}
                className="w-full px-2.5 py-2 bg-canvas-subtle border border-canvas-border rounded-sm text-[12.5px]"
              >
                <option value="auto">Auto-detect (Recommended)</option>
                <option value="kn">Kannada (ಕನ್ನಡ)</option>
                <option value="hi">Hindi (हिन्दी)</option>
                <option value="en">English</option>
                <option value="ta">Tamil (தமிழ்)</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] uppercase tracking-wider text-ink-tertiary mb-1.5">
                Context Window
              </label>
              <select
                value={chunkSeconds}
                onChange={(e) => setChunkSeconds(Number(e.target.value))}
                disabled={isRunning}
                className="w-full px-2.5 py-2 bg-canvas-subtle border border-canvas-border rounded-sm text-[12.5px]"
              >
                <option value={15}>15 seconds (Fastest)</option>
                <option value={30}>30 seconds (Full context)</option>
                <option value={60}>60 seconds (Auto-chunked)</option>
              </select>
            </div>

            {sources.length > 0 && (
              <div className="space-y-1.5">
                {sources.map((s) => (
                  <button
                    key={s.id}
                    disabled={isRunning}
                    onClick={() => setSelectedSourceId(s.id)}
                    className={`w-full text-left p-2.5 rounded-sm border transition-colors ${selectedSourceId === s.id
                        ? "border-[#0A0A0A] bg-[#F5F5F3]"
                        : "border-canvas-border hover:border-[#0A0A0A]/50"
                      }`}
                  >
                    <div className="text-[12.5px] font-medium text-ink truncate">{s.name}</div>
                    <div className="text-[11px] font-mono text-ink-secondary mt-0.5 truncate">{s.code}</div>
                  </button>
                ))}
              </div>
            )}

            <label className="flex items-start gap-2 pt-3 border-t border-canvas-border text-[12px] text-ink-secondary cursor-pointer">
              <input
                type="checkbox"
                checked={consentConfirmed}
                onChange={(e) => setConsentConfirmed(e.target.checked)}
                disabled={isRunning}
                className="mt-0.5"
              />
              <span>Confirm this stream is legally authorised or consented.</span>
            </label>

            {session && (
              <div className="pt-3 border-t border-canvas-border text-[11.5px] font-mono text-ink-secondary space-y-1">
                <div>Session: <span className="text-ink">{session.session_code}</span></div>
                <div>Chunks transcribed: <span className="text-ink tabular-nums">{chunksProcessed}</span></div>
              </div>
            )}
          </div>
        </section>

        {/* CENTRE PANEL */}
        <section className="lg:col-span-6 bg-white border border-canvas-border border-t-2 border-t-[#D4A843] rounded-sm flex flex-col shadow-[0_1px_2px_rgba(0,0,0,0.03)]">
          <div className="p-4 border-b border-canvas-border space-y-2.5 bg-[#FCFCFB]">
            <div className="relative rounded-sm overflow-hidden border border-[#1F1F1F] bg-[#080808]">
              <canvas ref={canvasRef} width={540} height={84} className="w-full h-[84px] block bg-[#080808]" />
              {!isRunning && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <span className="text-[10.5px] font-mono uppercase tracking-[0.18em] text-[#D4A843]/55">
                    Audio Input Standby
                  </span>
                </div>
              )}
              {isRunning && (
                <div className="pointer-events-none absolute top-2 left-2.5 flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-[#EF4444] animate-pulse" />
                  <span className="text-[10px] font-mono uppercase tracking-[0.14em] text-white/85">LIVE</span>
                </div>
              )}
            </div>
            <div className="flex items-center justify-between gap-3 pt-0.5 text-[11.5px] leading-normal text-ink-secondary">
              <span className="flex items-center gap-1.5 truncate">
                <Radio className={`w-3.5 h-3.5 shrink-0 ${isRunning ? "text-[#1B7A43]" : "text-ink-tertiary"}`} />
                <span className="truncate">{statusMessage}</span>
              </span>
              <span className={`tabular-nums shrink-0 font-mono font-semibold px-2 py-0.5 rounded-sm text-[10.5px] ${isRunning ? "bg-[#EDF7F1] text-[#145A32]" : "bg-[#F2F2EE] text-[#525252]"}`}>
                LVL {audioLevel}%
              </span>
            </div>
          </div>

          {session && (
            <form onSubmit={submitLiveSegment} className="p-3 border-b border-canvas-border bg-canvas-subtle/60 flex gap-2">
              <input
                value={segmentInput}
                onChange={(e) => setSegmentInput(e.target.value)}
                placeholder="Or type a spoken line to analyse immediately…"
                className="flex-1 px-3 py-1.5 bg-white border border-canvas-border rounded-sm text-[13px]"
              />
              <button type="submit" className="px-3 py-1.5 bg-[#0A0A0A] text-white text-[12px] font-semibold rounded-sm inline-flex items-center gap-1.5">
                <Send className="w-3.5 h-3.5" /> Analyse
              </button>
            </form>
          )}

          <div className="flex-1 divide-y divide-canvas-border min-h-[280px] max-h-[520px] overflow-y-auto">
            {segments.length === 0 ? (
              <EmptyState
                icon={ShieldCheck}
                title={isRunning ? `Listening — ${chunkSeconds}s context window` : "No live transcript active"}
                description={`Speak naturally — audio transcribes every ${chunkSeconds}s via ${engineLabel} in native script (no English translation).`}
              />
            ) : (
              segments.map(({ seg, det }) => (
                <div key={seg.id} className={`animate-p360-enter p-4 transition-colors ${seg.is_flagged ? "bg-critical-soft/50 border-l-2 border-l-critical" : ""}`}>
                  <div className="flex items-center justify-between gap-2 flex-wrap text-[11.5px] text-ink-secondary">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono shrink-0">{formatDuration(seg.start_time_sec)}</span>
                      <span className="font-medium text-ink shrink-0">
                        {seg.speaker_label}
                        {seg.speaker_uncertainty && <span className="ml-1 text-[10px] font-normal text-ink-tertiary">(unverified)</span>}
                      </span>
                      <span className="truncate">{seg.language_label}</span>
                      {seg.text_mode === "ENGLISH_TRANSLATION" && (
                        <span className="text-[10px] font-medium px-1.5 py-0.5 bg-amberx-soft border border-canvas-border rounded-sm text-[#0A0A0A] shrink-0">
                          EN Translation
                        </span>
                      )}
                    </div>
                    <ContextBadge context={det.context_classification} />
                  </div>
                  <p className="mt-1.5 text-[13.5px] text-ink">{seg.text}</p>
                  {det.category_code !== "ROUTINE" && (
                    <p className="mt-1 text-[11.5px] text-ink-secondary">{det.explanation}</p>
                  )}
                </div>
              ))
            )}
          </div>
        </section>

        {/* RIGHT PANEL */}
        <section className={`lg:col-span-3 bg-white border border-canvas-border border-t-2 rounded-sm flex flex-col shadow-[0_1px_2px_rgba(0,0,0,0.03)] ${alerts.length > 0 ? "border-t-[#C62828]" : "border-t-[#0A0A0A]"}`}>
          <div className="px-4 py-3 bg-[#FAFAFA] border-b border-canvas-border text-[11px] font-bold uppercase tracking-wider flex items-center justify-between">
            <span className="flex items-center gap-2 text-[#0A0A0A]">
              <Bell className={`w-3.5 h-3.5 ${alerts.length > 0 ? "text-[#C62828]" : "text-[#D4A843]"}`} />
              AI Review Flags
            </span>
            <span className={`font-mono text-[10.5px] px-1.5 py-0.5 rounded-sm tabular-nums ${alerts.length > 0 ? "bg-[#FDF2F2] text-[#8E1B1B]" : "bg-[#F0F0EC] text-[#525252]"}`}>
              {alerts.length}
            </span>
          </div>
          <div className="flex-1 divide-y divide-canvas-border min-h-[280px] max-h-[520px] overflow-y-auto">
            {alerts.length === 0 ? (
              <EmptyState
                icon={Bell}
                title="No suggestions"
                description="Flagged speech appears here automatically after each chunk is transcribed."
              />
            ) : (
              alerts.map((a) => (
                <div key={a.id} className="p-4 space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <PriorityBadge priority={a.priority} />
                    <span className="font-mono text-[10.5px] text-ink-tertiary">{formatDuration(a.timestamp_sec)}</span>
                  </div>
                  <div className="text-[12.5px] font-medium text-ink">{a.summary}</div>
                  <p className="text-[11.5px] text-ink-secondary line-clamp-2">“{a.excerpt}”</p>
                  <Link href="/alerts" className="inline-block text-[11.5px] text-[#0A0A0A] font-medium hover:underline pt-1">
                    Review in Alerts →
                  </Link>
                </div>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
