"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertCircle, ArrowLeft, CheckCircle2, ClipboardList, Loader2, ShieldCheck, Sparkles } from "lucide-react";
import { apiFetch } from "@/lib/api";

interface PrisonerOpt {
  id: string;
  prisoner_code: string;
  full_name: string;
  block_ward: string;
  cell_number: string;
}

interface VisitorOpt {
  id: string;
  visitor_code: string;
  full_name: string;
  relationship_type: string;
}

interface RoomOpt {
  id: string;
  room_number: string;
  location: string;
}

interface ConstableOpt {
  id: string;
  constable_code: string;
  full_name: string;
  badge_number: string;
}

interface AvailabilityRes {
  free_rooms: RoomOpt[];
  free_constables: ConstableOpt[];
  rooms_empty_reason?: string | null;
  constables_empty_reason?: string | null;
}

interface QuotaCheckRes {
  allowed: boolean;
  is_legal_exempt: boolean;
  used_this_week: number;
  limit: number;
  reason: string;
}

interface SuggestRes {
  recommended: {
    constable_id: string;
    constable_code: string;
    full_name: string;
    badge_number: string;
    reason: string;
    escorts_today: number;
  } | null;
  message: string;
}

function getDefaultIstSlot(): { date: string; time: string } {
  // Pick an upcoming slot in IST: at least 15 minutes from now, rounded up to the next 15-minute mark.
  const stepMs = 15 * 60 * 1000;
  const upcomingUtcMs = Math.ceil((Date.now() + stepMs) / stepMs) * stepMs;
  const istIso = new Date(upcomingUtcMs + 5.5 * 3600 * 1000).toISOString();
  return {
    date: istIso.slice(0, 10),
    time: istIso.slice(11, 16),
  };
}

export default function AllotVisitPage() {
  const router = useRouter();
  const [prisoners, setPrisoners] = useState<PrisonerOpt[]>([]);
  const [visitors, setVisitors] = useState<VisitorOpt[]>([]);
  const [loadingRecords, setLoadingRecords] = useState(true);
  const [recordsError, setRecordsError] = useState("");

  const [initialSlot] = useState(getDefaultIstSlot);
  const [prisonerId, setPrisonerId] = useState("");
  const [visitorId, setVisitorId] = useState("");
  const [visitDate, setVisitDate] = useState(initialSlot.date);
  const [startTimeStr, setStartTimeStr] = useState(initialSlot.time);
  const [duration, setDuration] = useState(30);

  const [availability, setAvailability] = useState<AvailabilityRes | null>(null);
  const [checking, setChecking] = useState(false);
  const [availabilityError, setAvailabilityError] = useState("");
  const [roomId, setRoomId] = useState("");
  const [constableId, setConstableId] = useState("");

  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [autoAllotting, setAutoAllotting] = useState(false);
  const [autoReason, setAutoReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [success, setSuccess] = useState("");

  const [quota, setQuota] = useState<QuotaCheckRes | null>(null);

  async function handleAutoAllot() {
    if (!visitDate || !startTimeStr || !duration) return;
    const parsed = new Date(`${visitDate}T${startTimeStr}:00+05:30`);
    if (Number.isNaN(parsed.getTime())) return;
    setAutoAllotting(true);
    setAutoReason("");
    setAvailabilityError("");
    try {
      const res = await apiFetch<{
        recommended_room: RoomOpt | null;
        recommended_constable: ConstableOpt | null;
        reason: string;
      }>(`/assignments/auto-recommend?start_time=${encodeURIComponent(parsed.toISOString())}&duration_minutes=${duration}`);
      if (res.recommended_room) setRoomId(res.recommended_room.id);
      if (res.recommended_constable) setConstableId(res.recommended_constable.id);
      setAutoReason(res.reason || "");
    } catch (err) {
      setAvailabilityError(err instanceof Error ? err.message : "Auto-allot failed.");
    } finally {
      setAutoAllotting(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    setLoadingRecords(true);
    setRecordsError("");
    Promise.all([
      apiFetch<PrisonerOpt[]>("/visit-prisoners?active_only=true"),
      apiFetch<VisitorOpt[]>("/visitors?active_only=true"),
    ])
      .then(([p, v]) => {
        if (cancelled) return;
        setPrisoners(Array.isArray(p) ? p : []);
        setVisitors(Array.isArray(v) ? v : []);
      })
      .catch((err) => {
        if (cancelled) return;
        setRecordsError(err instanceof Error ? err.message : "Failed to load prisoners/visitors.");
      })
      .finally(() => {
        if (!cancelled) setLoadingRecords(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Reload free rooms & constables whenever date, start time, or duration changes
  useEffect(() => {
    if (!visitDate || !startTimeStr || !duration) return;
    let cancelled = false;
    const parsed = new Date(`${visitDate}T${startTimeStr}:00+05:30`);
    if (Number.isNaN(parsed.getTime())) return;
    const startIso = parsed.toISOString();
    setChecking(true);
    setAvailabilityError("");
    apiFetch<AvailabilityRes>(
      `/assignments/availability?start_time=${encodeURIComponent(startIso)}&duration_minutes=${duration}`
    )
      .then((res) => {
        if (cancelled) return;
        setAvailability(res);
        // Clear invalid selections automatically
        setRoomId((prev) => (res.free_rooms.some((r) => r.id === prev) ? prev : ""));
        setConstableId((prev) => (res.free_constables.some((c) => c.id === prev) ? prev : ""));
        setIdempotencyKey(crypto.randomUUID());
      })
      .catch((err) => {
        if (cancelled) return;
        setAvailability(null);
        setAvailabilityError(err instanceof Error ? err.message : "Failed to check availability.");
      })
      .finally(() => {
        if (!cancelled) setChecking(false);
      });
    return () => {
      cancelled = true;
    };
  }, [visitDate, startTimeStr, duration]);

  // Automatic prisoner visit quota check
  useEffect(() => {
    if (!prisonerId || !visitorId) {
      setQuota(null);
      return;
    }
    let cancelled = false;
    const parsed = visitDate && startTimeStr ? new Date(`${visitDate}T${startTimeStr}:00+05:30`) : null;
    const startParam = parsed && !Number.isNaN(parsed.getTime()) ? `&start_time=${encodeURIComponent(parsed.toISOString())}` : "";
    apiFetch<QuotaCheckRes>(
      `/assignments/quota-check?prisoner_id=${encodeURIComponent(prisonerId)}&visitor_id=${encodeURIComponent(visitorId)}${startParam}`
    )
      .then((res) => {
        if (!cancelled) setQuota(res);
      })
      .catch(() => {
        if (!cancelled) setQuota(null);
      });
    return () => {
      cancelled = true;
    };
  }, [prisonerId, visitorId, visitDate, startTimeStr]);

  const selectedPrisoner = prisoners.find((p) => p.id === prisonerId);
  const selectedVisitor = visitors.find((v) => v.id === visitorId);
  const selectedRoom = availability?.free_rooms.find((r) => r.id === roomId);
  const selectedConstable = availability?.free_constables.find((c) => c.id === constableId);

  const canConfirm = Boolean(
    prisonerId && visitorId && visitDate && startTimeStr && roomId && constableId && !submitting && (quota ? quota.allowed : true)
  );

  const displayError = submitError || recordsError || availabilityError;

  async function handleConfirm(e: React.FormEvent) {
    e.preventDefault();
    if (!canConfirm) return;
    setSubmitting(true);
    setSubmitError("");
    setSuccess("");
    try {
      const startIso = new Date(`${visitDate}T${startTimeStr}:00+05:30`).toISOString();
      const created = await apiFetch<{ assignment_code: string }>("/assignments", {
        method: "POST",
        body: JSON.stringify({
          prisoner_id: prisonerId,
          visitor_id: visitorId,
          constable_id: constableId,
          room_id: roomId,
          start_time: startIso,
          duration_minutes: duration,
          idempotency_key: idempotencyKey,
        }),
      });
      setSuccess(`Assignment ${created.assignment_code} confirmed and constable notified!`);
      setTimeout(() => router.push("/visits"), 1200);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Booking failed.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="max-w-4xl mx-auto space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-[24px] font-bold text-[#0F172A] flex items-center gap-2">
            <ClipboardList className="w-6 h-6 text-[#3B82F6]" /> Book Visit &amp; Allot Constable
          </h1>
          <p className="text-[13px] text-[#525252]">
            Select prisoner, visitor, and time slot (IST). Only available rooms and on-shift constables are shown.
          </p>
        </div>
        <Link
          href="/visits"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-[#E2E8F0] hover:border-[#0F172A]/40 rounded text-[12.5px] font-medium text-[#0F172A] self-start sm:self-auto"
        >
          <ArrowLeft className="w-3.5 h-3.5" /> Back to Visits
        </Link>
      </div>

      {displayError && (
        <div className="p-3.5 rounded bg-[#FDF3F3] border border-[#EAC6C6] text-[13px] text-[#8A2424] flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{displayError}</span>
        </div>
      )}
      {success && (
        <div className="p-3.5 rounded bg-[#F1F5F9] border border-[#3B82F6] text-[13px] text-[#0F172A] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 text-[#B88C28]" />
          <span className="font-medium">{success}</span>
        </div>
      )}

      <form onSubmit={handleConfirm} className="bg-white border border-[#E2E8F0] rounded-lg shadow-sm p-6 space-y-5">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* 1. Prisoner */}
          <div>
            <label className="block text-[12px] font-semibold text-[#0F172A] mb-1">
              1. Select Prisoner {loadingRecords && <span className="font-normal text-[#737373]">(loading…)</span>}
            </label>
            <select
              required
              disabled={loadingRecords}
              value={prisonerId}
              onChange={(e) => setPrisonerId(e.target.value)}
              className="w-full px-3 py-2 bg-[#F8F8F6] border border-[#D4D4CE] rounded text-[13px] disabled:opacity-60 focus:outline-none focus:border-[#0F172A]"
            >
              <option value="">{loadingRecords ? "Loading prisoners…" : "-- Choose Prisoner --"}</option>
              {prisoners.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.prisoner_code} — {p.full_name} (Block {p.block_ward || "-"} / Cell {p.cell_number || "-"})
                </option>
              ))}
            </select>
            {!loadingRecords && !recordsError && prisoners.length === 0 && (
              <p className="text-[11.5px] text-[#8A2424] mt-1">
                No active prisoners found. Add prisoners in{" "}
                <Link href="/visits/records" className="underline font-semibold">
                  Records &amp; Shifts
                </Link>{" "}
                first.
              </p>
            )}
          </div>

          {/* 2. Visitor */}
          <div>
            <label className="block text-[12px] font-semibold text-[#0F172A] mb-1">
              2. Select Visitor {loadingRecords && <span className="font-normal text-[#737373]">(loading…)</span>}
            </label>
            <select
              required
              disabled={loadingRecords}
              value={visitorId}
              onChange={(e) => setVisitorId(e.target.value)}
              className="w-full px-3 py-2 bg-[#F8F8F6] border border-[#D4D4CE] rounded text-[13px] disabled:opacity-60 focus:outline-none focus:border-[#0F172A]"
            >
              <option value="">{loadingRecords ? "Loading visitors…" : "-- Choose Visitor --"}</option>
              {visitors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.visitor_code} — {v.full_name} ({v.relationship_type})
                </option>
              ))}
            </select>
            {!loadingRecords && !recordsError && visitors.length === 0 && (
              <p className="text-[11.5px] text-[#8A2424] mt-1">
                No active visitors found. Add visitors in{" "}
                <Link href="/visits/records" className="underline font-semibold">
                  Records &amp; Shifts
                </Link>{" "}
                first.
              </p>
            )}
          </div>
        </div>

        {quota && (
          <div
            className={`p-3 rounded border text-[12.5px] flex items-center gap-2 ${
              quota.allowed
                ? quota.is_legal_exempt
                  ? "bg-[#FAF3D6] border-[#D9D3B8] text-[#5C4600]"
                  : "bg-[#EAF3ED] border-[#B6D6C1] text-[#254C33]"
                : "bg-[#FDF3F3] border-[#EAC6C6] text-[#8A2424]"
            }`}
          >
            {quota.allowed ? (
              <ShieldCheck className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>
              <strong>{quota.is_legal_exempt ? "Legal Exempt:" : quota.allowed ? "Quota OK:" : "Quota Blocked:"}</strong>{" "}
              {quota.reason}
            </span>
          </div>
        )}

        {/* 3. Date, Start Time, Duration */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-[#E5E5E0]">
          <div>
            <label className="block text-[12px] font-semibold text-[#0F172A] mb-1">3. Visit Date (IST)</label>
            <input
              type="date"
              required
              value={visitDate}
              onChange={(e) => setVisitDate(e.target.value)}
              className="w-full px-3 py-2 bg-[#F8F8F6] border border-[#D4D4CE] rounded text-[13px] focus:outline-none focus:border-[#0F172A]"
            />
          </div>
          <div>
            <label className="block text-[12px] font-semibold text-[#0F172A] mb-1">Start Time (IST)</label>
            <input
              type="time"
              required
              value={startTimeStr}
              onChange={(e) => setStartTimeStr(e.target.value)}
              className="w-full px-3 py-2 bg-[#F8F8F6] border border-[#D4D4CE] rounded text-[13px] focus:outline-none focus:border-[#0F172A]"
            />
          </div>
          <div>
            <label className="block text-[12px] font-semibold text-[#0F172A] mb-1">Duration (Minutes)</label>
            <input
              type="number"
              min={5}
              max={240}
              required
              value={duration}
              onChange={(e) => setDuration(Number(e.target.value) || 30)}
              className="w-full px-3 py-2 bg-[#F8F8F6] border border-[#D4D4CE] rounded text-[13px] focus:outline-none focus:border-[#0F172A]"
            />
          </div>
        </div>

        {/* 4 & 5. Free Rooms & Free Constables */}
        <div className="space-y-3 pt-2 border-t border-[#E5E5E0]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[12px] font-semibold text-slate-600">
              Room &amp; Constable Assignment
            </span>
            <button
              type="button"
              disabled={checking || autoAllotting}
              onClick={handleAutoAllot}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-semibold bg-gradient-to-r from-[#93C5FD] to-[#C9962B] text-[#05070B] hover:brightness-105 disabled:opacity-50 transition shadow-sm"
            >
              <Sparkles className="w-3.5 h-3.5" />
              {autoAllotting ? "Picking best…" : "Auto-Allot Best Available"}
            </button>
          </div>
          {autoReason && (
            <div className="px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-[12px] text-amber-900">
              {autoReason}
            </div>
          )}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-[12px] font-semibold text-[#0F172A] mb-1 flex items-center gap-1.5">
              <span>4. Free Meeting Room</span>
              {checking && (
                <span className="inline-flex items-center gap-1 font-normal text-[#737373]">
                  <Loader2 className="w-3 h-3 animate-spin" /> checking…
                </span>
              )}
              {!checking && availability && (
                <span className="font-mono text-[11px] font-medium text-[#525252]">
                  ({availability.free_rooms.length} free)
                </span>
              )}
            </label>
            <select
              required
              value={roomId}
              onChange={(e) => setRoomId(e.target.value)}
              className="w-full px-3 py-2 bg-[#F8F8F6] border border-[#D4D4CE] rounded text-[13px] focus:outline-none focus:border-[#0F172A]"
            >
              <option value="">-- Choose Free Room --</option>
              {(availability?.free_rooms || []).map((r) => (
                <option key={r.id} value={r.id}>
                  Room {r.room_number} — {r.location}
                </option>
              ))}
            </select>
            {!checking && availability && availability.free_rooms.length === 0 && (
              <p className="text-[11.5px] text-[#9A5B13] mt-1">{availability.rooms_empty_reason}</p>
            )}
          </div>

          <div>
            <label className="block text-[12px] font-semibold text-[#0F172A] mb-1 flex items-center gap-1.5">
              <span>5. Free On-Shift Constable</span>
              {checking && (
                <span className="inline-flex items-center gap-1 font-normal text-[#737373]">
                  <Loader2 className="w-3 h-3 animate-spin" /> checking…
                </span>
              )}
              {!checking && availability && (
                <span className="font-mono text-[11px] font-medium text-[#525252]">
                  ({availability.free_constables.length} free)
                </span>
              )}
            </label>
            <select
              required
              value={constableId}
              onChange={(e) => setConstableId(e.target.value)}
              className="w-full px-3 py-2 bg-[#F8F8F6] border border-[#D4D4CE] rounded text-[13px] focus:outline-none focus:border-[#0F172A]"
            >
              <option value="">-- Choose Free Constable --</option>
              {(availability?.free_constables || []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.constable_code} — {c.full_name} (Badge {c.badge_number})
                </option>
              ))}
            </select>
            {!checking && availability && availability.free_constables.length === 0 && (
              <p className="text-[11.5px] text-[#9A5B13] mt-1">{availability.constables_empty_reason}</p>
            )}
          </div>
        </div>
        </div>

        {/* 6. Summary */}
        <div className="p-4 rounded bg-[#F1F5F9] border border-[#E5E5E0] text-[13px] space-y-1">
          <div className="font-bold text-[#0F172A]">6. Allotment Summary</div>
          <div>
            <strong>Prisoner:</strong> {selectedPrisoner ? `${selectedPrisoner.full_name} (${selectedPrisoner.prisoner_code})` : "—"}
          </div>
          <div>
            <strong>Visitor:</strong> {selectedVisitor ? `${selectedVisitor.full_name} (${selectedVisitor.relationship_type})` : "—"}
          </div>
          <div>
            <strong>Schedule:</strong> {visitDate} at {startTimeStr} IST ({duration} mins)
          </div>
          <div>
            <strong>Room:</strong> {selectedRoom ? `${selectedRoom.room_number} (${selectedRoom.location})` : "—"}
          </div>
          <div>
            <strong>Constable:</strong> {selectedConstable ? `${selectedConstable.full_name} (${selectedConstable.badge_number})` : "—"}
          </div>
        </div>

        <div className="flex justify-end">
          <button
            type="submit"
            disabled={!canConfirm}
            className="px-5 py-2.5 bg-[#0F172A] hover:bg-[#1A1A1A] disabled:opacity-50 text-white font-semibold text-[13.5px] rounded shadow-sm transition-colors"
          >
            {submitting ? "Confirming…" : "Confirm Allotment"}
          </button>
        </div>
      </form>
    </div>
  );
}
