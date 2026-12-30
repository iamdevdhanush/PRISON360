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

  return (
    <div className="min-h-screen bg-gradient-to-br from-[#05070B] via-[#0B1222] to-[#111111] text-white flex flex-col justify-between p-5">
      <audio ref={remoteAudioRef} autoPlay playsInline className="w-0 h-0 opacity-0 pointer-events-none absolute" />

      {/* Top Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3.5">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-[#1E1E1E] to-[#0B1120] border border-[#3B82F6]/45 flex items-center justify-center shrink-0">
            <Shield className="w-[18px] h-[18px] text-[#93C5FD]" />
          </div>
          <div>
            <div className="font-display text-[17px] font-extrabold leading-none">
              PRISON<span className="bg-gradient-to-r from-[#F1D58B] to-[#3B82F6] bg-clip-text text-transparent">360</span>
            </div>
            <div className="text-[10.5px] text-slate-400">
              {kioskMode ? "Fixed Booth Kiosk" : t.subtitle} {assignment ? `· ${assignment.assignment_code}` : ""}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setVoiceGuide((v) => !v)}
            className="px-2 py-1 rounded bg-white/10 hover:bg-white/15 text-[11px] font-semibold inline-flex items-center gap-1"
            title="Spoken instructions"
          >
            {voiceGuide ? <Volume2 className="w-3.5 h-3.5 text-[#E5B84B]" /> : <VolumeX className="w-3.5 h-3.5 text-slate-400" />}
            <span>{voiceGuide ? "Voice On" : "Voice Off"}</span>
          </button>
          <div className="inline-flex rounded bg-white/10 p-0.5 text-[11px] font-bold">
            <button
              type="button"
              onClick={() => setUiLang("en")}
              className={`px-2 py-0.5 rounded ${uiLang === "en" ? "bg-[#E5B84B] text-[#05070B]" : "text-slate-300"}`}
            >
              EN
            </button>
            <button
              type="button"
              onClick={() => setUiLang("kn")}
              className={`px-2 py-0.5 rounded ${uiLang === "kn" ? "bg-[#E5B84B] text-[#05070B]" : "text-slate-300"}`}
            >
              ಕನ್ನಡ
            </button>
          </div>
          <span
            className={`px-2.5 py-1 rounded-full text-[11px] font-bold uppercase tracking-wide ${
              isPrisoner
                ? "bg-gradient-to-r from-[#93C5FD] to-[#C9962B] text-[#05070B]"
                : "bg-gradient-to-r from-blue-500 to-indigo-600 text-white"
            }`}
          >
            {isPrisoner ? t.prisonerBooth : t.visitorBooth}
          </span>
        </div>
      </div>

      {/* Main Call Panel */}
      <div className="max-w-sm w-full mx-auto my-5 space-y-4 text-center">
        {isLegalVisit && !monitoringAllowed && (
          <div className="p-3 rounded-xl bg-emerald-950/70 border border-emerald-400/50 text-[12.5px] text-emerald-100 text-left flex gap-2">
            <Shield className="w-4 h-4 shrink-0 mt-0.5 text-emerald-300" />
            <span>{t.legalBanner}</span>
          </div>
        )}

        {reassignNotice && (
          <div className="p-3 rounded-xl bg-amber-950/70 border border-amber-400/50 text-[12.5px] text-amber-100 text-left flex gap-2">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-300" />
            <span>{reassignNotice}</span>
          </div>
        )}

        {helpNotice && (
          <div className="p-3 rounded-xl bg-blue-950/70 border border-blue-400/50 text-[12.5px] text-blue-100">
            {helpNotice}
          </div>
        )}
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

        <div className="w-24 h-24 mx-auto rounded-full bg-gradient-to-br from-[#1E1E1E] to-[#0B1120] border-2 border-[#3B82F6]/80 shadow-[0_0_40px_-8px_rgba(212,168,67,0.45)] flex items-center justify-center relative">
          {callState === "connected" && (
            <span className="absolute inset-0 rounded-full border-2 border-emerald-400 animate-ping opacity-35" />
          )}
          <Phone className="w-10 h-10 text-[#93C5FD]" />
        </div>

        {peerDisconnectedMsg && callState !== "ended" && (
          <div className="p-3 rounded-lg bg-[#5A2D0C] border border-[#93C5FD]/60 text-[12px] text-[#FDE68A]">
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
              {assignment.prisoner_name && assignment.visitor_name ? (
                <span className="block text-[11px] text-slate-400 mt-0.5 font-sans">
                  {assignment.prisoner_name} ↔ {assignment.visitor_name}
                </span>
              ) : null}
            </div>
          )}
          <div className="inline-flex items-center gap-1.5 mt-2 px-3 py-1 rounded-full bg-white/[0.08] border border-white/10 text-[12px] font-semibold">
            <Radio className={`w-3.5 h-3.5 ${callState === "connected" ? "text-emerald-400" : "text-[#93C5FD]"}`} />
            {callState === "idle" && t.idleHint}
            {callState === "connecting" && t.connecting}
            {callState === "waiting" && (peerConnected ? t.connectingVoice : t.waitingPeer)}
            {callState === "connected" && `Live · ${String(Math.floor(callSeconds / 60)).padStart(2, "0")}:${String(callSeconds % 60).padStart(2, "0")}`}
            {callState === "ended" && (kioskMode ? "Call ended — resetting booth…" : t.ended)}
          </div>
        </div>

        {remoteNeedsTap && (
          <button
            type="button"
            onClick={unlockAudio}
            className="w-full py-3 rounded-xl bg-gradient-to-r from-blue-600 to-indigo-600 text-white font-semibold text-[14px] inline-flex items-center justify-center gap-2"
          >
            <Volume2 className="w-5 h-5" /> {t.enableSpeaker}
          </button>
        )}

        {/* 4 Large Touch Booth Controls */}
        <div className="pt-2 space-y-3">
          {callState === "idle" || callState === "ended" ? (
            <button
              type="button"
              onClick={joinCall}
              disabled={!token}
              className="w-full py-4 px-6 rounded-2xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:brightness-110 disabled:opacity-50 text-white font-bold text-[17px] inline-flex items-center justify-center gap-2.5 shadow-lg transition cursor-pointer"
            >
              <Phone className="w-6 h-6" />
              {callState === "ended" ? t.rejoinCall : t.startCall}
            </button>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <button
                type="button"
                onClick={toggleMute}
                className={`py-4 px-4 rounded-2xl font-bold text-[15px] inline-flex items-center justify-center gap-2 transition cursor-pointer ${
                  muted ? "bg-amber-400 text-slate-950" : "bg-white/15 text-white border border-white/25"
                }`}
                aria-label={muted ? t.unmute : t.mute}
              >
                {muted ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
                <span>{muted ? t.unmute : t.mute}</span>
              </button>
              <button
                type="button"
                onClick={endCall}
                className="py-4 px-4 rounded-2xl bg-gradient-to-r from-rose-600 to-red-700 hover:brightness-110 text-white font-bold text-[15px] inline-flex items-center justify-center gap-2 shadow-lg transition cursor-pointer"
              >
                <PhoneOff className="w-5 h-5" /> {t.endCall}
              </button>
            </div>
          )}

          <button
            type="button"
            disabled={!token || helpBusy}
            onClick={requestHelp}
            className="w-full py-3.5 px-5 rounded-2xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 text-amber-200 font-bold text-[15px] inline-flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-50"
          >
            <HelpCircle className="w-5 h-5" /> {t.needHelp}
          </button>

          {monitoringAllowed && (
            <div className="text-[11px] text-slate-400 pt-1">
              Clips: {chunksSent} · {asrNote || "Auto language"}
            </div>
          )}
        </div>
      </div>

      {/* Footer */}
      <div className="border-t border-white/10 pt-3 text-center text-[11px] text-slate-400 flex items-center justify-center gap-1.5">
        <Shield className="w-3.5 h-3.5 text-[#93C5FD] shrink-0" />
        <span>Use earpiece on one phone to avoid echo.</span>
      </div>
    </div>
  );
}
