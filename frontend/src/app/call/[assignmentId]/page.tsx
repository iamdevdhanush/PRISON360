"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  Radio,
  Shield,
  Volume2,
} from "lucide-react";
import { API_BASE, WS_BASE } from "@/lib/api";

interface CallAssignment {
  id: string;
  assignment_code: string;
  room_number: string;
  room_location: string;
  prisoner_name: string;
  prisoner_code: string;
  visitor_name: string;
}

const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
  ],
};

function pickAudioMimeType(): string {
  if (typeof MediaRecorder === "undefined") return "";
  const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];
  for (const t of candidates) {
    if (MediaRecorder.isTypeSupported(t)) return t;
  }
  return "";
}

function extForMime(mime: string): string {
  if (mime.includes("mp4")) return ".mp4";
  if (mime.includes("ogg")) return ".ogg";
  return ".webm";
}

export default function MobileVisitCallPage() {
  const params = useParams<{ assignmentId: string }>();
  const searchParams = useSearchParams();
  const assignmentId = params?.assignmentId || "";
  const roleParam = (searchParams.get("role") || "prisoner").toLowerCase() === "visitor" ? "visitor" : "prisoner";
  const token = searchParams.get("token") || "";

  const [assignment, setAssignment] = useState<CallAssignment | null>(null);
  const [error, setError] = useState("");
  const [callState, setCallState] = useState<"idle" | "connecting" | "waiting" | "connected" | "ended">("idle");
  const [peerConnected, setPeerConnected] = useState(false);
  const [muted, setMuted] = useState(false);
  const [language, setLanguage] = useState("auto");
  const [chunkSeconds, setChunkSeconds] = useState(4);
  const [iceServers, setIceServers] = useState<RTCIceServer[]>(RTC_CONFIG.iceServers || []);
  const [chunksSent, setChunksSent] = useState(0);
  const chunkSecRef = useRef(4);

  useEffect(() => {
    chunkSecRef.current = chunkSeconds;
  }, [chunkSeconds]);
  const [asrNote, setAsrNote] = useState("");
  const [asrFailed, setAsrFailed] = useState(false);
  const [peerDisconnectedMsg, setPeerDisconnectedMsg] = useState("");
  const [callSeconds, setCallSeconds] = useState(0);
  const [remoteNeedsTap, setRemoteNeedsTap] = useState(false);
  const [insecureHttp, setInsecureHttp] = useState(false);

  useEffect(() => {
    if (callState !== "connected") return;
    const t = setInterval(() => setCallSeconds((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [callState]);

  const wsRef = useRef<WebSocket | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const recordingActiveRef = useRef(false);
  const chunkTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const callStartMsRef = useRef<number>(0);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const langRef = useRef(language);
  const mutedRef = useRef(muted);

  useEffect(() => {
    langRef.current = language;
  }, [language]);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      const host = window.location.hostname;
      const isLocal = host === "localhost" || host === "127.0.0.1";
      setInsecureHttp(window.location.protocol !== "https:" && !isLocal);
    }
  }, []);

  // Fetch minimal visit header info
  useEffect(() => {
    if (!assignmentId || !token) {
      setError("Missing call link token. Ask the Super Admin for your signed join link.");
      return;
    }
    fetch(`${API_BASE}/calls/${encodeURIComponent(assignmentId)}/state?token=${encodeURIComponent(token)}`, {
      cache: "no-store",
    })
      .then(async (r) => {
        if (!r.ok) {
          const j = await r.json().catch(() => ({}));
          throw new Error(j.detail || `Failed to load call (${r.status})`);
        }
        return r.json();
      })
      .then((data) => {
        setAssignment(data.assignment);
        if (Array.isArray(data.ice_servers) && data.ice_servers.length > 0) {
          setIceServers(data.ice_servers);
        }
        setPeerConnected(
          roleParam === "prisoner"
            ? Boolean(data.presence?.visitor_connected)
            : Boolean(data.presence?.prisoner_connected)
        );
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Could not load call details."));
  }, [assignmentId, token, roleParam]);

  const cleanup = useCallback(() => {
    recordingActiveRef.current = false;
    if (chunkTimerRef.current) {
      clearTimeout(chunkTimerRef.current);
      chunkTimerRef.current = null;
    }
    if (recorderRef.current && recorderRef.current.state !== "inactive") {
      try {
        recorderRef.current.stop();
      } catch {
        // ignore
      }
    }
    recorderRef.current = null;
    if (pcRef.current) {
      try {
        pcRef.current.close();
      } catch {
        // ignore
      }
      pcRef.current = null;
    }
    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }
    if (localStreamRef.current) {
      localStreamRef.current.getTracks().forEach((t) => t.stop());
      localStreamRef.current = null;
    }
  }, []);

  useEffect(() => cleanup, [cleanup]);

  const uploadStandaloneChunk = useCallback(
    async (blob: Blob, startSec: number, mime: string) => {
      if (blob.size < 400 || !assignmentId || !token) return;
      const fd = new FormData();
      fd.append("file", blob, `call_${roleParam}_${Date.now()}${extForMime(mime)}`);
      fd.append("speaker_role", roleParam);
      fd.append("language", langRef.current);
      fd.append("start_time_sec", String(startSec.toFixed(2)));

      try {
        const res = await fetch(
          `${API_BASE}/calls/${encodeURIComponent(assignmentId)}/chunk?token=${encodeURIComponent(token)}`,
          { method: "POST", body: fd }
        );
        if (res.ok) {
          const data = await res.json();
          setChunksSent((c) => c + 1);
          if (data.status === "COMPLETED") {
            setAsrFailed(false);
            setAsrNote(`Analysed (${data.engine || "ASR"})`);
          } else if (data.status === "FAILED" || data.status === "TRANSCRIPTION_PENDING") {
            setAsrFailed(true);
            setAsrNote(data.note || "Transcription unavailable");
          } else if (data.note) {
            setAsrNote(data.note);
          }
        } else {
          setAsrFailed(true);
          setAsrNote(`Upload failed (${res.status})`);
        }
      } catch {
        setAsrFailed(true);
        setAsrNote("Network hiccup while sending audio chunk");
      }
    },
    [assignmentId, token, roleParam]
  );

  // Cycle standalone MediaRecorder every 8s so EVERY clip has a valid container header
  const startChunkCycle = useCallback(
    (stream: MediaStream) => {
      if (typeof MediaRecorder === "undefined") {
        setAsrNote("Audio recording not supported in this browser.");
        return;
      }
      recordingActiveRef.current = true;
      const mime = pickAudioMimeType();

      const recordNext = () => {
        if (!recordingActiveRef.current) return;
        const startSec = Math.max(0, (Date.now() - callStartMsRef.current) / 1000);
        const parts: Blob[] = [];
        let rec: MediaRecorder;
        try {
          rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
        } catch {
          setAsrNote("Could not initialize MediaRecorder.");
          return;
        }
        recorderRef.current = rec;
        rec.ondataavailable = (ev) => {
          if (ev.data && ev.data.size > 0) parts.push(ev.data);
        };
        rec.onstop = () => {
          const actualMime = rec.mimeType || mime || "audio/webm";
          const clip = new Blob(parts, { type: actualMime });
          if (clip.size > 400 && !mutedRef.current) {
            void uploadStandaloneChunk(clip, startSec, actualMime);
          }
          if (recordingActiveRef.current) {
            recordNext();
          }
        };
        rec.start();
        chunkTimerRef.current = setTimeout(() => {
          if (rec.state !== "inactive") {
            try {
              rec.stop();
            } catch {
              // ignore
            }
          }
        }, chunkSecRef.current * 1000);
      };

      recordNext();
    },
    [uploadStandaloneChunk]
  );

  async function joinCall() {
    if (!assignmentId || !token) return;
    setError("");
    setCallState("connecting");

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCallState("idle");
      setError(
        "Microphone API is blocked on insecure HTTP. Open this call link via HTTPS (e.g., Cloudflare Tunnel) so mobile browsers allow microphone access."
      );
      return;
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      });
    } catch (err) {
      setCallState("idle");
      setError(err instanceof Error ? `Microphone permission denied: ${err.message}` : "Microphone permission denied.");
      return;
    }

    localStreamRef.current = stream;
    callStartMsRef.current = Date.now();

    const pc = new RTCPeerConnection({ iceServers });
    pcRef.current = pc;
    stream.getTracks().forEach((track) => pc.addTrack(track, stream));

    pc.ontrack = (event) => {
      const remoteStream = event.streams[0];
      if (remoteAudioRef.current && remoteStream) {
        remoteAudioRef.current.srcObject = remoteStream;
        remoteAudioRef.current
          .play()
          .then(() => setRemoteNeedsTap(false))
          .catch(() => setRemoteNeedsTap(true));
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === "connected") setCallState("connected");
      else if (pc.connectionState === "failed") {
        setCallState("waiting");
        try {
          pc.restartIce();
        } catch {
          // ignore
        }
      } else if (pc.connectionState === "disconnected") {
        setCallState("waiting");
      }
    };

    const ws = new WebSocket(
      `${WS_BASE}/ws/call/${encodeURIComponent(assignmentId)}?role=${roleParam}&token=${encodeURIComponent(token)}`
    );
    wsRef.current = ws;

    const sendSignal = (payload: Record<string, unknown>) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify(payload));
      }
    };

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        sendSignal({ type: "webrtc.ice", candidate: ev.candidate.toJSON() });
      }
    };

    const flushPendingIce = async () => {
      while (pendingIceRef.current.length > 0) {
        const cand = pendingIceRef.current.shift();
        if (cand) {
          try {
            await pc.addIceCandidate(new RTCIceCandidate(cand));
          } catch {
            // ignore
          }
        }
      }
    };

    const createAndSendOffer = async () => {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      sendSignal({ type: "webrtc.offer", sdp: offer });
    };

    ws.onopen = () => {
      setCallState("waiting");
      startChunkCycle(stream);
    };

    ws.onmessage = async (event) => {
      try {
        const data = JSON.parse(event.data);
        if (data.type === "call.state") {
          const otherOn = roleParam === "prisoner" ? Boolean(data.visitor_connected) : Boolean(data.prisoner_connected);
          setPeerConnected(otherOn);
          if (otherOn && roleParam === "prisoner" && pc.signalingState === "stable" && !pc.remoteDescription) {
            await createAndSendOffer();
          }
        } else if (data.type === "peer.joined") {
          setPeerConnected(true);
          setPeerDisconnectedMsg("");
          if (roleParam === "prisoner") {
            await createAndSendOffer();
          }
        } else if (data.type === "peer.left") {
          setPeerConnected(false);
          setPeerDisconnectedMsg("Other participant disconnected — waiting for them to rejoin…");
          setCallState("waiting");
        } else if (data.type === "webrtc.offer" && data.sdp) {
          await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
          await flushPendingIce();
          const answer = await pc.createAnswer();
          await pc.setLocalDescription(answer);
          sendSignal({ type: "webrtc.answer", sdp: answer });
        } else if (data.type === "webrtc.answer" && data.sdp) {
          await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
          await flushPendingIce();
        } else if (data.type === "webrtc.ice" && data.candidate) {
          if (pc.remoteDescription) {
            try {
              await pc.addIceCandidate(new RTCIceCandidate(data.candidate));
            } catch {
              // ignore
            }
          } else {
            pendingIceRef.current.push(data.candidate);
          }
        } else if (data.type === "call.ended") {
          cleanup();
          setCallState("ended");
        }
      } catch (err) {
        setAsrNote(err instanceof Error ? err.message : "Signaling error");
      }
    };

    ws.onerror = () => {
      setError("Could not connect to call signaling server. Check backend and tunnel status.");
    };
  }

  function toggleMute() {
    const next = !muted;
    setMuted(next);
    if (localStreamRef.current) {
      localStreamRef.current.getAudioTracks().forEach((t) => {
        t.enabled = !next;
      });
    }
  }

  function endCall() {
    cleanup();
    setCallState("ended");
  }

  function unlockAudio() {
    if (remoteAudioRef.current) {
      remoteAudioRef.current.play().then(() => setRemoteNeedsTap(false)).catch(() => {});
    }
  }

  const isPrisoner = roleParam === "prisoner";

  return (
    <div className="min-h-screen bg-gradient-to-br from-[#05070B] via-[#0B1222] to-[#0F172A] text-white flex flex-col justify-between p-5">
      <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />

      {/* Top Header */}
      <div className="flex items-center justify-between border-b border-white/10 pb-3.5">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-[#1E293B] to-[#0B1120] border border-[#D4A843]/45 flex items-center justify-center shrink-0">
            <Shield className="w-[18px] h-[18px] text-[#E5B84B]" />
          </div>
          <div>
            <div className="font-display text-[17px] font-extrabold leading-none">
              PRISON<span className="bg-gradient-to-r from-[#F1D58B] to-[#D4A843] bg-clip-text text-transparent">360</span>
            </div>
            <div className="text-[10.5px] text-slate-400">Monitored Visit Booth</div>
          </div>
        </div>
        <span
          className={`px-2.5 py-1 rounded-full text-[11px] font-bold uppercase tracking-wide ${
            isPrisoner
              ? "bg-gradient-to-r from-[#E5B84B] to-[#C9962B] text-[#05070B]"
              : "bg-gradient-to-r from-blue-500 to-indigo-600 text-white"
          }`}
        >
          {isPrisoner ? "Prisoner Booth" : "Visitor Booth"}
        </span>
      </div>

      {/* Main Call Panel */}
      <div className="max-w-sm w-full mx-auto my-6 space-y-5 text-center">
        {insecureHttp && (
          <div className="p-3 rounded-xl bg-amber-950/60 border border-amber-400/40 text-[12px] text-amber-200 text-left flex gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              Opened over plain HTTP. Open the <strong>HTTPS</strong> link so your browser allows microphone access.
            </span>
          </div>
        )}

        {error && (
          <div className="p-3 rounded-xl bg-red-950/70 border border-red-400/50 text-[12.5px] text-red-100">
            {error}
          </div>
        )}

        <div className="w-24 h-24 mx-auto rounded-full bg-gradient-to-br from-[#1E293B] to-[#0B1120] border-2 border-[#D4A843]/80 shadow-[0_0_40px_-8px_rgba(212,168,67,0.45)] flex items-center justify-center relative">
          {callState === "connected" && (
            <span className="absolute inset-0 rounded-full border-2 border-emerald-400 animate-ping opacity-35" />
          )}
          <Phone className="w-10 h-10 text-[#E5B84B]" />
        </div>

        {peerDisconnectedMsg && callState !== "ended" && (
          <div className="p-3 rounded-lg bg-[#5A2D0C] border border-[#E5B84B]/60 text-[12px] text-[#FDE68A]">
            {peerDisconnectedMsg}
          </div>
        )}

        <div className="space-y-1">
          <h1 className="font-display text-2xl font-bold text-white">
            {isPrisoner
              ? assignment?.prisoner_name || "Prisoner Booth"
              : assignment?.visitor_name || "Visitor Booth"}
          </h1>
          {assignment && (
            <div className="text-[12.5px] text-slate-400 font-mono">
              {assignment.assignment_code} · Room {assignment.room_number}
            </div>
          )}
          <div className="inline-flex items-center gap-1.5 mt-2 px-3 py-1 rounded-full bg-white/[0.08] border border-white/10 text-[12px] font-semibold">
            <Radio className={`w-3.5 h-3.5 ${callState === "connected" ? "text-emerald-400" : "text-[#E5B84B]"}`} />
            {callState === "idle" && "Ready to join call"}
            {callState === "connecting" && "Requesting microphone…"}
            {callState === "waiting" && (peerConnected ? "Connecting voice…" : "Waiting for other phone…")}
            {callState === "connected" && `Live · ${String(Math.floor(callSeconds / 60)).padStart(2, "0")}:${String(callSeconds % 60).padStart(2, "0")}`}
            {callState === "ended" && "Call ended"}
          </div>
        </div>

        {/* Language selector */}
        <div className="bg-white/[0.05] border border-white/10 rounded-xl p-3.5 text-left text-[12.5px] space-y-2">
          <label className="block text-slate-300 font-semibold">Spoken Language</label>
          <select
            value={language}
            onChange={(e) => setLanguage(e.target.value)}
            className="w-full px-3 py-2 rounded-lg bg-[#0B1220] border border-white/15 text-white text-[13px]"
          >
            <option value="auto">Auto Detect (KN / HI / EN)</option>
            <option value="kn">Kannada (ಕನ್ನಡ)</option>
            <option value="hi">Hindi (हिन्दी)</option>
            <option value="en">English</option>
          </select>
          <div className="grid grid-cols-2 gap-2 pt-1">
            <div>
              <label className="block text-[10.5px] text-slate-400 mb-0.5">Clip Interval</label>
              <select
                value={chunkSeconds}
                onChange={(e) => setChunkSeconds(Number(e.target.value))}
                className="w-full px-2 py-1 rounded bg-[#0B1220] border border-white/15 text-white text-[12px]"
              >
                <option value={4}>4s (faster near-real-time)</option>
                <option value={6}>6s (balanced)</option>
                <option value={8}>8s (stable on slow net)</option>
              </select>
            </div>
            <div className="flex flex-col justify-end text-right text-[11px] text-slate-400">
              <span>Clips sent: {chunksSent}</span>
              <span className={`truncate ${asrFailed ? "text-rose-400 font-semibold" : ""}`}>
                {asrNote || "Consented live demo"}
              </span>
            </div>
          </div>
        </div>

        {remoteNeedsTap && (
          <button
            type="button"
            onClick={unlockAudio}
            className="w-full py-2.5 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 text-white font-semibold text-[13px] inline-flex items-center justify-center gap-2"
          >
            <Volume2 className="w-4 h-4" /> Tap to Enable Speaker Audio
          </button>
        )}

        {/* Call Controls */}
        <div className="pt-2 flex items-center justify-center gap-4">
          {callState === "idle" || callState === "ended" ? (
            <button
              type="button"
              onClick={joinCall}
              disabled={!token}
              className="w-full py-3.5 px-6 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:brightness-110 disabled:opacity-50 text-white font-bold text-[15px] inline-flex items-center justify-center gap-2 shadow-lg transition"
            >
              <Phone className="w-5 h-5" />
              {callState === "ended" ? "Rejoin Call" : "Join Live Call"}
            </button>
          ) : (
            <>
              <button
                type="button"
                onClick={toggleMute}
                className={`py-3 px-5 rounded-full font-semibold text-[13px] inline-flex items-center gap-1.5 transition ${
                  muted ? "bg-amber-400 text-slate-950" : "bg-white/10 text-white border border-white/20"
                }`}
                aria-label={muted ? "Unmute" : "Mute"}
              >
                {muted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
                <span>{muted ? "Unmute" : "Mute"}</span>
              </button>
              <button
                type="button"
                onClick={endCall}
                className="py-3.5 px-7 rounded-full bg-gradient-to-r from-rose-600 to-red-700 hover:brightness-110 text-white font-bold text-[14px] inline-flex items-center gap-2 shadow-lg transition"
              >
                <PhoneOff className="w-5 h-5" /> End Call
              </button>
            </>
          )}
        </div>
      </div>

      {/* Footer */}
      <div className="border-t border-white/10 pt-3 text-center text-[11px] text-slate-400 flex items-center justify-center gap-1.5">
        <Shield className="w-3.5 h-3.5 text-[#E5B84B] shrink-0" />
        <span>Use earpiece on one phone to avoid echo.</span>
      </div>
    </div>
  );
}
