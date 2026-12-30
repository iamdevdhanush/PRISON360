"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  ArrowRightLeft,
  CalendarCheck,
  CheckCircle2,
  DoorClosed,
  FileAudio,
  FileText,
  History,
  Radio,
  Shield,
  ShieldAlert,
  UserCheck,
  X,
} from "lucide-react";
import { API_BASE, apiFetch, getStoredToken } from "@/lib/api";
import { formatDateTime, formatDuration } from "@/lib/format";
import { PriorityBadge, StatusBadge } from "@/components/Badges";
import { useAuth } from "@/lib/auth";

interface CellInfo {
  id: string;
  cell_code: string;
  block_ward: string;
  cell_number: string;
  capacity: number;
  current_occupancy: number;
  available_beds: number;
  is_full: boolean;
}

interface MovementRow {
  id: string;
  from_cell_id?: string | null;
  from_block_ward: string;
  from_cell_number: string;
  to_cell_id: string;
  to_block_ward: string;
  to_cell_number: string;
  moved_at: string;
  reason: string;
  approving_officer_name: string;
  recorded_by_email: string;
}

interface Dossier360 {
  prisoner: {
    id: string;
    prisoner_code: string;
    official_ref: string;
    full_name: string;
    prison_id: string;
    prison_name: string;
    prison_code: string;
    photo_url?: string | null;
    age?: number | null;
    gender?: string | null;
    cell_id?: string | null;
    block_ward: string;
    cell_number: string;
    cell_capacity?: number | null;
    cell_occupancy?: number;
    crime_category?: string;
    ipc_sections?: string;
    case_number?: string;
    custody_type?: string;
    risk_level?: string;
    admission_date?: string | null;
    record_status: string;
    is_active: boolean;
    admin_notes: string;
  };
  permissions: {
    can_manage_prisoner: boolean;
    can_view_contacts: boolean;
    can_view_calls: boolean;
    can_view_reviews: boolean;
  };
  cell?: CellInfo | null;
  available_cells: CellInfo[];
  approving_officers: { id: string; full_name: string; role_code: string }[];
  movements: MovementRow[];
  contacts: {
    id: string;
    contact_name: string;
    relationship_type: string;
    approval_status: string;
    is_legal_privileged: boolean;
  }[];
  visits: {
    id: string;
    assignment_code: string;
    visitor_name: string;
    visitor_relationship: string;
    constable_name: string;
    constable_badge: string;
    room_number: string;
    start_time: string;
    end_time: string;
    status: string;
    visitor_checked_in_at?: string | null;
  }[];
  calls: {
    id: string;
    session_code: string;
    status: string;
    duration_seconds: number;
    chunks_received: number;
    started_at: string;
  }[];
  recordings: {
    id: string;
    reference_code: string;
    title: string;
    duration_seconds: number;
    processing_status: string;
    integrity_hash_sha256: string;
    created_at: string;
  }[];
  alerts: {
    id: string;
    alert_code: string;
    priority: string;
    status: string;
    category_name: string;
    excerpt: string;
    created_at: string;
  }[];
  incidents: {
    id: string;
    reference_code: string;
    title: string;
    priority: string;
    status: string;
    created_at: string;
  }[];
  history: {
    id: string;
    event_type: string;
    summary: string;
    actor_email: string;
    created_at: string;
  }[];
}

function nowLocalInput(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function Prisoner360Page() {
  const params = useParams<{ id: string }>();
  const { user } = useAuth();
  const [data, setData] = useState<Dossier360 | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Transfer modal state
  const [showTransfer, setShowTransfer] = useState(false);
  const [tCellId, setTCellId] = useState("");
  const [tMovedAt, setTMovedAt] = useState(nowLocalInput);
  const [tReason, setTReason] = useState("");
  const [tApproverId, setTApproverId] = useState("");
  const [tError, setTError] = useState("");
  const [tBusy, setTBusy] = useState(false);

  const loadDossier = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await apiFetch<Dossier360>(`/prisoners/${params.id}/360`);
      setData(res);
      if (!tApproverId && user?.id) {
        setTApproverId(user.id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load Prisoner 360° dossier.");
    } finally {
      setLoading(false);
    }
  }, [params.id, tApproverId, user?.id]);

  useEffect(() => {
    void loadDossier();
  }, [loadDossier]);

  async function handleTransfer(e: React.FormEvent) {
    e.preventDefault();
    if (!data) return;
    setTError("");
    if (!tCellId) {
      setTError("Please select a destination cell.");
      return;
    }
    if (!tReason.trim() || tReason.trim().length < 3) {
      setTError("Please provide a reason for transfer (min 3 characters).");
      return;
    }
    const targetCell = data.available_cells.find((c) => c.id === tCellId);
    if (targetCell && targetCell.is_full) {
      setTError(
        `Transfer blocked: ${targetCell.block_ward} · ${targetCell.cell_number} is already at capacity (${targetCell.current_occupancy}/${targetCell.capacity}).`
      );
      return;
    }
    setTBusy(true);
    try {
      await apiFetch(`/prisoners/${data.prisoner.id}/transfer`, {
        method: "POST",
        body: JSON.stringify({
          to_cell_id: tCellId,
          moved_at: tMovedAt ? new Date(tMovedAt).toISOString() : undefined,
          reason: tReason.trim(),
          approving_officer_id: tApproverId || undefined,
          approving_officer_name: user?.full_name || undefined,
        }),
      });
      setShowTransfer(false);
      setTReason("");
      setTCellId("");
      setNotice("Cell transfer recorded. Previous assignment preserved in Cell Movement History.");
      await loadDossier();
    } catch (err) {
      setTError(err instanceof Error ? err.message : "Could not record transfer.");
    } finally {
      setTBusy(false);
    }
  }

  async function openReviewBundle(recordingId: string) {
    try {
      const token = getStoredToken() || "";
      const res = await fetch(`${API_BASE}/reports/review-bundle/${recordingId}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (!res.ok) throw new Error("Failed to load Review & Handover Bundle.");
      const htmlText = await res.text();
      const blob = new Blob([htmlText], { type: "text/html;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      window.open(url, "_blank", "noopener,noreferrer");
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not open Review & Handover Bundle.");
    }
  }

  if (loading) {
    return <div className="p-10 text-center text-sm text-[#64748B]">Loading Prisoner 360° dossier…</div>;
  }

  if (error || !data) {
    return (
      <div className="space-y-4">
        <Link href="/prisoners" className="inline-flex items-center gap-1.5 text-[12.5px] text-[#64748B] hover:text-[#0F172A]">
          <ArrowLeft className="w-3.5 h-3.5" /> Back to Prison Records
        </Link>
        <div className="p-6 bg-critical-soft border border-critical/30 text-critical-dark rounded-lg text-sm">
          {error || "Prisoner record not found."}
        </div>
      </div>
    );
  }

  const p = data.prisoner;
  const perms = data.permissions;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link href="/prisoners" className="p-2 bg-white border border-[#E2E8F0] rounded-lg hover:border-[#0F172A]">
            <ArrowLeft className="w-4 h-4" />
          </Link>
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-[#64748B]">
              Unified Prisoner 360° Dossier · {p.prison_name || "Central Prison"}
            </div>
            <h1 className="text-2xl font-bold text-[#0F172A] flex items-center gap-2 flex-wrap">
              {p.full_name}
              <span className="font-mono text-[13px] font-semibold px-2 py-0.5 bg-[#EFF6FF] border border-[#BFDBFE] rounded-lg text-[#1D4ED8]">
                {p.prisoner_code}
              </span>
            </h1>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {perms.can_manage_prisoner && (
            <button
              type="button"
              onClick={() => {
                setTError("");
                setTCellId("");
                setTReason("");
                setTMovedAt(nowLocalInput());
                setShowTransfer(true);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg text-[12.5px] font-semibold cursor-pointer"
            >
              <ArrowRightLeft className="w-3.5 h-3.5" /> Transfer Cell
            </button>
          )}
          {perms.can_manage_prisoner && (
            <Link
              href={`/prisoners/${p.id}`}
              className="px-3.5 py-2 bg-white border border-[#CBD5E1] hover:border-[#0F172A] rounded-lg text-[12.5px] font-medium"
            >
              Manage Profile &amp; Contacts
            </Link>
          )}
        </div>
      </div>

      {notice && (
        <div className="px-4 py-2.5 rounded-lg bg-success-soft border border-success/30 text-success-dark text-[13px] flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Top Profile Banner + KPI strip */}
      <div className="grid lg:grid-cols-12 gap-4">
        <div className="lg:col-span-6 p360-card p-5 flex items-start gap-4">
          {p.photo_url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={p.photo_url}
              alt={p.full_name}
              className="w-20 h-24 object-cover rounded-lg border border-[#E2E8F0] shrink-0"
            />
          ) : (
            <div className="w-20 h-24 rounded-lg bg-[#F1F5F9] border border-[#E2E8F0] flex items-center justify-center text-[#64748B] font-mono text-xs shrink-0">
              {p.prisoner_code}
            </div>
          )}
          <div className="space-y-1.5 text-[13px] min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <StatusBadge status={p.record_status} />
              <span
                className={`px-2 py-0.5 rounded-lg text-[11px] font-semibold ${
                  p.is_active ? "bg-[#EAF3ED] text-[#254C33]" : "bg-[#FCECEC] text-[#8A2424]"
                }`}
              >
                {p.is_active ? "ACTIVE" : "INACTIVE"}
              </span>
              {p.official_ref && (
                <span className="font-mono text-[11.5px] text-[#64748B]">Ref: {p.official_ref}</span>
              )}
            </div>
            <div>
              <strong>Current Cell:</strong> {p.block_ward || "Unassigned"} · {p.cell_number || "—"}
              {data.cell && (
                <span className="ml-2 font-mono text-[11px] px-1.5 py-0.5 rounded bg-[#F1F5F9] border border-[#E2E8F0]">
                  {data.cell.current_occupancy}/{data.cell.capacity} occupied
                </span>
              )}
            </div>
            <div>
              <strong>Custody / IPC:</strong> {p.custody_type || "Under-trial"} · {p.ipc_sections || p.crime_category || "—"}
            </div>
            {p.admission_date && (
              <div>
                <strong>Admitted:</strong> {p.admission_date}
              </div>
            )}
            {p.admin_notes && <p className="text-[12px] text-[#64748B] pt-1">{p.admin_notes}</p>}
          </div>
        </div>

        <div className="lg:col-span-6 grid grid-cols-2 sm:grid-cols-3 gap-3">
          {[
            { label: "Cell Movements", val: data.movements.length, icon: DoorClosed, show: true },
            { label: "Visits Recorded", val: data.visits.length, icon: CalendarCheck, show: true },
            { label: "Approved Contacts", val: data.contacts.length, icon: UserCheck, show: perms.can_view_contacts },
            { label: "Live Calls", val: data.calls.length, icon: Radio, show: perms.can_view_calls },
            { label: "Recordings", val: data.recordings.length, icon: FileAudio, show: perms.can_view_calls },
            { label: "Alerts & Cases", val: data.alerts.length + data.incidents.length, icon: AlertTriangle, show: perms.can_view_reviews },
          ]
            .filter((k) => k.show)
            .map((k) => {
              const Icon = k.icon;
              return (
                <div key={k.label} className="p360-card p-3.5 flex flex-col justify-between">
                  <div className="flex items-center justify-between text-[#64748B]">
                    <span className="text-[11px] font-semibold uppercase tracking-wide">{k.label}</span>
                    <Icon className="w-3.5 h-3.5 text-[#1D4ED8]" />
                  </div>
                  <div className="text-2xl font-bold text-[#0F172A] tabular-nums mt-2">{k.val}</div>
                </div>
              );
            })}
        </div>
      </div>

      {/* CELL MOVEMENT HISTORY (Preserved Never Overwritten) */}
      <section className="p360-card overflow-hidden">
        <div className="px-4 py-3 border-b border-[#E2E8F0] bg-[#F8FAFC] font-semibold text-[13.5px] flex items-center justify-between gap-2">
          <span className="flex items-center gap-2 text-[#0F172A]">
            <DoorClosed className="w-4 h-4 text-[#1D4ED8]" />
            Cell Movement History ({data.movements.length})
          </span>
          <span className="text-[11px] text-[#64748B] font-normal">Previous assignments preserved permanently</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-[12.5px]">
            <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[11px] uppercase text-[#64748B]">
              <tr>
                <th className="p-3">Time</th>
                <th className="p-3">From Cell</th>
                <th className="p-3">Assigned / Moved To</th>
                <th className="p-3">Reason</th>
                <th className="p-3">Approving Officer</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {data.movements.length === 0 ? (
                <tr>
                  <td colSpan={5} className="p-6 text-center text-[#64748B]">No cell movements recorded yet.</td>
                </tr>
              ) : (
                data.movements.map((m, idx) => (
                  <tr key={m.id} className={idx === 0 ? "bg-[#EFF6FF]/40" : ""}>
                    <td className="p-3 tabular-nums whitespace-nowrap">{formatDateTime(m.moved_at)}</td>
                    <td className="p-3 text-[#64748B]">
                      {m.from_cell_number ? `${m.from_block_ward} · ${m.from_cell_number}` : "New Admission"}
                    </td>
                    <td className="p-3 font-semibold text-[#0F172A]">
                      {m.to_block_ward} · {m.to_cell_number}
                      {idx === 0 && (
                        <span className="ml-2 text-[10px] font-bold px-1.5 py-0.5 rounded bg-[#ECFDF5] text-[#059669] border border-[#A7F3D0]">
                          CURRENT
                        </span>
                      )}
                    </td>
                    <td className="p-3 text-[#334155]">{m.reason}</td>
                    <td className="p-3">
                      <div className="font-medium text-[#0F172A]">{m.approving_officer_name || "—"}</div>
                      <div className="text-[11px] text-[#64748B]">{m.recorded_by_email}</div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Visits */}
      <section className="p360-card overflow-hidden">
        <div className="px-4 py-3 border-b border-[#E2E8F0] bg-[#F8FAFC] font-semibold text-[13.5px] flex items-center gap-2 text-[#0F172A]">
          <CalendarCheck className="w-4 h-4 text-[#1D4ED8]" /> Visit History &amp; Escorting Constables ({data.visits.length})
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-[12.5px]">
            <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0]">
              <tr>
                <th className="p-3">Assignment</th>
                <th className="p-3">Visitor</th>
                <th className="p-3">Constable</th>
                <th className="p-3">Room</th>
                <th className="p-3">Scheduled (IST)</th>
                <th className="p-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {data.visits.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-6 text-center text-[#64748B]">No visits recorded for this prisoner.</td>
                </tr>
              ) : (
                data.visits.map((v) => (
                  <tr key={v.id}>
                    <td className="p-3 font-mono font-semibold">{v.assignment_code}</td>
                    <td className="p-3">
                      {v.visitor_name} <span className="text-[#64748B]">({v.visitor_relationship})</span>
                    </td>
                    <td className="p-3">
                      {v.constable_name} <span className="font-mono text-[11px] text-[#64748B]">{v.constable_badge}</span>
                    </td>
                    <td className="p-3 font-mono">{v.room_number}</td>
                    <td className="p-3 tabular-nums">{formatDateTime(v.start_time)}</td>
                    <td className="p-3">
                      <StatusBadge status={v.status} />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Permission-Gated Monitoring & Review Links */}
      {perms.can_view_calls && (
        <div className="grid lg:grid-cols-2 gap-5">
          <section className="p360-card overflow-hidden">
            <div className="px-4 py-3 border-b border-[#E2E8F0] bg-[#F8FAFC] font-semibold text-[13.5px] flex items-center gap-2 text-[#0F172A]">
              <FileAudio className="w-4 h-4 text-[#1D4ED8]" /> Call Recordings ({data.recordings.length})
            </div>
            <div className="divide-y divide-[#E2E8F0] max-h-80 overflow-y-auto text-[12.5px]">
              {data.recordings.length === 0 ? (
                <div className="p-5 text-center text-[#64748B]">No recordings linked to this prisoner.</div>
              ) : (
                data.recordings.map((r) => (
                  <div key={r.id} className="p-3.5 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <Link href={`/recordings/${r.id}`} className="font-semibold text-[#1D4ED8] hover:underline">
                        {r.title}
                      </Link>
                      <StatusBadge status={r.processing_status} />
                    </div>
                    <div className="text-[11px] font-mono text-[#64748B]">
                      {r.reference_code} · {formatDuration(r.duration_seconds)} · SHA-256: {r.integrity_hash_sha256.slice(0, 14)}…
                    </div>
                    <button
                      type="button"
                      onClick={() => openReviewBundle(r.id)}
                      className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#0F172A] hover:underline pt-0.5 cursor-pointer"
                    >
                      <FileText className="w-3 h-3" /> Open Review &amp; Handover Bundle
                    </button>
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="p360-card overflow-hidden">
            <div className="px-4 py-3 border-b border-[#E2E8F0] bg-[#F8FAFC] font-semibold text-[13.5px] flex items-center gap-2 text-[#0F172A]">
              <Radio className="w-4 h-4 text-[#1D4ED8]" /> Live Monitoring Calls ({data.calls.length})
            </div>
            <div className="divide-y divide-[#E2E8F0] max-h-80 overflow-y-auto text-[12.5px]">
              {data.calls.length === 0 ? (
                <div className="p-5 text-center text-[#64748B]">No live calls linked to this prisoner.</div>
              ) : (
                data.calls.map((c) => (
                  <div key={c.id} className="p-3.5 flex items-center justify-between gap-2">
                    <div>
                      <div className="font-mono font-semibold text-[#0F172A]">{c.session_code}</div>
                      <div className="text-[11.5px] text-[#64748B]">
                        {formatDateTime(c.started_at)} · {formatDuration(c.duration_seconds)} · {c.chunks_received} chunks
                      </div>
                    </div>
                    <StatusBadge status={c.status} />
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      )}

      {perms.can_view_reviews && (
        <div className="grid lg:grid-cols-2 gap-5">
          <section className="p360-card overflow-hidden">
            <div className="px-4 py-3 border-b border-[#E2E8F0] bg-[#F8FAFC] font-semibold text-[13.5px] flex items-center gap-2 text-[#0F172A]">
              <AlertTriangle className="w-4 h-4 text-[#DC2626]" /> Flagged AI Alerts ({data.alerts.length})
            </div>
            <div className="divide-y divide-[#E2E8F0] max-h-64 overflow-y-auto text-[12.5px]">
              {data.alerts.length === 0 ? (
                <div className="p-5 text-center text-[#64748B]">No alerts linked to this prisoner.</div>
              ) : (
                data.alerts.map((al) => (
                  <div key={al.id} className="p-3.5 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <Link href="/alerts" className="font-mono font-semibold text-[11.5px] text-[#1D4ED8] hover:underline">
                        {al.alert_code} · {al.category_name}
                      </Link>
                      <div className="flex items-center gap-1.5">
                        <PriorityBadge priority={al.priority} />
                        <StatusBadge status={al.status} />
                      </div>
                    </div>
                    <p className="text-[#475569] line-clamp-2">“{al.excerpt}”</p>
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="p360-card overflow-hidden">
            <div className="px-4 py-3 border-b border-[#E2E8F0] bg-[#F8FAFC] font-semibold text-[13.5px] flex items-center gap-2 text-[#0F172A]">
              <ShieldAlert className="w-4 h-4 text-[#DC2626]" /> Review Cases &amp; Incidents ({data.incidents.length})
            </div>
            <div className="divide-y divide-[#E2E8F0] max-h-64 overflow-y-auto text-[12.5px]">
              {data.incidents.length === 0 ? (
                <div className="p-5 text-center text-[#64748B]">No linked cases.</div>
              ) : (
                data.incidents.map((inc) => (
                  <div key={inc.id} className="p-3 flex items-center justify-between gap-2">
                    <div>
                      <Link href="/incidents" className="font-semibold text-[#1D4ED8] hover:underline">{inc.title}</Link>
                      <div className="text-[11px] font-mono text-[#64748B]">
                        {inc.reference_code} · {formatDateTime(inc.created_at)}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <PriorityBadge priority={inc.priority} />
                      <StatusBadge status={inc.status} />
                    </div>
                  </div>
                ))
              )}
            </div>
          </section>
        </div>
      )}

      {/* Contacts (Permission-Gated) + Audit History */}
      <div className="grid lg:grid-cols-2 gap-5">
        {perms.can_view_contacts && (
          <section className="p360-card overflow-hidden">
            <div className="px-4 py-3 border-b border-[#E2E8F0] bg-[#F8FAFC] font-semibold text-[13.5px] flex items-center gap-2 text-[#0F172A]">
              <UserCheck className="w-4 h-4 text-[#1D4ED8]" /> Approved Contacts ({data.contacts.length})
            </div>
            <div className="divide-y divide-[#E2E8F0] max-h-64 overflow-y-auto text-[12.5px]">
              {data.contacts.length === 0 ? (
                <div className="p-5 text-center text-[#64748B]">No contacts registered.</div>
              ) : (
                data.contacts.map((c) => (
                  <div key={c.id} className="p-3 flex items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-[#0F172A] flex items-center gap-1.5">
                        {c.contact_name}
                        {c.is_legal_privileged && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 bg-[#FAF3D6] border border-[#D9D3B8] rounded-lg">
                            <Shield className="w-2.5 h-2.5" /> Legal
                          </span>
                        )}
                      </div>
                      <div className="text-[11.5px] text-[#64748B]">{c.relationship_type}</div>
                    </div>
                    <StatusBadge status={c.approval_status} />
                  </div>
                ))
              )}
            </div>
          </section>
        )}

        <section className={`p360-card overflow-hidden ${perms.can_view_contacts ? "" : "lg:col-span-2"}`}>
          <div className="px-4 py-3 border-b border-[#E2E8F0] bg-[#F8FAFC] font-semibold text-[13.5px] flex items-center gap-2 text-[#0F172A]">
            <History className="w-4 h-4 text-[#1D4ED8]" /> Admission &amp; Cell Audit Log ({data.history.length})
          </div>
          <div className="divide-y divide-[#E2E8F0] max-h-64 overflow-y-auto text-[12.5px]">
            {data.history.length === 0 ? (
              <div className="p-5 text-center text-[#64748B]">No history events logged.</div>
            ) : (
              data.history.map((h) => (
                <div key={h.id} className="p-3 flex items-center justify-between gap-3">
                  <div>
                    <span className="font-mono font-semibold text-[#0F172A]">{h.event_type}</span>
                    <span className="text-[#475569]"> — {h.summary}</span>
                    <div className="text-[11px] text-[#64748B]">{h.actor_email}</div>
                  </div>
                  <span className="text-[11px] text-[#64748B] whitespace-nowrap">{formatDateTime(h.created_at)}</span>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {/* Transfer Cell Modal */}
      {showTransfer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
          <form onSubmit={handleTransfer} className="w-full max-w-lg bg-white border border-[#E2E8F0] rounded-xl shadow-xl p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
              <div>
                <h2 className="text-[16px] font-bold text-[#0F172A]">Transfer Cell — {p.full_name}</h2>
                <p className="text-[12px] text-[#64748B]">
                  Current cell: {p.block_ward || "Unassigned"} · {p.cell_number || "—"}
                </p>
              </div>
              <button type="button" onClick={() => setShowTransfer(false)} className="text-[#64748B] hover:text-[#0F172A]">
                <X className="w-4 h-4" />
              </button>
            </div>

            {tError && (
              <div className="p-3 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-[12.5px] text-[#DC2626] flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{tError}</span>
              </div>
            )}

            <div className="space-y-3 text-[13px]">
              <div>
                <label className="block text-[11.5px] font-semibold text-[#475569] mb-1">Destination Cell *</label>
                <select
                  value={tCellId}
                  onChange={(e) => setTCellId(e.target.value)}
                  className="w-full h-9 px-3 bg-[#F8FAFC] border border-[#CBD5E1] rounded-lg"
                >
                  <option value="">-- Select Destination Cell --</option>
                  {data.available_cells.map((c) => {
                    const isSame = c.id === p.cell_id;
                    return (
                      <option key={c.id} value={c.id} disabled={c.is_full || isSame}>
                        {c.block_ward} · {c.cell_number} — {c.current_occupancy}/{c.capacity} {isSame ? "(CURRENT)" : c.is_full ? "(FULL)" : `(${c.available_beds} free)`}
                      </option>
                    );
                  })}
                </select>
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11.5px] font-semibold text-[#475569] mb-1">Transfer Time *</label>
                  <input
                    type="datetime-local"
                    value={tMovedAt}
                    onChange={(e) => setTMovedAt(e.target.value)}
                    className="w-full h-9 px-3 bg-[#F8FAFC] border border-[#CBD5E1] rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-[11.5px] font-semibold text-[#475569] mb-1">Approving Officer *</label>
                  <select
                    value={tApproverId}
                    onChange={(e) => setTApproverId(e.target.value)}
                    className="w-full h-9 px-3 bg-[#F8FAFC] border border-[#CBD5E1] rounded-lg"
                  >
                    {data.approving_officers.length === 0 ? (
                      <option value={user?.id || ""}>{user?.full_name || "Current Officer"}</option>
                    ) : (
                      data.approving_officers.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.full_name} ({u.role_code})
                        </option>
                      ))
                    )}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[11.5px] font-semibold text-[#475569] mb-1">Reason *</label>
                <textarea
                  rows={2}
                  value={tReason}
                  onChange={(e) => setTReason(e.target.value)}
                  placeholder="Reason for transfer"
                  className="w-full px-3 py-2 bg-[#F8FAFC] border border-[#CBD5E1] rounded-lg"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
              <button type="button" onClick={() => setShowTransfer(false)} className="px-4 py-2 text-[13px] border border-[#CBD5E1] rounded-lg cursor-pointer">
                Cancel
              </button>
              <button type="submit" disabled={tBusy} className="px-4 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 text-white text-[13px] font-semibold rounded-lg cursor-pointer">
                {tBusy ? "Recording…" : "Confirm Cell Transfer"}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
