"use client";

import React, { useEffect, useRef, useState } from "react";
import { Loader2, Mic, Square } from "lucide-react";
import { API_BASE, getStoredToken } from "@/lib/api";

interface VoiceMemoButtonProps {
  onTranscript: (draftText: string, engine: string, detectedLang?: string) => void;
  maxSeconds?: number;
}

export function VoiceMemoButton({ onTranscript, maxSeconds = 20 }: VoiceMemoButtonProps) {
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [lang, setLang] = useState("auto");
  const [statusMsg, setStatusMsg] = useState("");
  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      if (streamRef.current) streamRef.current.getTracks().forEach((t) => t.stop());
    };
  }, []);

  function stopRecording() {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (mediaRecRef.current && mediaRecRef.current.state !== "inactive") {
      mediaRecRef.current.stop();
    }
    setRecording(false);
  }

  async function startRecording() {
    setStatusMsg("");
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setStatusMsg("Microphone API unavailable in this browser.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;
      chunksRef.current = [];
      const rec = new MediaRecorder(stream);
      mediaRecRef.current = rec;

      rec.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || "audio/webm" });
        if (blob.size < 250) {
          setStatusMsg("Recording too short.");
          return;
        }
        setTranscribing(true);
        setStatusMsg("Transcribing voice memo…");
        try {
          const form = new FormData();
          form.append("file", blob, "voice-memo.webm");
          form.append("language", lang);
          const token = getStoredToken() || "";
          const res = await fetch(`${API_BASE}/voice-memo/transcribe`, {
            method: "POST",
            headers: token ? { Authorization: `Bearer ${token}` } : undefined,
            body: form,
          });
          const data = await res.json();
          if (!res.ok) throw new Error(data.detail || "Transcription failed.");
          if (data.status === "COMPLETED" && data.draft_text) {
            onTranscript(data.draft_text, data.engine || "asr", data.detected_language);
            setStatusMsg(`Draft added via ${data.engine || "ASR"} — review before saving.`);
          } else {
            setStatusMsg(data.note || `Transcription status: ${data.status}`);
          }
        } catch (err) {
          setStatusMsg(err instanceof Error ? err.message : "Could not transcribe voice memo.");
        } finally {
          setTranscribing(false);
        }
      };

      rec.start();
      setRecording(true);
      setSeconds(0);
      timerRef.current = setInterval(() => {
        setSeconds((s) => {
          if (s + 1 >= maxSeconds) {
            stopRecording();
            return maxSeconds;
          }
          return s + 1;
        });
      }, 1000);
    } catch {
      setStatusMsg("Microphone permission denied.");
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <select
        value={lang}
        disabled={recording || transcribing}
        onChange={(e) => setLang(e.target.value)}
        aria-label="Voice memo language"
        className="px-2 py-1 bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg text-[11.5px] text-[#0F172A]"
      >
        <option value="auto">Auto (All Indian)</option>
        <option value="kn">Kannada (ಕನ್ನಡ)</option>
        <option value="te">Telugu (తెలుగు)</option>
        <option value="ml">Malayalam (മലയാളം)</option>
        <option value="ta">Tamil (தமிழ்)</option>
        <option value="hi">Hindi (हिन्दी)</option>
        <option value="en">English</option>
      </select>

      {!recording ? (
        <button
          type="button"
          disabled={transcribing}
          onClick={startRecording}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 text-white rounded-lg text-[11.5px] font-medium transition-colors"
        >
          {transcribing ? <Loader2 className="w-3 h-3 animate-spin" /> : <Mic className="w-3 h-3" />}
          {transcribing ? "Transcribing…" : "Voice Memo"}
        </button>
      ) : (
        <button
          type="button"
          onClick={stopRecording}
          className="inline-flex items-center gap-1.5 px-2.5 py-1 bg-[#DC2626] text-white rounded-lg text-[11.5px] font-semibold animate-pulse"
        >
          <Square className="w-3 h-3 fill-white" /> Stop ({seconds}s/{maxSeconds}s)
        </button>
      )}

      {statusMsg && <span className="text-[11px] text-ink-secondary">{statusMsg}</span>}
    </div>
  );
}
