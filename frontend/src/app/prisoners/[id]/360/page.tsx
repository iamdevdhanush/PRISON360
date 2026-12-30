"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowLeft,
  CalendarCheck,
  FileAudio,
  FileText,
  History,
  Shield,
  ShieldAlert,
  UserCheck,
} from "lucide-react";
import { API_BASE, apiFetch, getStoredToken } from "@/lib/api";
import { formatDateTime, formatDuration } from "@/lib/format";
import { PriorityBadge, StatusBadge } from "@/components/Badges";

interface Dossier360 {
  prisoner: {
    id: string;
    prisoner_code: string;
    full_name: string;
    photo_url?: string | null;
    age?: number | null;
    gender?: string | null;
    block_ward: string;
    cell_number: string;
    admission_date?: string | null;
    record_status: string;
    is_active: boolean;
    admin_notes: string;
  };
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

export default function Prisoner360Page() {
  const params = useParams<{ id: string }>();
  const [data, setData] = useState<Dossier360 | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    setLoading(true);
    setError("");
    apiFetch<Dossier360>(`/prisoners/${params.id}/360`)
      .then(setData)
      .catch((err) => setError(err instanceof Error ? err.message : "Failed to load Prisoner 360° dossier."))
      .finally(() => setLoading(false));
  }, [params.id]);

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
    return <div className="p-10 text-center text-sm text-ink-secondary">Loading Prisoner 360° dossier…</div>;
  }

  if (error || !data) {
    return (
      <div className="space-y-4">
        <Link href="/prisoners" className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-secondary hover:text-ink">
          <ArrowLeft className="w-3.5 h-3.5" /> Back to Prisoners
        </Link>
        <div className="p-6 bg-critical-soft border border-critical/30 text-critical-dark rounded-sm text-sm">
          {error || "Prisoner record not found."}
        </div>
      </div>
    );
  }

  const p = data.prisoner;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex items-center gap-3">
          <Link href="/prisoners" className="p-2 bg-white border border-canvas-border rounded-sm hover:border-obsidian">
            <ArrowLeft className="w-4 h-4" />
          </Link>
          <div>
            <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-secondary">
              Unified Prisoner 360° Dossier
            </div>
            <h1 className="text-2xl font-bold text-ink flex items-center gap-2 flex-wrap">
              {p.full_name}
              <span className="font-mono text-[13px] font-semibold px-2 py-0.5 bg-[#FAF6E6] border border-[#E2DCC5] rounded-sm text-[#36462E]">
                {p.prisoner_code}
              </span>
            </h1>
          </div>
        </div>
        <Link
          href={`/prisoners/${p.id}`}
          className="px-3.5 py-2 bg-white border border-canvas-border hover:border-obsidian rounded-sm text-[12.5px] font-medium self-start sm:self-auto"
        >
          Manage Profile &amp; Contacts
        </Link>
      </div>

      {/* Top Profile Banner + KPI strip */}
      <div className="grid lg:grid-cols-12 gap-4">
        <div className="lg:col-span-6 bg-white border border-canvas-border rounded-sm p-5 flex items-start gap-4">
          {p.photo_url ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={p.photo_url}
              alt={p.full_name}
              className="w-20 h-24 object-cover rounded-sm border border-canvas-border shrink-0"
            />
          ) : (
            <div className="w-20 h-24 rounded-sm bg-[#F5F5F3] border border-canvas-border flex items-center justify-center text-ink-tertiary font-mono text-xs shrink-0">
              NO PHOTO
            </div>
          )}
          <div className="space-y-1.5 text-[13px] min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <StatusBadge status={p.record_status} />
              <span
                className={`px-2 py-0.5 rounded-sm text-[11px] font-semibold ${
                  p.is_active ? "bg-[#EAF3ED] text-[#254C33]" : "bg-[#FCECEC] text-[#8A2424]"
                }`}
              >
                {p.is_active ? "ACTIVE" : "INACTIVE"}
              </span>
            </div>
            <div>
              <strong>Block / Cell:</strong> {p.block_ward || "—"} / {p.cell_number || "—"}
            </div>
            <div>
              <strong>Age / Gender:</strong> {p.age ?? "—"} / {p.gender || "—"}
            </div>
            {p.admission_date && (
              <div>
                <strong>Admitted:</strong> {p.admission_date}
              </div>
            )}
            {p.admin_notes && <p className="text-[12px] text-ink-secondary pt-1">{p.admin_notes}</p>}
          </div>
        </div>

        <div className="lg:col-span-6 grid grid-cols-2 sm:grid-cols-3 gap-3">
          {[
            { label: "Approved Contacts", val: data.contacts.length, icon: UserCheck },
            { label: "Visits Recorded", val: data.visits.length, icon: CalendarCheck },
            { label: "Audio Recordings", val: data.recordings.length, icon: FileAudio },
            { label: "AI Alerts", val: data.alerts.length, icon: AlertTriangle },
            { label: "Case Incidents", val: data.incidents.length, icon: ShieldAlert },
            { label: "Audit Events", val: data.history.length, icon: History },
          ].map((k) => {
            const Icon = k.icon;
            return (
              <div key={k.label} className="bg-white border border-canvas-border rounded-sm p-3.5 flex flex-col justify-between">
                <div className="flex items-center justify-between text-ink-secondary">
                  <span className="text-[11px] font-semibold uppercase tracking-wide">{k.label}</span>
                  <Icon className="w-3.5 h-3.5 text-[#B88C28]" />
                </div>
                <div className="text-2xl font-bold text-ink tabular-nums mt-2">{k.val}</div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Contacts + Incidents */}
      <div className="grid lg:grid-cols-2 gap-5">
        <section className="bg-white border border-canvas-border rounded-sm overflow-hidden">
          <div className="px-4 py-3 border-b border-canvas-border bg-[#FAF6E6] font-semibold text-[13.5px] flex items-center gap-2">
            <UserCheck className="w-4 h-4 text-[#36462E]" /> Approved Contacts ({data.contacts.length})
          </div>
          <div className="divide-y divide-canvas-border max-h-64 overflow-y-auto text-[12.5px]">
            {data.contacts.length === 0 ? (
              <div className="p-5 text-center text-ink-tertiary">No contacts registered.</div>
            ) : (
              data.contacts.map((c) => (
                <div key={c.id} className="p-3 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-ink flex items-center gap-1.5">
                      {c.contact_name}
                      {c.is_legal_privileged && (
                        <span className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 bg-[#FAF3D6] border border-[#D9D3B8] rounded-sm">
                          <Shield className="w-2.5 h-2.5" /> Legal
                        </span>
                      )}
                    </div>
                    <div className="text-[11.5px] text-ink-secondary">{c.relationship_type}</div>
                  </div>
                  <StatusBadge status={c.approval_status} />
                </div>
              ))
            )}
          </div>
        </section>

        <section className="bg-white border border-canvas-border rounded-sm overflow-hidden">
          <div className="px-4 py-3 border-b border-canvas-border bg-[#FAF6E6] font-semibold text-[13.5px] flex items-center gap-2">
            <ShieldAlert className="w-4 h-4 text-[#8A2424]" /> Case Incidents ({data.incidents.length})
          </div>
          <div className="divide-y divide-canvas-border max-h-64 overflow-y-auto text-[12.5px]">
            {data.incidents.length === 0 ? (
              <div className="p-5 text-center text-ink-tertiary">No linked incidents.</div>
            ) : (
              data.incidents.map((inc) => (
                <div key={inc.id} className="p-3 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-ink">{inc.title}</div>
                    <div className="text-[11px] font-mono text-ink-tertiary">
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

      {/* Visit History & Escorting Constables */}
      <section className="bg-white border border-canvas-border rounded-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-canvas-border bg-[#FAF6E6] font-semibold text-[13.5px] flex items-center gap-2">
          <CalendarCheck className="w-4 h-4 text-[#36462E]" /> Visit History &amp; Escorting Constables ({data.visits.length})
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-[12.5px]">
            <thead className="bg-canvas border-b border-canvas-border">
              <tr>
                <th className="p-3">Assignment</th>
                <th className="p-3">Visitor</th>
                <th className="p-3">Constable</th>
                <th className="p-3">Room</th>
                <th className="p-3">Scheduled (IST)</th>
                <th className="p-3">Gate Check-In</th>
                <th className="p-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-canvas-border">
              {data.visits.length === 0 ? (
                <tr>
                  <td colSpan={7} className="p-6 text-center text-ink-tertiary">No visits recorded for this prisoner.</td>
                </tr>
              ) : (
                data.visits.map((v) => (
                  <tr key={v.id}>
                    <td className="p-3 font-mono font-semibold">{v.assignment_code}</td>
                    <td className="p-3">
                      {v.visitor_name} <span className="text-ink-tertiary">({v.visitor_relationship})</span>
                    </td>
                    <td className="p-3">
                      {v.constable_name} <span className="font-mono text-[11px] text-ink-tertiary">{v.constable_badge}</span>
                    </td>
                    <td className="p-3 font-mono">{v.room_number}</td>
                    <td className="p-3 tabular-nums">{formatDateTime(v.start_time)}</td>
                    <td className="p-3 text-[11.5px] text-ink-secondary">
                      {v.visitor_checked_in_at ? formatDateTime(v.visitor_checked_in_at) : "—"}
                    </td>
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

      {/* Recordings + Alerts */}
      <div className="grid lg:grid-cols-2 gap-5">
        <section className="bg-white border border-canvas-border rounded-sm overflow-hidden">
          <div className="px-4 py-3 border-b border-canvas-border bg-[#FAF6E6] font-semibold text-[13.5px] flex items-center gap-2">
            <FileAudio className="w-4 h-4 text-[#36462E]" /> Call Recordings ({data.recordings.length})
          </div>
          <div className="divide-y divide-canvas-border max-h-80 overflow-y-auto text-[12.5px]">
            {data.recordings.length === 0 ? (
              <div className="p-5 text-center text-ink-tertiary">No recordings linked to this prisoner.</div>
            ) : (
              data.recordings.map((r) => (
                <div key={r.id} className="p-3.5 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <Link href={`/recordings?id=${r.id}`} className="font-semibold text-ink hover:underline">
                      {r.title}
                    </Link>
                    <StatusBadge status={r.processing_status} />
                  </div>
                  <div className="text-[11px] font-mono text-ink-tertiary">
                    {r.reference_code} · {formatDuration(r.duration_seconds)} · SHA-256: {r.integrity_hash_sha256.slice(0, 14)}…
                  </div>
                  <button
                    type="button"
                    onClick={() => openReviewBundle(r.id)}
                    className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[#153523] hover:underline pt-0.5"
                  >
                    <FileText className="w-3 h-3" /> Open Review &amp; Handover Bundle (PDF)
                  </button>
                </div>
              ))
            )}
          </div>
        </section>

        <section className="bg-white border border-canvas-border rounded-sm overflow-hidden">
          <div className="px-4 py-3 border-b border-canvas-border bg-[#FAF6E6] font-semibold text-[13.5px] flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-[#8A2424]" /> Flagged AI Alerts ({data.alerts.length})
          </div>
          <div className="divide-y divide-canvas-border max-h-80 overflow-y-auto text-[12.5px]">
            {data.alerts.length === 0 ? (
              <div className="p-5 text-center text-ink-tertiary">No alerts linked to this prisoner.</div>
            ) : (
              data.alerts.map((al) => (
                <div key={al.id} className="p-3.5 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono font-semibold text-[11.5px]">{al.alert_code} · {al.category_name}</span>
                    <div className="flex items-center gap-1.5">
                      <PriorityBadge priority={al.priority} />
                      <StatusBadge status={al.status} />
                    </div>
                  </div>
                  <p className="text-ink-secondary line-clamp-2">“{al.excerpt}”</p>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {/* Audit History */}
      <section className="bg-white border border-canvas-border rounded-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-canvas-border bg-[#FAF6E6] font-semibold text-[13.5px] flex items-center gap-2">
          <History className="w-4 h-4 text-[#36462E]" /> Recent Administrative History ({data.history.length})
        </div>
        <div className="divide-y divide-canvas-border max-h-64 overflow-y-auto text-[12.5px]">
          {data.history.length === 0 ? (
            <div className="p-5 text-center text-ink-tertiary">No history events logged.</div>
          ) : (
            data.history.map((h) => (
              <div key={h.id} className="p-3 flex items-center justify-between gap-3">
                <div>
                  <span className="font-mono font-semibold text-ink">{h.event_type}</span>
                  <span className="text-ink-secondary"> — {h.summary}</span>
                  <div className="text-[11px] text-ink-tertiary">{h.actor_email}</div>
                </div>
                <span className="text-[11px] text-ink-tertiary whitespace-nowrap">{formatDateTime(h.created_at)}</span>
              </div>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
