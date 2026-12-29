"use client";

import React, { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { AlertCircle, CheckCircle2, ClipboardList } from "lucide-react";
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

export default function AllotVisitPage() {
  const router = useRouter();
  const [prisoners, setPrisoners] = useState<PrisonerOpt[]>([]);
  const [visitors, setVisitors] = useState<VisitorOpt[]>([]);

  const [prisonerId, setPrisonerId] = useState("");
  const [visitorId, setVisitorId] = useState("");
  const [visitDate, setVisitDate] = useState(() => {
    const now = new Date(Date.now() + 5.5 * 3600 * 1000);
    return now.toISOString().slice(0, 10);
  });
  const [startTimeStr, setStartTimeStr] = useState("10:00");
  const [duration, setDuration] = useState(30);

  const [availability, setAvailability] = useState<AvailabilityRes | null>(null);
  const [checking, setChecking] = useState(false);
  const [roomId, setRoomId] = useState("");
  const [constableId, setConstableId] = useState("");

  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");

  useEffect(() => {
    Promise.all([
      apiFetch<PrisonerOpt[]>("/visit-prisoners?active_only=true"),
      apiFetch<VisitorOpt[]>("/visitors?active_only=true"),
    ])
      .then(([p, v]) => {
        setPrisoners(p);
        setVisitors(v);
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load prisoners/visitors."));
  }, []);

  // Reload free rooms & constables whenever date, start time, or duration changes
  useEffect(() => {
    if (!visitDate || !startTimeStr || !duration) return;
    const startIso = new Date(`${visitDate}T${startTimeStr}:00+05:30`).toISOString();
    setChecking(true);
    setError("");
    apiFetch<AvailabilityRes>(
      `/assignments/availability?start_time=${encodeURIComponent(startIso)}&duration_minutes=${duration}`
    )
      .then((res) => {
        setAvailability(res);
        // Clear invalid selections automatically
        setRoomId((prev) => (res.free_rooms.some((r) => r.id === prev) ? prev : ""));
        setConstableId((prev) => (res.free_constables.some((c) => c.id === prev) ? prev : ""));
        setIdempotencyKey(crypto.randomUUID());
      })
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to check availability."))
      .finally(() => setChecking(false));
  }, [visitDate, startTimeStr, duration]);

  const selectedPrisoner = prisoners.find((p) => p.id === prisonerId);
  const selectedVisitor = visitors.find((v) => v.id === visitorId);
  const selectedRoom = availability?.free_rooms.find((r) => r.id === roomId);
  const selectedConstable = availability?.free_constables.find((c) => c.id === constableId);

  const canConfirm = Boolean(
    prisonerId && visitorId && visitDate && startTimeStr && roomId && constableId && !submitting
  );

  async function handleConfirm(e: React.FormEvent) {
    e.preventDefault();
    if (!canConfirm) return;
    setSubmitting(true);
    setError("");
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
      setError(err instanceof Error ? err.message : "Booking failed.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="max-w-4xl mx-auto space-y-5">
      <div>
        <h1 className="font-display text-[24px] font-bold text-[#0A0A0A] flex items-center gap-2">
          <ClipboardList className="w-6 h-6 text-[#246A3D]" /> Book Visit &amp; Allot Constable
        </h1>
        <p className="text-[13px] text-[#525252]">
          Select prisoner, visitor, and time slot (IST). Only available rooms and on-shift constables are shown.
        </p>
      </div>

      {error && (
        <div className="p-3.5 rounded bg-[#FDF3F3] border border-[#EAC6C6] text-[13px] text-[#8A2424] flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}
      {success && (
        <div className="p-3.5 rounded bg-[#EAF3ED] border border-[#B6D6C1] text-[13px] text-[#254C33] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{success}</span>
        </div>
      )}

      <form onSubmit={handleConfirm} className="bg-white border border-[#E0E0DA] rounded-lg shadow-sm p-6 space-y-5">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* 1. Prisoner */}
          <div>
            <label className="block text-[12px] font-semibold text-[#24372B] mb-1">1. Select Prisoner</label>
            <select
              required
              value={prisonerId}
              onChange={(e) => setPrisonerId(e.target.value)}
              className="w-full px-3 py-2 bg-[#F8F8F6] border border-[#D4D0C2] rounded text-[13px]"
            >
              <option value="">-- Choose Prisoner --</option>
              {prisoners.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.prisoner_code} — {p.full_name} (Block {p.block_ward || "-"} / Cell {p.cell_number || "-"})
                </option>
              ))}
            </select>
            {prisoners.length === 0 && (
              <p className="text-[11.5px] text-[#8A2424] mt-1">No active prisoners found. Add prisoners in Records first.</p>
            )}
          </div>

          {/* 2. Visitor */}
          <div>
            <label className="block text-[12px] font-semibold text-[#24372B] mb-1">2. Select Visitor</label>
            <select
              required
              value={visitorId}
              onChange={(e) => setVisitorId(e.target.value)}
              className="w-full px-3 py-2 bg-[#F8F8F6] border border-[#D4D0C2] rounded text-[13px]"
            >
              <option value="">-- Choose Visitor --</option>
              {visitors.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.visitor_code} — {v.full_name} ({v.relationship_type})
                </option>
              ))}
            </select>
            {visitors.length === 0 && (
              <p className="text-[11.5px] text-[#8A2424] mt-1">No active visitors found. Add visitors in Records first.</p>
            )}
          </div>
        </div>

        {/* 3. Date, Start Time, Duration */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-[#ECE9DC]">
          <div>
            <label className="block text-[12px] font-semibold text-[#24372B] mb-1">3. Visit Date (IST)</label>
            <input
              type="date"
              required
              value={visitDate}
              onChange={(e) => setVisitDate(e.target.value)}
              className="w-full px-3 py-2 bg-[#F8F8F6] border border-[#D4D0C2] rounded text-[13px]"
            />
          </div>
          <div>
            <label className="block text-[12px] font-semibold text-[#24372B] mb-1">Start Time (IST)</label>
            <input
              type="time"
              required
              value={startTimeStr}
              onChange={(e) => setStartTimeStr(e.target.value)}
              className="w-full px-3 py-2 bg-[#F8F8F6] border border-[#D4D0C2] rounded text-[13px]"
            />
          </div>
          <div>
            <label className="block text-[12px] font-semibold text-[#24372B] mb-1">Duration (Minutes)</label>
            <input
              type="number"
              min={5}
              max={240}
              required
              value={duration}
              onChange={(e) => setDuration(Number(e.target.value) || 30)}
              className="w-full px-3 py-2 bg-[#F8F8F6] border border-[#D4D0C2] rounded text-[13px]"
            />
          </div>
        </div>

        {/* 4 & 5. Free Rooms & Free Constables */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-[#ECE9DC]">
          <div>
            <label className="block text-[12px] font-semibold text-[#24372B] mb-1">
              4. Free Meeting Room {checking && "(checking…)"}
            </label>
            <select
              required
              value={roomId}
              onChange={(e) => setRoomId(e.target.value)}
              className="w-full px-3 py-2 bg-[#F8F8F6] border border-[#D4D0C2] rounded text-[13px]"
            >
              <option value="">-- Choose Free Room --</option>
              {(availability?.free_rooms || []).map((r) => (
                <option key={r.id} value={r.id}>
                  Room {r.room_number} — {r.location}
                </option>
              ))}
            </select>
            {availability && availability.free_rooms.length === 0 && (
              <p className="text-[11.5px] text-[#9A5B13] mt-1">{availability.rooms_empty_reason}</p>
            )}
          </div>

          <div>
            <label className="block text-[12px] font-semibold text-[#24372B] mb-1">
              5. Free On-Shift Constable {checking && "(checking…)"}
            </label>
            <select
              required
              value={constableId}
              onChange={(e) => setConstableId(e.target.value)}
              className="w-full px-3 py-2 bg-[#F8F8F6] border border-[#D4D0C2] rounded text-[13px]"
            >
              <option value="">-- Choose Free Constable --</option>
              {(availability?.free_constables || []).map((c) => (
                <option key={c.id} value={c.id}>
                  {c.constable_code} — {c.full_name} (Badge {c.badge_number})
                </option>
              ))}
            </select>
            {availability && availability.free_constables.length === 0 && (
              <p className="text-[11.5px] text-[#9A5B13] mt-1">{availability.constables_empty_reason}</p>
            )}
          </div>
        </div>

        {/* 6. Summary */}
        <div className="p-4 rounded bg-[#F5F5F3] border border-[#E5E5E0] text-[13px] space-y-1">
          <div className="font-bold text-[#0A0A0A]">6. Allotment Summary</div>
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
            className="px-5 py-2.5 bg-[#0A0A0A] hover:bg-[#1A1A1A] disabled:opacity-50 text-white font-semibold text-[13.5px] rounded shadow-sm"
          >
            {submitting ? "Confirming…" : "Confirm Allotment"}
          </button>
        </div>
      </form>
    </div>
  );
}
