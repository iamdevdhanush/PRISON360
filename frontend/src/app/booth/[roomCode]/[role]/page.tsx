"use client";

import React, { useCallback, useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { Clock, MonitorSmartphone, Radio, RefreshCw, Shield } from "lucide-react";
import { API_BASE, tunnelHeaders, WS_BASE } from "@/lib/api";
import { BoothCallTerminal, type CallAssignment } from "@/components/BoothCallTerminal";

interface BoothActiveRes {
  active: boolean;
  role: "prisoner" | "visitor";
  room: {
    id: string;
    room_number: string;
    location: string;
  };
  token: string | null;
  assignment: CallAssignment | null;
}

const STANDBY_COPY = {
  en: {
    title: "Standby — Waiting for Next Visit",
    desc: "This fixed booth intercom terminal stays ready all day. As soon as an officer books or checks in a visit for this room, the call screen loads automatically.",
    prisonerLabel: "Prisoner Booth Terminal",
    visitorLabel: "Visitor Booth Terminal",
    refresh: "Check Now",
  },
  kn: {
    title: "ಸಿದ್ಧ ಸ್ಥಿತಿ — ಮುಂದಿನ ಭೇಟಿಗಾಗಿ ಕಾಯಲಾಗುತ್ತಿದೆ",
    desc: "ಈ ಬೂತ್ ಫೋನ್ ದಿನಪೂರ್ತಿ ಸಿದ್ಧವಾಗಿರುತ್ತದೆ. ಅಧಿಕಾರಿಗಳು ಈ ಕೊಠಡಿಗೆ ಭೇಟಿಯನ್ನು ನಿಗದಿಪಡಿಸಿದ ತಕ್ಷಣ ಕರೆ ಪರದೆ ತಾನಾಗಿಯೇ ತೆರೆಯುತ್ತದೆ.",
    prisonerLabel: "ಖೈದಿ ಬೂತ್ ಟರ್ಮಿನಲ್",
    visitorLabel: "ಸಂದರ್ಶಕರ ಬೂತ್ ಟರ್ಮಿನಲ್",
    refresh: "ಪರಿಶೀಲಿಸಿ",
  },
} as const;

export default function FixedBoothKioskPage() {
  const params = useParams<{ roomCode: string; role: string }>();
  const roomCode = decodeURIComponent(params?.roomCode || "MR-01");
  const role: "prisoner" | "visitor" =
    (params?.role || "prisoner").toLowerCase() === "visitor" ? "visitor" : "prisoner";

  const [state, setState] = useState<BoothActiveRes | null>(null);
  const [error, setError] = useState("");
  const [wsLive, setWsLive] = useState(false);
  const [uiLang, setUiLang] = useState<"en" | "kn">("en");
  const [clockIst, setClockIst] = useState("");

  const fetchActive = useCallback(async () => {
    try {
      const res = await fetch(
        `${API_BASE}/calls/booth/${encodeURIComponent(roomCode)}/active?role=${role}`,
        { cache: "no-store", headers: tunnelHeaders() }
      );
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        throw new Error(j.detail || `Booth check failed (${res.status})`);
      }
      const data: BoothActiveRes = await res.json();
      setState(data);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not reach booth server.");
    }
  }, [roomCode, role]);

  useEffect(() => {
    void fetchActive();
    const poll = setInterval(() => {
      void fetchActive();
    }, 10000);
    return () => clearInterval(poll);
  }, [fetchActive]);

  useEffect(() => {
    let ws: WebSocket | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let pingTimer: ReturnType<typeof setInterval> | null = null;
    let closed = false;

    const connect = () => {
      if (closed) return;
      ws = new WebSocket(`${WS_BASE}/ws/booth/${encodeURIComponent(roomCode)}`);
      ws.onopen = () => {
        setWsLive(true);
        void fetchActive();
        if (pingTimer) clearInterval(pingTimer);
        pingTimer = setInterval(() => {
          if (ws && ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: "ping" }));
          }
        }, 20000);
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data);
          if (msg?.type === "booth.refresh") {
            void fetchActive();
          }
        } catch {
          // ignore malformed messages
        }
      };
      ws.onclose = () => {
        setWsLive(false);
        if (pingTimer) {
          clearInterval(pingTimer);
          pingTimer = null;
        }
        if (!closed) {
          retryTimer = setTimeout(connect, 2500);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      if (pingTimer) clearInterval(pingTimer);
      if (retryTimer) clearTimeout(retryTimer);
      if (ws) ws.close();
    };
  }, [roomCode, fetchActive]);

  useEffect(() => {
    const updateClock = () => {
      setClockIst(
        new Date().toLocaleTimeString("en-IN", {
          timeZone: "Asia/Kolkata",
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
        })
      );
    };
    updateClock();
    const t = setInterval(updateClock, 1000);
    return () => clearInterval(t);
  }, []);

  if (state?.active && state.assignment && state.token) {
    return (
      <BoothCallTerminal
        key={state.assignment.id}
        assignmentId={state.assignment.id}
        role={role}
        token={state.token}
        kioskMode
        onCallEnded={() => {
          void fetchActive();
        }}
      />
    );
  }

  const copy = STANDBY_COPY[uiLang];
  const isPrisoner = role === "prisoner";

  return (
    <div className="min-h-screen bg-gradient-to-br from-[#05070B] via-[#0B1222] to-[#0F172A] text-white flex flex-col justify-between p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3.5">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-[#1E293B] to-[#0B1120] border border-[#D4A843]/45 flex items-center justify-center shrink-0">
            <Shield className="w-[18px] h-[18px] text-[#E5B84B]" />
          </div>
          <div>
            <div className="font-display text-[17px] font-extrabold leading-none">
              PRISON<span className="bg-gradient-to-r from-[#F1D58B] to-[#D4A843] bg-clip-text text-transparent">360</span>
            </div>
            <div className="text-[10.5px] text-slate-400">
              Room {state?.room?.room_number || roomCode} · {isPrisoner ? copy.prisonerLabel : copy.visitorLabel}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`px-2 py-0.5 rounded-full text-[11px] font-semibold inline-flex items-center gap-1 ${
              wsLive ? "bg-emerald-500/20 text-emerald-300" : "bg-amber-500/20 text-amber-200"
            }`}
          >
            <Radio className="w-3 h-3" /> {wsLive ? "Auto-Sync On" : "Reconnecting"}
          </span>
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
        </div>
      </div>

      <div className="max-w-md w-full mx-auto my-8 text-center space-y-5">
        <div className="w-24 h-24 mx-auto rounded-full bg-white/[0.06] border-2 border-[#D4A843]/60 flex items-center justify-center relative">
          <span className="absolute inset-0 rounded-full border border-[#D4A843]/40 animate-ping opacity-30" />
          <MonitorSmartphone className="w-10 h-10 text-[#E5B84B]" />
        </div>

        <div className="space-y-2">
          <span
            className={`inline-block px-3 py-1 rounded-full text-[11px] font-bold uppercase tracking-wide ${
              isPrisoner
                ? "bg-gradient-to-r from-[#E5B84B] to-[#C9962B] text-[#05070B]"
                : "bg-gradient-to-r from-blue-500 to-indigo-600 text-white"
            }`}
          >
            Room {state?.room?.room_number || roomCode} · {isPrisoner ? "Prisoner Side" : "Visitor Side"}
          </span>
          <h1 className="font-display text-2xl font-bold text-white pt-1">{copy.title}</h1>
          <p className="text-[13.5px] text-slate-300 leading-relaxed">{copy.desc}</p>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-red-950/70 border border-red-400/50 text-[12.5px] text-red-100">
            {error}
          </div>
        )}

        <div className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white/[0.05] border border-white/10 font-mono text-[14px] text-[#E5B84B]">
          <Clock className="w-4 h-4" />
          <span>{clockIst || "--:--:--"} IST</span>
        </div>

        <div>
          <button
            type="button"
            onClick={() => void fetchActive()}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white/10 hover:bg-white/15 text-[12.5px] font-semibold text-slate-200 transition cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" /> {copy.refresh}
          </button>
        </div>
      </div>

      <div className="border-t border-white/10 pt-3 text-center text-[11px] text-slate-400">
        Fixed Booth Terminal · Setup once per room · Zero per-visit links required
      </div>
    </div>
  );
}
