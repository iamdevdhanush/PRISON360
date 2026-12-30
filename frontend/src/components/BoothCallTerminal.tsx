"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  HelpCircle,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  Radio,
  Shield,
  Volume2,
  VolumeX,
} from "lucide-react";
import { API_BASE, tunnelHeaders, WS_BASE } from "@/lib/api";

export interface CallAssignment {
  id: string;
  assignment_code: string;
  room_number: string;
  room_location: string;
  prisoner_name: string;
  prisoner_code: string;
  visitor_name: string;
  constable_name?: string;
  reassignment_notice?: string | null;
}

const BOOTH_COPY = {
  en: {
    subtitle: "Visit Booth",
    prisonerBooth: "Prisoner Booth",
    visitorBooth: "Visitor Booth",
    legalBanner: "Legal Advocate Call — Recording and AI screening are disabled by policy.",
    idleHint: "Tap Start Call to begin.",
    connecting: "Connecting microphone…",
    waitingPeer: "Waiting for the other person to join…",
    connectingVoice: "Connecting voice…",
    ended: "Call ended.",
    startCall: "Start Call",
    rejoinCall: "Start Call Again",
    mute: "Mute",
    unmute: "Unmute",
    endCall: "End Call",
    needHelp: "Need Help",
    helpSent: "Help request sent to the officer and constable.",
    enableSpeaker: "Tap to Enable Speaker",
    speakIdle: "Tap the green Start Call button when you are ready.",
    speakWaiting: "Call started. Please wait for the other person to join.",
    speakConnected: "Call connected. You may speak now, or tap Mute, End Call, or Need Help.",
    speakEnded: "Call ended. You may step out of the booth.",
    speakHelp: "Help has been requested. An officer will assist you shortly.",
  },
  kn: {
    subtitle: "ಭೇಟಿ ಕರೆ ಬೂತ್",
    prisonerBooth: "ಖೈದಿ ಬೂತ್",
    visitorBooth: "ಸಂದರ್ಶಕರ ಬೂತ್",
    legalBanner: "ವಕೀಲರ ಕಾನೂನು ಭೇಟಿ — ನಿಯಮದಂತೆ ರೆಕಾರ್ಡಿಂಗ್ ಮತ್ತು AI ತಪಾಸಣೆ ನಿಷ್ಕ್ರಿಯಗೊಳಿಸಲಾಗಿದೆ.",
    idleHint: "ಪ್ರಾರಂಭಿಸಲು 'ಕರೆ ಪ್ರಾರಂಭಿಸಿ' ಒತ್ತಿರಿ.",
    connecting: "ಮೈಕ್ರೊಫೋನ್ ಸಂಪರ್ಕಿಸಲಾಗುತ್ತಿದೆ…",
    waitingPeer: "ಇನ್ನೊಬ್ಬರು ಸೇರಲು ಕಾಯಲಾಗುತ್ತಿದೆ…",
    connectingVoice: "ಧ್ವನಿ ಸಂಪರ್ಕಿಸಲಾಗುತ್ತಿದೆ…",
    ended: "ಕರೆ ಮುಕ್ತಾಯಗೊಂಡಿದೆ.",
    startCall: "ಕರೆ ಪ್ರಾರಂಭಿಸಿ",
    rejoinCall: "ಮತ್ತೆ ಕರೆ ಪ್ರಾರಂಭಿಸಿ",
    mute: "ಮ್ಯೂಟ್",
    unmute: "ಅನ್‌ಮ್ಯೂಟ್",
    endCall: "ಕರೆ ಮುಗಿಸಿ",
    needHelp: "ಸಹಾಯ ಬೇಕು",
    helpSent: "ಅಧಿಕಾರಿ ಮತ್ತು ಕಾನ್ಸ್‌ಟೇಬಲ್‌ಗೆ ಸಹಾಯದ ಸಂದೇಶ ಕಳುಹಿಸಲಾಗಿದೆ.",
    enableSpeaker: "ಸ್ಪೀಕರ್ ಆನ್ ಮಾಡಲು ಒತ್ತಿರಿ",
    speakIdle: "ನೀವು ಸಿದ್ಧರಾದಾಗ ಹಸಿರು ಕರೆ ಪ್ರಾರಂಭಿಸಿ ಬಟನ್ ಒತ್ತಿರಿ.",
    speakWaiting: "ಕರೆ ಪ್ರಾರಂಭವಾಗಿದೆ. ದಯವಿಟ್ಟು ಇನ್ನೊಬ್ಬರು ಸೇರುವವರೆಗೆ ಕಾಯಿರಿ.",
    speakConnected: "ಕರೆ ಸಂಪರ್ಕಗೊಂಡಿದೆ. ಈಗ ನೀವು ಮಾತನಾಡಬಹುದು.",
    speakEnded: "ಕರೆ ಮುಕ್ತಾಯವಾಗಿದೆ.",
    speakHelp: "ಸಹಾಯ ವಿನಂತಿ ಕಳುಹಿಸಲಾಗಿದೆ. ಅಧಿಕಾರಿಗಳು ಶೀಘ್ರದಲ್ಲೇ ಸಹಾಯ ಮಾಡುತ್ತಾರೆ.",
  },
} as const;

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

interface BoothCallTerminalProps {
  assignmentId: string;
  role: "prisoner" | "visitor";
  token: string;
  kioskMode?: boolean;
  onCallEnded?: () => void;
}

export function BoothCallTerminal({
  assignmentId,
  role,
  token,
  kioskMode = false,
  onCallEnded,
}: BoothCallTerminalProps) {
  const roleParam = role;
  const [assignment, setAssignment] = useState<CallAssignment | null>(null);
  const [error, setError] = useState("");
  const [callState, setCallState] = useState<"idle" | "connecting" | "waiting" | "connected" | "ended">("idle");
  const [peerConnected, setPeerConnected] = useState(false);
  const [muted, setMuted] = useState(false);
  const [chunkSeconds] = useState(4);
  const [iceServers, setIceServers] = useState<RTCIceServer[]>(RTC_CONFIG.iceServers || []);
  const [chunksSent, setChunksSent] = useState(0);
  const chunkSecRef = useRef(4);

  useEffect(() => {
    chunkSecRef.current = chunkSeconds;
  }, [chunkSeconds]);

  const [asrNote, setAsrNote] = useState("");
  const [peerDisconnectedMsg, setPeerDisconnectedMsg] = useState("");
  const [callSeconds, setCallSeconds] = useState(0);
  const [remoteNeedsTap, setRemoteNeedsTap] = useState(false);
  const [insecureHttp, setInsecureHttp] = useState(false);
  const [uiLang, setUiLang] = useState<"en" | "kn">("en");
  const [voiceGuide, setVoiceGuide] = useState(true);
  const [isLegalVisit, setIsLegalVisit] = useState(false);
  const [monitoringAllowed, setMonitoringAllowed] = useState(true);
  const [reassignNotice, setReassignNotice] = useState("");
  const [helpNotice, setHelpNotice] = useState("");
  const [helpBusy, setHelpBusy] = useState(false);
  const monitoringAllowedRef = useRef(true);

  const t = BOOTH_COPY[uiLang];

  const speakAction = useCallback(
    (line: string, lang: "en" | "kn") => {
      if (!voiceGuide || typeof window === "undefined" || !("speechSynthesis" in window)) return;
      try {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(line);
        u.lang = lang === "kn" ? "kn-IN" : "en-IN";
        u.rate = 0.95;
        window.speechSynthesis.speak(u);
      } catch {
        // graceful fallback
      }
    },
    [voiceGuide]
  );

  useEffect(() => {
    if (callState === "idle") speakAction(t.speakIdle, uiLang);
    else if (callState === "waiting") speakAction(t.speakWaiting, uiLang);
    else if (callState === "connected") speakAction(t.speakConnected, uiLang);
    else if (callState === "ended") speakAction(t.speakEnded, uiLang);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [callState, uiLang]);

  useEffect(() => {
    if (callState !== "connected") return;
    const timer = setInterval(() => setCallSeconds((s) => s + 1), 1000);
    return () => clearInterval(timer);
  }, [callState]);

  const wsRef = useRef<WebSocket | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const localStreamRef = useRef<MediaStream | null>(null);
  const remoteAudioRef = useRef<HTMLAudioElement | null>(null);
  const recordingActiveRef = useRef(false);
  const activeCallRef = useRef(false);
  const makingOfferRef = useRef(false);
  const ignoreOfferRef = useRef(false);
  const hasSentInitialOfferRef = useRef(false);
  const peerConnectedRef = useRef(false);
  const lastIceRestartMsRef = useRef(0);
  const wsPingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const wsRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chunkTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const callStartMsRef = useRef<number>(0);
  const pendingIceRef = useRef<RTCIceCandidateInit[]>([]);
  const langRef = useRef("auto");
  const mutedRef = useRef(muted);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  // Real synthesized Web Audio telephone tones (zero external audio files needed)
  const toneCtxRef = useRef<AudioContext | null>(null);
  const prevCallStateRef = useRef<string>("idle");

  const getToneCtx = useCallback(() => {
    if (typeof window === "undefined") return null;
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return null;
    if (!toneCtxRef.current || toneCtxRef.current.state === "closed") {
      toneCtxRef.current = new AC();
    }
    if (toneCtxRef.current.state === "suspended") {
      toneCtxRef.current.resume().catch(() => {});
    }
    return toneCtxRef.current;
  }, []);

  const playDualTone = useCallback(
    (freqA: number, freqB: number, durationSec: number, gainPeak = 0.055) => {
      const ctx = getToneCtx();
      if (!ctx) return;
      const now = ctx.currentTime;
      const oscA = ctx.createOscillator();
      const oscB = ctx.createOscillator();
      const gain = ctx.createGain();
      oscA.type = "sine";
      oscB.type = "sine";
      oscA.frequency.setValueAtTime(freqA, now);
      oscB.frequency.setValueAtTime(freqB, now);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(gainPeak, now + 0.02);
      gain.gain.setValueAtTime(gainPeak, now + Math.max(0.04, durationSec - 0.04));
      gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);
      oscA.connect(gain);
      oscB.connect(gain);
      gain.connect(ctx.destination);
      oscA.start(now);
      oscB.start(now);
      oscA.stop(now + durationSec + 0.02);
      oscB.stop(now + durationSec + 0.02);
    },
    [getToneCtx]
  );

  // Classic telephone ringback while calling/waiting, incoming pulse when peer is waiting, chime on connect, busy beep on hangup
  useEffect(() => {
    const prev = prevCallStateRef.current;
    prevCallStateRef.current = callState;
    if (!voiceGuide) return;

    let ringTimer: ReturnType<typeof setInterval> | null = null;
    if (callState === "connecting" || callState === "waiting") {
      // Classic Indian/US ringback cadence (440+480Hz, 0.9s burst every 2.8s)
      const ringOnce = () => {
        playDualTone(440, 480, 0.85, 0.05);
        if (typeof navigator !== "undefined" && "vibrate" in navigator) {
          try { navigator.vibrate([220, 120, 220]); } catch { /* ignore */ }
        }
      };
      ringOnce();
      ringTimer = setInterval(ringOnce, 2800);
    } else if (callState === "idle" && peerConnected) {
      // Peer is already on the line -> gentle incoming double-chirp ringtone!
      const incomingOnce = () => {
        playDualTone(523.25, 659.25, 0.28, 0.045);
        setTimeout(() => playDualTone(587.33, 783.99, 0.32, 0.045), 320);
        if (typeof navigator !== "undefined" && "vibrate" in navigator) {
          try { navigator.vibrate([300, 150, 300]); } catch { /* ignore */ }
        }
      };
      incomingOnce();
      ringTimer = setInterval(incomingOnce, 3000);
    } else if (callState === "connected" && prev !== "connected") {
      // Crisp connected chime
      playDualTone(523.25, 659.25, 0.14, 0.04);
      setTimeout(() => playDualTone(659.25, 987.77, 0.22, 0.045), 110);
      if (typeof navigator !== "undefined" && "vibrate" in navigator) {
        try { navigator.vibrate(80); } catch { /* ignore */ }
      }
    } else if (callState === "ended" && prev !== "ended" && prev !== "idle") {
      // Classic hang-up triple busy tone (480+620Hz)
      [0, 340, 680].forEach((delay) => {
        setTimeout(() => playDualTone(480, 620, 0.22, 0.05), delay);
      });
    }

    return () => {
      if (ringTimer) clearInterval(ringTimer);
    };
  }, [callState, peerConnected, voiceGuide, playDualTone]);

  useEffect(() => {
    if (typeof window !== "undefined") {
      const host = window.location.hostname;
      const isLocal = host === "localhost" || host === "127.0.0.1";
      setInsecureHttp(window.location.protocol !== "https:" && !isLocal);
    }
  }, []);

  useEffect(() => {
    if (!assignmentId || !token) {
      setError("Missing call link token. Ask the Super Admin for your signed join link.");
      return;
    }
    fetch(`${API_BASE}/calls/${encodeURIComponent(assignmentId)}/state?token=${encodeURIComponent(token)}`, {
      cache: "no-store",
      headers: tunnelHeaders(),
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
        setIsLegalVisit(Boolean(data.is_legal_visit));
        const allowed = data.monitoring_allowed !== false;
        setMonitoringAllowed(allowed);
        monitoringAllowedRef.current = allowed;
        if (data.assignment?.reassignment_notice) {
          setReassignNotice(data.assignment.reassignment_notice);
        }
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
    activeCallRef.current = false;
    recordingActiveRef.current = false;
    makingOfferRef.current = false;
    ignoreOfferRef.current = false;
    hasSentInitialOfferRef.current = false;
    peerConnectedRef.current = false;
    pendingIceRef.current = [];

    if (wsPingTimerRef.current) {
      clearInterval(wsPingTimerRef.current);
      wsPingTimerRef.current = null;
    }
    if (wsRetryTimerRef.current) {
      clearTimeout(wsRetryTimerRef.current);
      wsRetryTimerRef.current = null;
    }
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
      const pc = pcRef.current;
      pc.onicecandidate = null;
      pc.ontrack = null;
      pc.onconnectionstatechange = null;
      pc.oniceconnectionstatechange = null;
      try {
        pc.close();
      } catch {
        // ignore
      }
      pcRef.current = null;
    }
    if (wsRef.current) {
      const ws = wsRef.current;
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        ws.close();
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
          { method: "POST", body: fd, headers: tunnelHeaders() }
        );
        if (res.ok) {
          const data = await res.json();
          setChunksSent((c) => c + 1);
          if (data.status === "COMPLETED") {
            setAsrNote(`Analysed (${data.engine || "ASR"})`);
          } else if (data.status === "FAILED" || data.status === "TRANSCRIPTION_PENDING") {
            setAsrNote(data.note || "Transcription unavailable");
          } else if (data.note) {
            setAsrNote(data.note);
          }
        } else {
          setAsrNote(`Upload failed (${res.status})`);
        }
      } catch {
        setAsrNote("Network hiccup while sending audio chunk");
      }
    },
    [assignmentId, token, roleParam]
  );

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
    cleanup();
    setError("");
    setPeerDisconnectedMsg("");
    setCallSeconds(0);
    setMuted(false);
    setCallState("connecting");

    if (remoteAudioRef.current) {
      remoteAudioRef.current.muted = false;
      remoteAudioRef.current.volume = 1;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCallState("idle");
      setError(
        "Microphone API is blocked on insecure HTTP. Open this booth over HTTPS (e.g., Cloudflare Tunnel) so browsers allow microphone access."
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
    activeCallRef.current = true;
    const isPolite = roleParam === "visitor";

    const pc = new RTCPeerConnection({
      iceServers,
      iceCandidatePoolSize: 4,
    });
    pcRef.current = pc;
    stream.getAudioTracks().forEach((track) => pc.addTrack(track, stream));

    pc.ontrack = (event) => {
      const remoteStream = (event.streams && event.streams[0]) || new MediaStream([event.track]);
      if (remoteAudioRef.current) {
        remoteAudioRef.current.srcObject = remoteStream;
        remoteAudioRef.current.muted = false;
        remoteAudioRef.current.volume = 1;
        remoteAudioRef.current
          .play()
          .then(() => setRemoteNeedsTap(false))
          .catch(() => setRemoteNeedsTap(true));
      }
    };

    const sendSignal = (payload: Record<string, unknown>) => {
      const activeWs = wsRef.current;
      if (activeWs && activeWs.readyState === WebSocket.OPEN) {
        activeWs.send(JSON.stringify(payload));
      }
    };

    pc.onicecandidate = (ev) => {
      if (ev.candidate) {
        sendSignal({ type: "webrtc.ice", candidate: ev.candidate.toJSON() });
      }
    };

    const flushPendingIce = async () => {
      while (pendingIceRef.current.length > 0 && pc.remoteDescription) {
        const cand = pendingIceRef.current.shift();
        if (cand) {
          try {
            await pc.addIceCandidate(new RTCIceCandidate(cand));
          } catch {
            // ignore stale candidate
          }
        }
      }
    };

    const sendOffer = async (iceRestart = false) => {
      if (!activeCallRef.current || pc.signalingState === "closed") return;
      if (makingOfferRef.current || pc.signalingState !== "stable") return;
      makingOfferRef.current = true;
      try {
        const offer = await pc.createOffer(iceRestart ? { iceRestart: true } : undefined);
        if (!activeCallRef.current || pc.signalingState !== "stable") return;
        await pc.setLocalDescription(offer);
        sendSignal({
          type: "webrtc.offer",
          sdp: pc.localDescription ? pc.localDescription.toJSON() : offer,
        });
      } finally {
        makingOfferRef.current = false;
      }
    };

    const triggerIceRestart = () => {
      if (!activeCallRef.current || roleParam !== "prisoner" || !peerConnectedRef.current) return;
      const now = Date.now();
      if (now - lastIceRestartMsRef.current < 3500) return;
      lastIceRestartMsRef.current = now;
      void sendOffer(true).catch(() => {});
    };

    const syncConnectionUi = () => {
      if (!activeCallRef.current) return;
      const conn = pc.connectionState;
      const ice = pc.iceConnectionState;
      if (conn === "connected" || ice === "connected" || ice === "completed") {
        setCallState("connected");
        setPeerDisconnectedMsg("");
        setError("");
        if (remoteAudioRef.current && remoteAudioRef.current.paused && remoteAudioRef.current.srcObject) {
          remoteAudioRef.current.play().catch(() => setRemoteNeedsTap(true));
        }
      } else if (conn === "failed" || ice === "failed") {
        setCallState("waiting");
        triggerIceRestart();
      } else if (conn === "disconnected" || ice === "disconnected") {
        setCallState("waiting");
      }
    };

    pc.onconnectionstatechange = syncConnectionUi;
    pc.oniceconnectionstatechange = syncConnectionUi;

    const connectSignaling = () => {
      if (!activeCallRef.current) return;
      const ws = new WebSocket(
        `${WS_BASE}/ws/call/${encodeURIComponent(assignmentId)}?role=${roleParam}&token=${encodeURIComponent(token)}`
      );
      wsRef.current = ws;

      ws.onopen = () => {
        if (!activeCallRef.current) {
          ws.close();
          return;
        }
        setError("");
        if (pc.connectionState !== "connected" && pc.iceConnectionState !== "connected") {
          setCallState("waiting");
        }
        if (wsPingTimerRef.current) clearInterval(wsPingTimerRef.current);
        wsPingTimerRef.current = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "ping" }));
          }
        }, 20000);
        if (monitoringAllowedRef.current && !recordingActiveRef.current) {
          startChunkCycle(stream);
        }
      };

      ws.onmessage = async (event) => {
        try {
          const data = JSON.parse(event.data);
          if (!data || !data.type || data.type === "pong") return;

          if (data.type === "call.state") {
            const otherOn =
              roleParam === "prisoner" ? Boolean(data.visitor_connected) : Boolean(data.prisoner_connected);
            peerConnectedRef.current = otherOn;
            setPeerConnected(otherOn);
            if (
              otherOn &&
              roleParam === "prisoner" &&
              !hasSentInitialOfferRef.current &&
              pc.signalingState === "stable"
            ) {
              hasSentInitialOfferRef.current = true;
              await sendOffer(Boolean(pc.remoteDescription));
            }
          } else if (data.type === "peer.joined") {
            peerConnectedRef.current = true;
            setPeerConnected(true);
            setPeerDisconnectedMsg("");
            if (
              roleParam === "prisoner" &&
              !hasSentInitialOfferRef.current &&
              pc.signalingState === "stable"
            ) {
              hasSentInitialOfferRef.current = true;
              await sendOffer(Boolean(pc.remoteDescription));
            }
          } else if (data.type === "peer.left") {
            peerConnectedRef.current = false;
            setPeerConnected(false);
            hasSentInitialOfferRef.current = false;
            pendingIceRef.current = [];
            setPeerDisconnectedMsg("Other participant disconnected — waiting for them to rejoin…");
            setCallState("waiting");
          } else if (data.type === "webrtc.offer" && data.sdp) {
            const offerCollision = makingOfferRef.current || pc.signalingState !== "stable";
            ignoreOfferRef.current = !isPolite && offerCollision;
            if (ignoreOfferRef.current) return;
            if (offerCollision && isPolite) {
              await pc.setLocalDescription({ type: "rollback" });
            }
            await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
            await flushPendingIce();
            const answer = await pc.createAnswer();
            await pc.setLocalDescription(answer);
            sendSignal({
              type: "webrtc.answer",
              sdp: pc.localDescription ? pc.localDescription.toJSON() : answer,
            });
          } else if (data.type === "webrtc.answer" && data.sdp) {
            if (pc.signalingState === "have-local-offer") {
              await pc.setRemoteDescription(new RTCSessionDescription(data.sdp));
              await flushPendingIce();
            }
          } else if (data.type === "webrtc.ice" && data.candidate) {
            if (ignoreOfferRef.current) return;
            if (pc.remoteDescription) {
              try {
                await pc.addIceCandidate(new RTCIceCandidate(data.candidate));
              } catch {
                // ignore stale candidate
              }
            } else {
              pendingIceRef.current.push(data.candidate);
            }
          } else if (data.type === "call.ended") {
            cleanup();
            setCallState("ended");
            if (onCallEnded) {
              setTimeout(() => onCallEnded(), 3500);
            }
          } else if (data.type === "call.reassigned") {
            if (data.message) setReassignNotice(String(data.message));
            setAssignment((prev) =>
              prev
                ? {
                    ...prev,
                    room_number: data.room_number || prev.room_number,
                    room_location: data.room_location || prev.room_location,
                    constable_name: data.constable_name || prev.constable_name,
                  }
                : prev
            );
          }
        } catch (err) {
          setAsrNote(err instanceof Error ? err.message : "Signaling hiccup");
        }
      };

      ws.onerror = () => {
        if (activeCallRef.current) {
          setError("Signaling connection hiccup — retrying…");
        }
      };

      ws.onclose = (ev) => {
        if (wsPingTimerRef.current) {
          clearInterval(wsPingTimerRef.current);
          wsPingTimerRef.current = null;
        }
        if (ev.code === 4009) {
          cleanup();
          setCallState("idle");
          setError("This booth was opened in another tab or window.");
          return;
        }
        if (ev.code === 4401 || ev.code === 4403) {
          cleanup();
          setCallState("idle");
          setError("Call link expired or unauthorized. Refresh the page or ask Super Admin for a new link.");
          return;
        }
        if (activeCallRef.current) {
          hasSentInitialOfferRef.current = false;
          wsRetryTimerRef.current = setTimeout(() => {
            if (activeCallRef.current) connectSignaling();
          }, 2000);
        }
      };
    };

    connectSignaling();
  }

  function toggleMute() {
    const next = !muted;
    setMuted(next);
    if (localStreamRef.current) {
      localStreamRef.current.getAudioTracks().forEach((tr) => {
        tr.enabled = !next;
      });
    }
  }

  async function endCall() {
    cleanup();
    setCallState("ended");
    if (assignmentId && token) {
      try {
        await fetch(
          `${API_BASE}/calls/${encodeURIComponent(assignmentId)}/stop?token=${encodeURIComponent(token)}`,
          { method: "POST", headers: tunnelHeaders() }
        );
      } catch {
        // ignore network hiccup on hangup
      }
    }
    if (onCallEnded) {
      setTimeout(() => onCallEnded(), 3500);
    }
  }

  async function requestHelp() {
    if (!assignmentId || !token || helpBusy) return;
    setHelpBusy(true);
    try {
      await fetch(
        `${API_BASE}/calls/${encodeURIComponent(assignmentId)}/help?token=${encodeURIComponent(token)}`,
        { method: "POST", headers: tunnelHeaders() }
      );
      setHelpNotice(t.helpSent);
      speakAction(t.speakHelp, uiLang);
    } catch {
      setError("Could not send help alert.");
    } finally {
      setHelpBusy(false);
    }
  }

  function unlockAudio() {
    if (remoteAudioRef.current) {
      remoteAudioRef.current.play().then(() => setRemoteNeedsTap(false)).catch(() => {});
    }
  }

  const isPrisoner = roleParam === "prisoner";
  const displayName = isPrisoner
    ? assignment?.prisoner_name || "Prisoner Booth"
    : assignment?.visitor_name || "Visitor Booth";
  const initials = displayName
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase() || "")
    .join("") || (isPrisoner ? "PB" : "VB");
  const counterpartName = isPrisoner
    ? assignment?.visitor_name || "Visitor"
    : assignment?.prisoner_name || "Prisoner";
  const timerText = `${String(Math.floor(callSeconds / 60)).padStart(2, "0")}:${String(callSeconds % 60).padStart(2, "0")}`;
  const isRinging = callState === "connecting" || callState === "waiting" || (callState === "idle" && peerConnected);
  const avatarGradient = isPrisoner
    ? "from-[#1D4ED8] via-[#2563EB] to-[#3B82F6]"
    : "from-[#0EA5E9] via-[#2563EB] to-[#4F46E5]";

  return (
    <div className="min-h-screen bg-gradient-to-br from-[#05070B] via-[#0B1222] to-[#111111] text-white flex flex-col justify-between p-5">
      <audio ref={remoteAudioRef} autoPlay playsInline className="w-0 h-0 opacity-0 pointer-events-none absolute" />
    <div className="min-h-screen w-full bg-[#090D16] sm:bg-gradient-to-br sm:from-[#0B1120] sm:via-[#111827] sm:to-[#0F172A] text-white flex items-center justify-center sm:p-6">
      <audio ref={remoteAudioRef} autoPlay playsInline className="hidden" />

      {/* Authentic Mobile Phone Call Frame (edge-to-edge on real phones, sleek handset on desktop) */}
      <div className="relative w-full min-h-screen sm:min-h-[760px] sm:max-w-[392px] sm:rounded-[44px] sm:border sm:border-white/15 sm:shadow-[0_32px_90px_-18px_rgba(0,0,0,0.85),0_0_0_1px_rgba(255,255,255,0.06)] bg-gradient-to-b from-[#0F172A] via-[#0B1222] to-[#050811] overflow-hidden flex flex-col justify-between px-6 pt-4 pb-8">
        {/* Ambient Soft Glow behind Avatar */}
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute -top-20 left-1/2 -translate-x-1/2 w-[340px] h-[340px] rounded-full blur-[90px] transition-opacity duration-700 ${
            callState === "connected"
              ? "bg-emerald-500/25 opacity-100"
              : isRinging
                ? "bg-blue-500/30 opacity-100"
                : "bg-indigo-500/15 opacity-70"
          }`}
        />

        {/* Top Phone Status + Dynamic Island + Minimal Controls */}
        <div className="relative z-10 space-y-3">
          <div className="hidden sm:flex justify-center pt-0.5 pb-1">
            <span className="w-24 h-5 rounded-full bg-black/75 border border-white/10 flex items-center justify-end pr-2">
              <span className="w-2 h-2 rounded-full bg-emerald-500/70" />
            </span>
          </div>

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-7 h-7 rounded-lg bg-[#1D4ED8] flex items-center justify-center shrink-0 shadow-sm">
                <Shield className="w-4 h-4 text-white" />
              </span>
              <div className="min-w-0 leading-tight">
                <div className="text-[12px] font-bold tracking-tight text-white">
                  PRISON360
                </div>
                <div className="text-[10px] font-medium text-slate-400 truncate">
                  {assignment ? `Room ${assignment.room_number}` : t.subtitle}
                  {" · "}
                  {isPrisoner ? "Prisoner" : "Visitor"}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => setVoiceGuide((v) => !v)}
                className="w-8 h-8 rounded-full bg-white/10 hover:bg-white/20 flex items-center justify-center transition cursor-pointer"
                title={voiceGuide ? "Mute ringtone & voice" : "Unmute ringtone & voice"}
                aria-label={voiceGuide ? "Mute ringtone" : "Unmute ringtone"}
              >
                {voiceGuide ? (
                  <Volume2 className="w-3.5 h-3.5 text-emerald-300" />
                ) : (
                  <VolumeX className="w-3.5 h-3.5 text-slate-400" />
                )}
              </button>
              <button
                type="button"
                onClick={() => setUiLang((l) => (l === "en" ? "kn" : "en"))}
                className="h-8 px-2.5 rounded-full bg-white/10 hover:bg-white/20 text-[11px] font-bold text-white transition cursor-pointer"
                title="Switch language"
              >
                {uiLang === "en" ? "ಕನ್ನಡ" : "EN"}
              </button>
            </div>
          </div>
        </div>

        {/* Center Contact Identity + Ringing Ripples + Live Call Timer */}
        <div className="relative z-10 flex-1 flex flex-col items-center justify-center text-center py-6 space-y-5">
          {/* Compact Contextual Alerts */}
          <div className="w-full space-y-2 empty:hidden">
            {isLegalVisit && !monitoringAllowed && (
              <div className="px-3 py-2 rounded-2xl bg-emerald-500/15 border border-emerald-400/35 text-[11.5px] text-emerald-100 text-left flex gap-2">
                <Shield className="w-3.5 h-3.5 shrink-0 mt-0.5 text-emerald-300" />
                <span>{t.legalBanner}</span>
              </div>
            )}
            {reassignNotice && (
              <div className="px-3 py-2 rounded-2xl bg-amber-500/15 border border-amber-400/35 text-[11.5px] text-amber-100 text-left flex gap-2">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-300" />
                <span>{reassignNotice}</span>
              </div>
            )}
            {helpNotice && (
              <div className="px-3 py-2 rounded-2xl bg-blue-500/20 border border-blue-400/40 text-[11.5px] text-blue-100">
                {helpNotice}
              </div>
            )}
            {insecureHttp && (
              <div className="px-3 py-2 rounded-2xl bg-amber-500/15 border border-amber-400/35 text-[11.5px] text-amber-100 text-left flex gap-2">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5 text-amber-300" />
                <span>Open via <strong>HTTPS</strong> so your browser allows microphone access.</span>
              </div>
            )}
            {peerDisconnectedMsg && callState !== "ended" && (
              <div className="px-3 py-2 rounded-2xl bg-amber-500/20 border border-amber-400/40 text-[11.5px] text-amber-100">
                {peerDisconnectedMsg}
              </div>
            )}
            {error && (
              <div className="px-3 py-2 rounded-2xl bg-rose-500/20 border border-rose-400/40 text-[11.5px] text-rose-100">
                {error}
              </div>
            )}
          </div>

          {/* Caller Avatar with Real Concentric Phone Ring Ripples */}
          <div className="relative flex items-center justify-center my-2">
            {(isRinging || callState === "connected") && (
              <>
                <span
                  aria-hidden="true"
                  className={`absolute w-32 h-32 rounded-full border ${
                    callState === "connected" ? "border-emerald-400/45" : "border-blue-400/50"
                  } animate-ping`}
                  style={{ animationDuration: "2.1s" }}
                />
                <span
                  aria-hidden="true"
                  className={`absolute w-40 h-40 rounded-full border ${
                    callState === "connected" ? "border-emerald-400/25" : "border-blue-400/25"
                  } animate-ping`}
                  style={{ animationDuration: "2.1s", animationDelay: "0.7s" }}
                />
              </>
            )}
            <div
              className={`relative w-28 h-28 rounded-full bg-gradient-to-br ${avatarGradient} flex items-center justify-center text-[34px] font-extrabold tracking-tight text-white shadow-[0_18px_45px_-12px_rgba(37,99,235,0.65)] ring-4 ring-white/10`}
            >
              {initials}
            </div>
          </div>

          {/* Name + Status + Timer */}
          <div className="space-y-1.5">
            <h1 className="font-display text-[28px] font-bold tracking-[-0.025em] text-white leading-tight">
              {displayName}
            </h1>
            <div className="text-[13px] font-medium text-slate-400">
              {assignment ? `Call with ${counterpartName}` : t.subtitle}
            </div>

            {callState === "connected" ? (
              <div className="pt-2 space-y-2">
                <div className="font-mono text-[22px] font-semibold tracking-wider text-emerald-300 tabular-nums">
                  {timerText}
                </div>
                <div className="flex items-end justify-center gap-1 h-4">
                  <span className="w-1 h-2 bg-emerald-400 rounded-full animate-p360-bar" style={{ animationDelay: "0ms" }} />
                  <span className="w-1 h-4 bg-emerald-400 rounded-full animate-p360-bar" style={{ animationDelay: "140ms" }} />
                  <span className="w-1 h-3 bg-emerald-300 rounded-full animate-p360-bar" style={{ animationDelay: "280ms" }} />
                  <span className="w-1 h-4 bg-emerald-400 rounded-full animate-p360-bar" style={{ animationDelay: "180ms" }} />
                  <span className="w-1 h-2 bg-emerald-300 rounded-full animate-p360-bar" style={{ animationDelay: "320ms" }} />
                </div>
              </div>
            ) : (
              <div className="pt-1.5 inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-white/[0.08] border border-white/10 text-[12.5px] font-medium text-slate-200">
                <Radio
                  className={`w-3.5 h-3.5 ${
                    isRinging ? "text-blue-400 animate-pulse" : "text-slate-400"
                  }`}
                />
                <span>
                  {callState === "idle" &&
                    (peerConnected
                      ? `${counterpartName} is calling…`
                      : t.idleHint)}
                  {callState === "connecting" && t.connecting}
                  {callState === "waiting" &&
                    (peerConnected ? t.connectingVoice : `Ringing ${counterpartName}…`)}
                  {callState === "ended" &&
                    (kioskMode ? "Call ended · Resetting…" : t.ended)}
                </span>
              </div>
            )}
          </div>

          {remoteNeedsTap && (
            <button
              type="button"
              onClick={unlockAudio}
              className="mt-2 px-5 py-2.5 rounded-full bg-blue-600 hover:bg-blue-500 text-white font-semibold text-[13px] inline-flex items-center gap-2 shadow-lg cursor-pointer"
            >
              <Volume2 className="w-4 h-4" /> {t.enableSpeaker}
            </button>
          )}
        </div>

        {/* Bottom Authentic iOS / Pixel Circular Call Keypad */}
        <div className="relative z-10 space-y-5 pt-2">
          {callState === "idle" || callState === "ended" ? (
            <div className="flex items-center justify-center gap-10">
              <div className="flex flex-col items-center gap-2">
                <button
                  type="button"
                  disabled={!token || helpBusy}
                  onClick={requestHelp}
                  className="w-14 h-14 rounded-full bg-white/10 hover:bg-white/20 border border-white/15 flex items-center justify-center text-amber-300 transition active:scale-95 disabled:opacity-40 cursor-pointer"
                  aria-label={t.needHelp}
                >
                  <HelpCircle className="w-6 h-6" />
                </button>
                <span className="text-[11.5px] font-medium text-slate-300">Help</span>
              </div>

              <div className="flex flex-col items-center gap-2">
                <button
                  type="button"
                  onClick={joinCall}
                  disabled={!token}
                  className={`relative w-[74px] h-[74px] rounded-full bg-gradient-to-br from-emerald-400 to-emerald-600 hover:brightness-110 disabled:opacity-45 text-white flex items-center justify-center shadow-[0_14px_34px_-8px_rgba(16,185,129,0.75)] transition active:scale-95 cursor-pointer ${
                    callState === "idle" && peerConnected ? "animate-bounce" : ""
                  }`}
                  aria-label={callState === "ended" ? t.rejoinCall : t.startCall}
                >
                  <Phone className="w-8 h-8 fill-white/15" />
                </button>
                <span className="text-[12px] font-semibold text-emerald-300">
                  {callState === "ended"
                    ? "Call Again"
                    : peerConnected
                      ? "Answer"
                      : "Call"}
                </span>
              </div>
            </div>
          ) : (
            <div className="space-y-6">
              <div className="grid grid-cols-3 gap-4 justify-items-center">
                <div className="flex flex-col items-center gap-1.5">
                  <button
                    type="button"
                    onClick={toggleMute}
                    className={`w-16 h-16 rounded-full flex items-center justify-center transition active:scale-95 cursor-pointer ${
                      muted
                        ? "bg-white text-slate-900 shadow-lg"
                        : "bg-white/[0.12] hover:bg-white/[0.2] text-white border border-white/15"
                    }`}
                    aria-label={muted ? t.unmute : t.mute}
                  >
                    {muted ? <MicOff className="w-6 h-6" /> : <Mic className="w-6 h-6" />}
                  </button>
                  <span className="text-[11.5px] font-medium text-slate-300">
                    {muted ? t.unmute : t.mute}
                  </span>
                </div>

                <div className="flex flex-col items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      unlockAudio();
                      setVoiceGuide((v) => !v);
                    }}
                    className={`w-16 h-16 rounded-full flex items-center justify-center transition active:scale-95 cursor-pointer ${
                      voiceGuide
                        ? "bg-white/[0.22] text-white border border-white/25"
                        : "bg-white/[0.08] text-slate-400 border border-white/10"
                    }`}
                    aria-label="Speaker"
                  >
                    {voiceGuide ? <Volume2 className="w-6 h-6" /> : <VolumeX className="w-6 h-6" />}
                  </button>
                  <span className="text-[11.5px] font-medium text-slate-300">Speaker</span>
                </div>

                <div className="flex flex-col items-center gap-1.5">
                  <button
                    type="button"
                    disabled={!token || helpBusy}
                    onClick={requestHelp}
                    className="w-16 h-16 rounded-full bg-white/[0.12] hover:bg-amber-500/30 border border-white/15 flex items-center justify-center text-amber-300 transition active:scale-95 disabled:opacity-40 cursor-pointer"
                    aria-label={t.needHelp}
                  >
                    <HelpCircle className="w-6 h-6" />
                  </button>
                  <span className="text-[11.5px] font-medium text-slate-300">Help</span>
                </div>
              </div>

              <div className="flex flex-col items-center gap-2">
                <button
                  type="button"
                  onClick={endCall}
                  className="w-[74px] h-[74px] rounded-full bg-gradient-to-br from-rose-500 to-red-600 hover:brightness-110 text-white flex items-center justify-center shadow-[0_14px_34px_-8px_rgba(225,29,72,0.8)] transition active:scale-95 cursor-pointer"
                  aria-label={t.endCall}
                >
                  <PhoneOff className="w-8 h-8" />
                </button>
                <span className="text-[11.5px] font-semibold text-rose-300">{t.endCall}</span>
              </div>
            </div>
          )}

          {/* Subtle Security Hint */}
          <div className="pt-1 text-center text-[10.5px] text-slate-500 flex items-center justify-center gap-1.5">
            <Shield className="w-3 h-3 text-blue-400/70 shrink-0" />
            <span>
              {assignment ? assignment.assignment_code : "PRISON360"} · Hardwired Booth Intercom (No Mobile Phones)
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
