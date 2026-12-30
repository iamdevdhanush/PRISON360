"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  ClipboardList,
  Loader2,
  ShieldCheck,
  Sparkles,
  UserPlus,
  Users,
} from "lucide-react";
import { apiFetch } from "@/lib/api";

interface PrisonerOpt {
  id: string;
  prisoner_code: string;
  official_ref?: string;
  full_name: string;
  age?: number | null;
  gender?: string | null;
  block_ward: string;
  cell_number: string;
  crime_category?: string;
  ipc_sections?: string;
  case_number?: string;
  custody_type?: string;
  risk_level?: string;
  admin_notes?: string;
  record_status?: string;
}

interface VisitorOpt {
  id: string;
  visitor_code: string;
  full_name: string;
  relationship_type: string;
  phone?: string;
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

const ID_PROOF_TYPES = [
  "Aadhaar Card",
  "Voter ID",
  "Driving License",
  "PAN Card",
  "Passport",
  "Advocate Bar ID",
];

function fmtPart(label: string, val?: string): string {
  const clean = (val || "").trim();
  if (!clean) return `${label} -`;
  return clean.toLowerCase().startsWith(label.toLowerCase()) ? clean : `${label} ${clean}`;
}

function getDefaultIstSlot(): { date: string; time: string } {
  const stepMs = 15 * 60 * 1000;
  const upcomingUtcMs = Math.ceil((Date.now() + stepMs) / stepMs) * stepMs;
  const istIso = new Date(upcomingUtcMs + 5.5 * 3600 * 1000).toISOString();
  return {
    date: istIso.slice(0, 10),
    time: istIso.slice(11, 16),
  };
}

function generateVisitorCode(): string {
  const d = new Date();
  const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `VIS-${ymd}-${suffix}`;
}

export default function AllotVisitPage() {
  const router = useRouter();
  const [prisoners, setPrisoners] = useState<PrisonerOpt[]>([]);
  const [visitors, setVisitors] = useState<VisitorOpt[]>([]);
  const [loadingRecords, setLoadingRecords] = useState(true);
  const [seedingShowcase, setSeedingShowcase] = useState(false);
  const [recordsError, setRecordsError] = useState("");

  const [initialSlot] = useState(getDefaultIstSlot);
  const [prisonerId, setPrisonerId] = useState("");
  const [lookupCode, setLookupCode] = useState("");
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupMsg, setLookupMsg] = useState("");

  // Visitor mode: manual walk-in entry (default) or pick an existing visitor
  const [visitorMode, setVisitorMode] = useState<"manual" | "existing">("manual");
  const [visitorId, setVisitorId] = useState("");
  const [vName, setVName] = useState("");
  const [vPhone, setVPhone] = useState("");
  const [vRelation, setVRelation] = useState("");
  const [vIdType, setVIdType] = useState("Aadhaar Card");
  const [vIdNumber, setVIdNumber] = useState("");
  const [vCode, setVCode] = useState("");

  // Cause / Reason for meeting
  const [visitPurpose, setVisitPurpose] = useState("");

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
  const [manualOverride, setManualOverride] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [success, setSuccess] = useState("");

  const [quota, setQuota] = useState<QuotaCheckRes | null>(null);

  async function runAutoRecommend(startIso: string, dur: number, cancelledRef?: { cancelled: boolean }) {
    setAutoAllotting(true);
    try {
      const rec = await apiFetch<{
        recommended_room: RoomOpt | null;
        recommended_constable: ConstableOpt | null;
        reason: string;
      }>(`/assignments/auto-recommend?start_time=${encodeURIComponent(startIso)}&duration_minutes=${dur}`);
      if (cancelledRef?.cancelled) return;
      if (rec.recommended_room) setRoomId(rec.recommended_room.id);
      if (rec.recommended_constable) setConstableId(rec.recommended_constable.id);
      setAutoReason(rec.reason || "");
    } catch {
      if (!cancelledRef?.cancelled) setAutoReason("");
    } finally {
      if (!cancelledRef?.cancelled) setAutoAllotting(false);
    }
  }

  async function handleAutoAllot() {
    if (!visitDate || !startTimeStr || !duration) return;
    const parsed = new Date(`${visitDate}T${startTimeStr}:00+05:30`);
    if (Number.isNaN(parsed.getTime())) return;
    setAvailabilityError("");
    await runAutoRecommend(parsed.toISOString(), duration);
  }

  async function loadBaseRecords() {
    setLoadingRecords(true);
    setRecordsError("");
    try {
      const [p, v] = await Promise.all([
        apiFetch<PrisonerOpt[]>("/visit-prisoners?active_only=true"),
        apiFetch<VisitorOpt[]>("/visitors?active_only=true"),
      ]);
      setPrisoners(Array.isArray(p) ? p : []);
      setVisitors(Array.isArray(v) ? v : []);
    } catch (err) {
      setRecordsError(err instanceof Error ? err.message : "Failed to load prisoner records.");
    } finally {
      setLoadingRecords(false);
    }
  }

  async function handleLoadSamplePrisoners() {
    setSeedingShowcase(true);
    setRecordsError("");
    try {
      await apiFetch("/visit-prisoners/load-showcase", { method: "POST" });
      await loadBaseRecords();
    } catch (err) {
      setRecordsError(err instanceof Error ? err.message : "Could not load sample prisoners.");
    } finally {
      setSeedingShowcase(false);
    }
  }

  async function handleFetchByCriminalId() {
    const code = lookupCode.trim();
    if (!code) return;
    setLookupBusy(true);
    setLookupMsg("");
    try {
      const found = await apiFetch<PrisonerOpt>(
        `/visit-prisoners/by-code/${encodeURIComponent(code)}`
      );
      setPrisoners((prev) =>
        prev.some((p) => p.id === found.id) ? prev.map((p) => (p.id === found.id ? found : p)) : [found, ...prev]
      );
      setPrisonerId(found.id);
      setLookupCode(found.prisoner_code);
      setLookupMsg(`Fetched ${found.prisoner_code} (${found.full_name}) and checked room/constable availability.`);
      void handleAutoAllot();
    } catch (err) {
      setLookupMsg(err instanceof Error ? err.message : `No prisoner found for ID '${code}'.`);
    } finally {
      setLookupBusy(false);
    }
  }

  useEffect(() => {
    void loadBaseRecords();
  }, []);

  // Reload free rooms & constables and automatically pick best available whenever date/time changes
  useEffect(() => {
    if (!visitDate || !startTimeStr || !duration) return;
    const flag = { cancelled: false };
    const parsed = new Date(`${visitDate}T${startTimeStr}:00+05:30`);
    if (Number.isNaN(parsed.getTime())) return;
    const startIso = parsed.toISOString();
    setChecking(true);
    setAvailabilityError("");
    apiFetch<AvailabilityRes>(
      `/assignments/availability?start_time=${encodeURIComponent(startIso)}&duration_minutes=${duration}`
    )
      .then(async (res) => {
        if (flag.cancelled) return;
        setAvailability(res);
        setIdempotencyKey(crypto.randomUUID());

        const validRoom = res.free_rooms.some((r) => r.id === roomId);
        const validCon = res.free_constables.some((c) => c.id === constableId);
        if (!validRoom || !validCon) {
          if (res.free_rooms.length > 0 && res.free_constables.length > 0) {
            await runAutoRecommend(startIso, duration, flag);
          } else {
            if (!validRoom) setRoomId("");
            if (!validCon) setConstableId("");
            setAutoReason("");
          }
        }
      })
      .catch((err) => {
        if (flag.cancelled) return;
        setAvailability(null);
        setAvailabilityError(err instanceof Error ? err.message : "Failed to check availability.");
      })
      .finally(() => {
        if (!flag.cancelled) setChecking(false);
      });
    return () => {
      flag.cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visitDate, startTimeStr, duration]);

  // Automatic visit quota check when an existing visitor is chosen
  useEffect(() => {
    if (visitorMode !== "existing" || !prisonerId || !visitorId) {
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
  }, [visitorMode, prisonerId, visitorId, visitDate, startTimeStr]);

  const selectedPrisoner = prisoners.find((p) => p.id === prisonerId);
  const selectedVisitor = visitors.find((v) => v.id === visitorId);
  const selectedRoom = availability?.free_rooms.find((r) => r.id === roomId);
  const selectedConstable = availability?.free_constables.find((c) => c.id === constableId);

  const manualVisitorReady = Boolean(
    vName.trim().length >= 2 &&
      vPhone.trim().length >= 5 &&
      vRelation.trim().length >= 2 &&
      vIdType.trim().length >= 2 &&
      vIdNumber.trim().length >= 2
  );
  const visitorReady = visitorMode === "manual" ? manualVisitorReady : Boolean(visitorId);

  const canConfirm = Boolean(
    prisonerId &&
      visitorReady &&
      visitPurpose.trim().length >= 2 &&
      visitDate &&
      startTimeStr &&
      roomId &&
      constableId &&
      !submitting &&
      (visitorMode === "existing" && quota ? quota.allowed : true)
  );

  const displayError = submitError || recordsError || availabilityError;

  async function handleConfirm(e: React.FormEvent) {
    e.preventDefault();
    if (!canConfirm) return;
    setSubmitting(true);
    setSubmitError("");
    setSuccess("");
    try {
      let targetVisitorId = visitorId;
      if (visitorMode === "manual") {
        const createdVisitor = await apiFetch<VisitorOpt>("/visitors", {
          method: "POST",
          body: JSON.stringify({
            visitor_code: vCode.trim() || generateVisitorCode(),
            full_name: vName.trim(),
            phone: vPhone.trim(),
            relationship_type: vRelation.trim(),
            id_proof_type: vIdType.trim(),
            id_proof_number: vIdNumber.trim(),
          }),
        });
        targetVisitorId = createdVisitor.id;
      }

      const startIso = new Date(`${visitDate}T${startTimeStr}:00+05:30`).toISOString();
      const created = await apiFetch<{ assignment_code: string }>("/assignments", {
        method: "POST",
        body: JSON.stringify({
          prisoner_id: prisonerId,
          visitor_id: targetVisitorId,
          constable_id: constableId,
          room_id: roomId,
          start_time: startIso,
          duration_minutes: duration,
          visit_purpose: visitPurpose.trim(),
          idempotency_key: idempotencyKey,
        }),
      });
      setSuccess(`Assignment ${created.assignment_code} confirmed and constable notified automatically.`);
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
          <h1 className="font-display text-[24px] font-bold text-[#0A0A0A] flex items-center gap-2">
            <ClipboardList className="w-6 h-6 text-[#3B82F6]" /> Book Visit
          </h1>
          <p className="text-[13px] text-[#525252]">
            Enter visitor details, cause of visit, and schedule. Room and constable are allotted automatically.
          </p>
        </div>
        <Link
          href="/visits"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-white border border-[#E0E0DA] hover:border-[#0A0A0A]/40 rounded text-[12.5px] font-medium text-[#0A0A0A] self-start sm:self-auto"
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
        <div className="p-3.5 rounded bg-[#F5F5F3] border border-[#3B82F6] text-[13px] text-[#0A0A0A] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0 text-[#B88C28]" />
          <span className="font-medium">{success}</span>
        </div>
      )}

      <form onSubmit={handleConfirm} className="bg-white border border-[#E0E0DA] rounded-lg shadow-sm p-6 space-y-5">
        {/* 1. Prisoner — Lookup by Unique Criminal ID or Dropdown */}
        <div>
          <label className="block text-[12px] font-semibold text-[#0A0A0A] mb-1">
            1. Criminal / Prisoner ID Lookup {loadingRecords && <span className="font-normal text-[#737373]">(loading…)</span>}
          </label>
          <div className="grid sm:grid-cols-12 gap-2">
            <div className="sm:col-span-5 flex items-center gap-1.5">
              <input
                type="text"
                value={lookupCode}
                onChange={(e) => setLookupCode(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleFetchByCriminalId();
                  }
                }}
                placeholder="Enter Unique Criminal ID (e.g. KPR-201)"
                className="flex-1 min-w-0 px-3 py-2 bg-white border border-[#D4D4CE] rounded text-[13px] font-mono focus:outline-none focus:border-[#0A0A0A]"
              />
              <button
                type="button"
                disabled={lookupBusy || !lookupCode.trim()}
                onClick={() => void handleFetchByCriminalId()}
                className="px-3 py-2 bg-[#141619] hover:bg-[#252930] disabled:opacity-50 text-white text-[12px] font-semibold rounded shrink-0"
              >
                {lookupBusy ? "Fetching…" : "Fetch by ID"}
              </button>
            </div>
            <select
              required
              disabled={loadingRecords}
              value={prisonerId}
              onChange={(e) => {
                setPrisonerId(e.target.value);
                const match = prisoners.find((p) => p.id === e.target.value);
                if (match) setLookupCode(match.prisoner_code);
                setLookupMsg("");
              }}
              className="sm:col-span-7 w-full px-3 py-2 bg-[#F8F8F6] border border-[#D4D4CE] rounded text-[13px] disabled:opacity-60 focus:outline-none focus:border-[#0A0A0A]"
            >
              <option value="">{loadingRecords ? "Loading prisoners…" : "-- Or Select Prisoner Record --"}</option>
              {prisoners.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.prisoner_code} — {p.full_name} ({fmtPart("Block", p.block_ward)} / {fmtPart("Cell", p.cell_number)})
                </option>
              ))}
            </select>
          </div>
          {lookupMsg && (
            <p className={`text-[11.5px] mt-1 font-medium ${lookupMsg.startsWith("Fetched") ? "text-[#254C33]" : "text-[#8A2424]"}`}>
              {lookupMsg}
            </p>
          )}
          {!loadingRecords && !recordsError && prisoners.length === 0 && (
            <div className="mt-2 p-3 rounded border border-[#E5B84B]/50 bg-[#FEF9EA] flex flex-wrap items-center justify-between gap-2 text-[12px]">
              <span className="text-[#8A4D09]">
                No prisoners exist in this laptop&apos;s database yet. Load 10 sample prisoners or register in Records &amp; Shifts.
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={seedingShowcase}
                  onClick={handleLoadSamplePrisoners}
                  className="px-3 py-1 bg-[#141619] text-white font-semibold rounded hover:bg-[#252930] disabled:opacity-50"
                >
                  {seedingShowcase ? "Loading…" : "Load 10 Sample Prisoners"}
                </button>
                <Link href="/visits/records" className="underline font-semibold text-[#141619]">
                  Records &amp; Shifts
                </Link>
              </div>
            </div>
          )}

          {selectedPrisoner && (
            <div className="mt-2.5 p-3.5 rounded-md bg-[#FAFAF8] border border-[#E0E0DA] text-[12.5px] space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="font-mono font-semibold text-[#153523] mr-2">{selectedPrisoner.prisoner_code}</span>
                  <span className="font-semibold text-[#141619]">{selectedPrisoner.full_name}</span>
                  {(selectedPrisoner.age || selectedPrisoner.gender) && (
                    <span className="text-[#575B62] ml-2">
                      · {[selectedPrisoner.age ? `${selectedPrisoner.age} yrs` : null, selectedPrisoner.gender].filter(Boolean).join(", ")}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-3 text-[11.5px] font-medium">
                  <Link href={`/prisoners/${selectedPrisoner.id}/360`} className="text-[#153523] hover:underline">
                    Prisoner 360° →
                  </Link>
                  <Link href={`/recordings/visitor-history?prisoner_id=${selectedPrisoner.id}`} className="text-[#141619] hover:underline">
                    Visitor &amp; Audio History →
                  </Link>
                </div>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11.5px] pt-1">
                <div className="bg-white border border-[#E6E6DE] rounded px-2.5 py-1.5">
                  <div className="text-[#7C8088]">Location</div>
                  <div className="font-medium text-[#141619]">{fmtPart("Block", selectedPrisoner.block_ward)} / {fmtPart("Cell", selectedPrisoner.cell_number)}</div>
                </div>
                <div className="bg-white border border-[#E6E6DE] rounded px-2.5 py-1.5">
                  <div className="text-[#7C8088]">Custody / Risk</div>
                  <div className="font-medium text-[#141619]">{selectedPrisoner.custody_type || "Under-trial"} · {selectedPrisoner.risk_level || "STANDARD"}</div>
                </div>
                <div className="bg-white border border-[#E6E6DE] rounded px-2.5 py-1.5">
                  <div className="text-[#7C8088]">IPC / Sections</div>
                  <div className="font-mono font-medium text-[#141619]">{selectedPrisoner.ipc_sections || "—"}</div>
                </div>
                <div className="bg-white border border-[#E6E6DE] rounded px-2.5 py-1.5">
                  <div className="text-[#7C8088]">Case Ref / Crime</div>
                  <div className="font-medium text-[#141619] truncate">{selectedPrisoner.crime_category || selectedPrisoner.case_number || selectedPrisoner.official_ref || "—"}</div>
                </div>
              </div>
              {selectedPrisoner.admin_notes && (
                <div className="text-[12px] text-[#141619] bg-white border border-[#E6E6DE] rounded px-2.5 py-1.5">
                  <strong>Criminal / Case Notes:</strong> {selectedPrisoner.admin_notes}
                </div>
              )}
            </div>
          )}
        </div>

        {/* 2. Visitor (Manual Entry or Existing) */}
        <div className="pt-2 border-t border-[#E5E5E0] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-[12px] font-semibold text-[#0A0A0A]">2. Visitor Details</label>
            <div className="inline-flex rounded-md border border-[#D4D4CE] bg-[#F5F5F3] p-0.5 text-[11.5px] font-semibold">
              <button
                type="button"
                onClick={() => setVisitorMode("manual")}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded transition ${
                  visitorMode === "manual" ? "bg-[#0A0A0A] text-white" : "text-[#525252] hover:text-[#0A0A0A]"
                }`}
              >
                <UserPlus className="w-3.5 h-3.5" /> Enter Manually
              </button>
              <button
                type="button"
                onClick={() => setVisitorMode("existing")}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded transition ${
                  visitorMode === "existing" ? "bg-[#0A0A0A] text-white" : "text-[#525252] hover:text-[#0A0A0A]"
                }`}
              >
                <Users className="w-3.5 h-3.5" /> Existing ({visitors.length})
              </button>
            </div>
          </div>

          {visitorMode === "manual" ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 bg-[#FAFAF8] border border-[#E5E5E0] rounded-md p-4">
              <div>
                <label className="block text-[11.5px] font-semibold text-[#141619] mb-1">Visitor Full Name *</label>
                <input
                  required
                  value={vName}
                  onChange={(e) => setVName(e.target.value)}
                  placeholder="e.g. Lakshmi Devi"
                  className="w-full px-3 py-2 bg-white border border-[#D4D4CE] rounded text-[13px] focus:outline-none focus:border-[#0A0A0A]"
                />
              </div>
              <div>
                <label className="block text-[11.5px] font-semibold text-[#141619] mb-1">Phone Number *</label>
                <input
                  required
                  value={vPhone}
                  onChange={(e) => setVPhone(e.target.value)}
                  placeholder="e.g. 9845012345"
                  className="w-full px-3 py-2 bg-white border border-[#D4D4CE] rounded text-[13px] focus:outline-none focus:border-[#0A0A0A]"
                />
              </div>
              <div>
                <label className="block text-[11.5px] font-semibold text-[#141619] mb-1">Relationship *</label>
                <input
                  required
                  value={vRelation}
                  onChange={(e) => setVRelation(e.target.value)}
                  placeholder="e.g. Wife, Mother, Advocate"
                  className="w-full px-3 py-2 bg-white border border-[#D4D4CE] rounded text-[13px] focus:outline-none focus:border-[#0A0A0A]"
                />
              </div>
              <div>
                <label className="block text-[11.5px] font-semibold text-[#141619] mb-1">ID Proof Type *</label>
                <select
                  value={vIdType}
                  onChange={(e) => setVIdType(e.target.value)}
                  className="w-full px-3 py-2 bg-white border border-[#D4D4CE] rounded text-[13px] focus:outline-none focus:border-[#0A0A0A]"
                >
                  {ID_PROOF_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11.5px] font-semibold text-[#141619] mb-1">ID Proof Number *</label>
                <input
                  required
                  value={vIdNumber}
                  onChange={(e) => setVIdNumber(e.target.value)}
                  placeholder="e.g. XXXX-XXXX-1234"
                  className="w-full px-3 py-2 bg-white border border-[#D4D4CE] rounded text-[13px] focus:outline-none focus:border-[#0A0A0A]"
                />
              </div>
              <div>
                <label className="block text-[11.5px] font-semibold text-[#575B62] mb-1">Visitor Code (optional)</label>
                <input
                  value={vCode}
                  onChange={(e) => setVCode(e.target.value)}
                  placeholder="Auto-generated if blank"
                  className="w-full px-3 py-2 bg-white border border-[#D4D4CE] rounded text-[13px] font-mono focus:outline-none focus:border-[#0A0A0A]"
                />
              </div>
            </div>
          ) : (
            <div>
              <select
                required
                disabled={loadingRecords}
                value={visitorId}
                onChange={(e) => setVisitorId(e.target.value)}
                className="w-full px-3 py-2 bg-[#F8F8F6] border border-[#D4D4CE] rounded text-[13px] disabled:opacity-60 focus:outline-none focus:border-[#0A0A0A]"
              >
                <option value="">{loadingRecords ? "Loading visitors…" : "-- Choose Visitor --"}</option>
                {visitors.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.visitor_code} — {v.full_name} ({v.relationship_type})
                  </option>
                ))}
              </select>
            </div>
          )}

          {visitorMode === "existing" && quota && (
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
        </div>

        {/* 3. Cause / Reason for Meeting */}
        <div className="pt-2 border-t border-[#E5E5E0]">
          <label className="block text-[12px] font-semibold text-[#0A0A0A] mb-1">
            3. Cause / Purpose of Meeting *
          </label>
          <input
            required
            value={visitPurpose}
            onChange={(e) => setVisitPurpose(e.target.value)}
            placeholder="e.g. Family welfare check, Legal case discussion, Bail paperwork"
            className="w-full px-3 py-2 bg-[#F8F8F6] border border-[#D4D4CE] rounded text-[13px] focus:outline-none focus:border-[#0A0A0A]"
          />
        </div>

        {/* 4. Date, Start Time, Duration */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-[#E5E5E0]">
          <div>
            <label className="block text-[12px] font-semibold text-[#0A0A0A] mb-1">4. Visit Date (IST)</label>
            <input
              type="date"
              required
              value={visitDate}
              onChange={(e) => setVisitDate(e.target.value)}
              className="w-full px-3 py-2 bg-[#F8F8F6] border border-[#D4D4CE] rounded text-[13px] focus:outline-none focus:border-[#0A0A0A]"
            />
          </div>
          <div>
            <label className="block text-[12px] font-semibold text-[#0A0A0A] mb-1">Start Time (IST)</label>
            <input
              type="time"
              required
              value={startTimeStr}
              onChange={(e) => setStartTimeStr(e.target.value)}
              className="w-full px-3 py-2 bg-[#F8F8F6] border border-[#D4D4CE] rounded text-[13px] focus:outline-none focus:border-[#0A0A0A]"
            />
          </div>
          <div>
            <label className="block text-[12px] font-semibold text-[#0A0A0A] mb-1">Duration (Minutes)</label>
            <input
              type="number"
              min={5}
              max={240}
              required
              value={duration}
              onChange={(e) => setDuration(Number(e.target.value) || 30)}
              className="w-full px-3 py-2 bg-[#F8F8F6] border border-[#D4D4CE] rounded text-[13px] focus:outline-none focus:border-[#0A0A0A]"
            />
          </div>
        </div>

        {/* 5. Dynamic Auto-Allotted Room & Constable */}
        <div className="space-y-3 pt-2 border-t border-[#E5E5E0]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[12px] font-semibold text-[#0A0A0A] inline-flex items-center gap-1.5">
              <Sparkles className="w-3.5 h-3.5 text-[#C9962B]" />
              5. Automatic Room &amp; Constable Allotment
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setManualOverride((v) => !v)}
                className="px-2.5 py-1 rounded border border-[#D4D4CE] bg-white hover:bg-[#F5F5F3] text-[11.5px] font-medium text-[#525252]"
              >
                {manualOverride ? "Hide Manual Override" : "Change Manually"}
              </button>
              <button
                type="button"
                disabled={checking || autoAllotting}
                onClick={handleAutoAllot}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12px] font-semibold bg-gradient-to-r from-[#93C5FD] to-[#C9962B] text-[#05070B] hover:brightness-105 disabled:opacity-50 transition shadow-sm"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {autoAllotting ? "Allotting…" : "Refresh Auto-Allot"}
              </button>
            </div>
          </div>
          {autoReason && (
            <div className="px-3 py-2 rounded-lg bg-amber-50 border border-amber-200 text-[12px] text-amber-900">
              {autoReason}
            </div>
          )}

          <div className="p-3.5 rounded-lg border border-[#E5E5E0] bg-[#FAF9F5] grid grid-cols-1 md:grid-cols-2 gap-3 text-[13px]">
            <div>
              <div className="text-[11px] uppercase tracking-wider font-semibold text-[#737373]">
                Meeting Room {availability ? `(${availability.free_rooms.length} free)` : ""}
              </div>
              <div className="font-semibold text-[#0A0A0A] mt-0.5">
                {checking || autoAllotting
                  ? "Checking available rooms…"
                  : selectedRoom
                    ? `Room ${selectedRoom.room_number} — ${selectedRoom.location}`
                    : availability?.rooms_empty_reason || "No free meeting room"}
              </div>
            </div>
            <div>
              <div className="text-[11px] uppercase tracking-wider font-semibold text-[#737373]">
                Assigned Constable {availability ? `(${availability.free_constables.length} on-shift & free)` : ""}
              </div>
              <div className="font-semibold text-[#0A0A0A] mt-0.5">
                {checking || autoAllotting
                  ? "Picking least-burdened on-shift constable…"
                  : selectedConstable
                    ? `${selectedConstable.full_name} (${selectedConstable.constable_code} · Badge ${selectedConstable.badge_number})`
                    : availability?.constables_empty_reason || "No free on-shift constable"}
              </div>
            </div>
            {autoReason && (
              <div className="md:col-span-2 pt-2 border-t border-[#ECE9DC] text-[12px] text-[#254C33] font-medium">
                {autoReason}
              </div>
            )}
          </div>

          {manualOverride && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
              <div>
                <label className="block text-[12px] font-semibold text-[#0A0A0A] mb-1">Override Meeting Room</label>
                <select
                  required
                  value={roomId}
                  onChange={(e) => setRoomId(e.target.value)}
                  className="w-full px-3 py-2 bg-[#F8F8F6] border border-[#D4D4CE] rounded text-[13px] focus:outline-none focus:border-[#0A0A0A]"
                >
                  <option value="">-- Choose Free Room --</option>
                  {(availability?.free_rooms || []).map((r) => (
                    <option key={r.id} value={r.id}>
                      Room {r.room_number} — {r.location}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[12px] font-semibold text-[#0A0A0A] mb-1">Override Constable</label>
                <select
                  required
                  value={constableId}
                  onChange={(e) => setConstableId(e.target.value)}
                  className="w-full px-3 py-2 bg-[#F8F8F6] border border-[#D4D4CE] rounded text-[13px] focus:outline-none focus:border-[#0A0A0A]"
                >
                  <option value="">-- Choose Free Constable --</option>
                  {(availability?.free_constables || []).map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.constable_code} — {c.full_name} (Badge {c.badge_number})
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}
        </div>

        {/* 6. Summary */}
        <div className="p-4 rounded bg-[#F5F5F3] border border-[#E5E5E0] text-[13px] space-y-1">
          <div className="font-bold text-[#0A0A0A]">6. Allotment Summary</div>
          <div>
            <strong>Prisoner:</strong> {selectedPrisoner ? `${selectedPrisoner.full_name} (${selectedPrisoner.prisoner_code})` : "—"}
          </div>
          <div>
            <strong>Visitor:</strong>{" "}
            {visitorMode === "manual"
              ? vName.trim()
                ? `${vName.trim()} (${vRelation.trim() || "Visitor"} · ${vIdType})`
                : "—"
              : selectedVisitor
                ? `${selectedVisitor.full_name} (${selectedVisitor.relationship_type})`
                : "—"}
          </div>
          <div>
            <strong>Purpose:</strong> {visitPurpose.trim() || "—"}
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
            className="px-5 py-2.5 bg-[#0A0A0A] hover:bg-[#1A1A1A] disabled:opacity-50 text-white font-semibold text-[13.5px] rounded shadow-sm transition-colors cursor-pointer"
          >
            {submitting ? "Confirming & Allotting…" : "Confirm & Allot Visit"}
          </button>
        </div>
      </form>
    </div>
  );
}
