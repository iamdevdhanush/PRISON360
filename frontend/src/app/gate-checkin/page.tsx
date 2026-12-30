"use client";

import React, { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { AlertCircle, CheckCircle2, Loader2, QrCode, Shield, UserCheck } from "lucide-react";
import { apiFetch } from "@/lib/api";

interface GatePassInfo {
  assignment_code: string;
  prisoner_code: string;
  prisoner_name: string;
  visitor_name: string;
  visitor_id_proof_type: string;
  room_number: string;
  room_location: string;
  constable_name: string;
  status: string;
  start_time: string;
  end_time: string;
  visitor_checked_in_at?: string | null;
}

function fmtIst(iso: string) {
  return new Date(iso).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function GateCheckinInner() {
  const searchParams = useSearchParams();
  const initialToken = searchParams.get("token") || "";
  const [token, setToken] = useState(initialToken);
  const [info, setInfo] = useState<GatePassInfo | null>(null);
  const [loading, setLoading] = useState(Boolean(initialToken));
  const [checkingIn, setCheckingIn] = useState(false);
  const [error, setError] = useState("");
  const [successMsg, setSuccessMsg] = useState("");

  async function lookupPass(t: string) {
    const clean = t.trim();
    if (!clean) return;
    setLoading(true);
    setError("");
    setSuccessMsg("");
    setInfo(null);
    try {
      const data = await apiFetch<GatePassInfo>(`/gate-pass/info?token=${encodeURIComponent(clean)}`);
      setInfo(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not verify gate pass.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (initialToken) {
      lookupPass(initialToken);
    }
  }, [initialToken]);

  async function handleCheckin() {
    if (!token.trim()) return;
    setCheckingIn(true);
    setError("");
    setSuccessMsg("");
    try {
      const data = await apiFetch<{ status: string; visitor_checked_in_at?: string; constable_notified?: string; room_number?: string }>(
        `/gate-pass/checkin?token=${encodeURIComponent(token.trim())}`,
        { method: "POST" }
      );
      if (data.status === "ALREADY_CHECKED_IN") {
        setSuccessMsg(
          data.visitor_checked_in_at
            ? `Visitor already checked in at ${fmtIst(data.visitor_checked_in_at)} IST.`
            : "Visitor already checked in."
        );
      } else {
        setSuccessMsg(
          `Checked in! Assigned constable ${data.constable_notified} has been notified to escort the prisoner to Room ${data.room_number}.`
        );
      }
      await lookupPass(token);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Check-in failed.");
    } finally {
      setCheckingIn(false);
    }
  }

  const alreadyIn = Boolean(info?.visitor_checked_in_at);
  const closed = info?.status === "COMPLETED" || info?.status === "CANCELLED";

  return (
    <div className="min-h-screen bg-[#F6F6F4] flex flex-col items-center justify-center p-4">
      <div className="w-full max-w-md bg-white border border-[#E2E8F0] rounded-lg shadow-lg overflow-hidden">
        <div className="bg-[#0F172A] text-white px-5 py-4 flex items-center gap-3">
          <div className="w-9 h-9 rounded bg-[#141414] border border-[#3B82F6]/50 flex items-center justify-center shrink-0">
            <Shield className="w-5 h-5 text-[#3B82F6]" />
          </div>
          <div>
            <div className="text-[11px] uppercase tracking-[0.12em] text-[#3B82F6] font-semibold">
              PRISON360 · Gate Security
            </div>
            <h1 className="text-[17px] font-bold leading-tight">Visitor Gate-Pass Check-In</h1>
          </div>
        </div>

        <div className="p-5 space-y-4">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              lookupPass(token);
            }}
            className="flex gap-2"
          >
            <div className="relative flex-1">
              <QrCode className="w-4 h-4 text-[#737373] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="Paste or scan Gate Pass token (GP-...)"
                className="w-full pl-9 pr-3 py-2 bg-[#F8FAFC] border border-[#CBD5E1] rounded-lg text-[13px] font-mono focus:bg-white focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>
            <button
              type="submit"
              disabled={loading || !token.trim()}
              className="px-3.5 py-2 bg-[#0F172A] hover:bg-[#1A1A1A] text-white text-[13px] font-semibold rounded disabled:opacity-50"
            >
              Verify
            </button>
          </form>

          {loading && (
            <div className="py-6 flex items-center justify-center gap-2 text-[13px] text-[#525252]">
              <Loader2 className="w-4 h-4 animate-spin" /> Verifying gate pass…
            </div>
          )}

          {error && (
            <div className="p-3 rounded bg-[#FDF3F3] border border-[#EAC6C6] text-[12.5px] text-[#8A2424] flex items-start gap-2">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div className="p-3 rounded bg-[#EAF3ED] border border-[#B6D6C1] text-[12.5px] text-[#254C33] flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{successMsg}</span>
            </div>
          )}

          {info && (
            <div className="space-y-3 border border-[#E5E5E0] bg-[#FAF9F5] rounded-lg p-4 text-[13px]">
              <div className="flex items-center justify-between border-b border-[#E5E5E0] pb-2">
                <span className="font-mono font-bold text-[#0F172A]">{info.assignment_code}</span>
                <span className="px-2 py-0.5 text-[11px] font-semibold rounded bg-[#0F172A] text-white">
                  {info.status}
                </span>
              </div>
              <div className="grid grid-cols-2 gap-2.5 text-[12.5px]">
                <div>
                  <div className="text-[10.5px] uppercase tracking-wider text-[#737373] font-semibold">Visitor</div>
                  <div className="font-semibold text-[#0F172A]">{info.visitor_name}</div>
                  <div className="text-[11px] text-[#525252]">ID: {info.visitor_id_proof_type}</div>
                </div>
                <div>
                  <div className="text-[10.5px] uppercase tracking-wider text-[#737373] font-semibold">Prisoner</div>
                  <div className="font-semibold text-[#0F172A]">{info.prisoner_name}</div>
                  <div className="text-[11px] font-mono text-[#525252]">{info.prisoner_code}</div>
                </div>
                <div>
                  <div className="text-[10.5px] uppercase tracking-wider text-[#737373] font-semibold">Booth / Room</div>
                  <div className="font-semibold text-[#0F172A]">Room {info.room_number}</div>
                  <div className="text-[11px] text-[#525252]">{info.room_location}</div>
                </div>
                <div>
                  <div className="text-[10.5px] uppercase tracking-wider text-[#737373] font-semibold">Escort Constable</div>
                  <div className="font-semibold text-[#0F172A]">{info.constable_name}</div>
                </div>
              </div>
              <div className="pt-2 border-t border-[#E5E5E0] text-[12px] text-[#525252]">
                <strong>Visit Slot:</strong> {fmtIst(info.start_time)} –{" "}
                {new Date(info.end_time).toLocaleTimeString("en-IN", {
                  timeZone: "Asia/Kolkata",
                  hour: "2-digit",
                  minute: "2-digit",
                })}{" "}
                IST
              </div>

              {alreadyIn ? (
                <div className="p-2.5 rounded bg-[#EAF3ED] text-[#254C33] text-[12.5px] font-semibold flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4" />
                  Visitor Arrived at Gate: {fmtIst(info.visitor_checked_in_at!)} IST
                </div>
              ) : (
                <button
                  type="button"
                  disabled={checkingIn || closed}
                  onClick={handleCheckin}
                  className="w-full py-2.5 px-4 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 text-white font-semibold rounded-lg flex items-center justify-center gap-2 transition-colors"
                >
                  {checkingIn ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <UserCheck className="w-4 h-4 text-[#3B82F6]" />
                  )}
                  {closed ? `Visit ${info.status}` : "Visitor Arrived at Gate — Alert Constable"}
                </button>
              )}
            </div>
          )}

          <p className="text-[11px] text-[#737373] text-center">
            Verify visitor physical ID proof against the displayed ID type before confirming entry.
          </p>
        </div>
      </div>
    </div>
  );
}

export default function GateCheckinPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen bg-[#F6F6F4] flex items-center justify-center text-sm text-[#525252]">
          Loading Gate Check-In…
        </div>
      }
    >
      <GateCheckinInner />
    </Suspense>
  );
}
