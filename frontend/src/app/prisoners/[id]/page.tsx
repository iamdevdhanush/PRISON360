"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  History,
  Phone,
  Plus,
  Radio,
  Shield,
  UserCheck,
} from "lucide-react";
import { apiFetch } from "@/lib/api";
import { formatDateTime, formatDuration } from "@/lib/format";
import { PriorityBadge, StatusBadge } from "@/components/Badges";
import { EmptyState } from "@/components/EmptyState";
import { useAuth } from "@/lib/auth";

interface Contact {
  id: string;
  contact_code: string;
  contact_name: string;
  relationship_type: string;
  verified_reference: string;
  is_legal_privileged: boolean;
  approval_status: string;
  calling_permission_status: string;
  verification_date?: string | null;
  authorising_officer_name: string;
  notes: string;
}

interface HistoryEvent {
  id: string;
  actor_email: string;
  actor_role: string;
  event_type: string;
  summary: string;
  previous_values: Record<string, unknown>;
  new_values: Record<string, unknown>;
  created_at: string;
}

interface ProfileData {
  prisoner: {
    id: string;
    prisoner_code: string;
    official_ref: string;
    full_name: string;
    prison_id: string;
    prison_name: string;
    prison_code: string;
    block_ward: string;
    admission_date?: string | null;
    record_status: string;
    calling_allowed: boolean;
    calling_restriction_reason: string;
    admin_notes: string;
    created_at: string;
  };
  contacts: Contact[];
  contacts_restricted: boolean;
  sessions: { id: string; session_code: string; status: string; started_at: string; duration_seconds: number }[];
  recordings: { id: string; reference_code: string; title: string; duration_seconds: number; processing_status: string; identity_note: string }[];
  alerts: { id: string; alert_code: string; category_name: string; priority: string; status: string; summary: string }[];
  incidents: { id: string; reference_code: string; title: string; priority: string; status: string }[];
  history: HistoryEvent[];
}

const TABS = [
  { id: "overview", label: "Overview" },
  { id: "contacts", label: "Approved Contacts" },
  { id: "calling", label: "Calling Permissions" },
  { id: "sessions", label: "Related Sessions" },
  { id: "history", label: "Admin History" },
];

export default function PrisonerProfilePage() {
  const params = useParams<{ id: string }>();
  const { hasPermission } = useAuth();
  const canManagePrisoner = hasPermission("prisoners:manage");
  const canManageContacts = hasPermission("contacts:manage");

  const [tab, setTab] = useState("overview");
  const [data, setData] = useState<ProfileData | null>(null);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; msg: string } | null>(null);

  // Calling permission state
  const [callReason, setCallReason] = useState("");
  const [blockEdit, setBlockEdit] = useState("");
  const [statusEdit, setStatusEdit] = useState("ACTIVE");
  const [notesEdit, setNotesEdit] = useState("");

  // Add contact form
  const [showAddContact, setShowAddContact] = useState(false);
  const [cName, setCName] = useState("");
  const [cRel, setCRel] = useState("");
  const [cRef, setCRef] = useState("");
  const [cLegal, setCLegal] = useState(false);

  const load = useCallback(async () => {
    const res = await apiFetch<ProfileData>(`/prisoners/${params.id}`);
    setData(res);
    setCallReason(res.prisoner.calling_restriction_reason || "");
    setBlockEdit(res.prisoner.block_ward || "");
    setStatusEdit(res.prisoner.record_status || "ACTIVE");
    setNotesEdit(res.prisoner.admin_notes || "");
  }, [params.id]);

  useEffect(() => {
    load().catch((err) => setFeedback({ type: "err", msg: err instanceof Error ? err.message : "Failed to load profile." }));
  }, [load]);

  async function saveOverview(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    await apiFetch(`/prisoners/${params.id}`, {
      method: "PATCH",
      body: JSON.stringify({ block_ward: blockEdit, record_status: statusEdit, admin_notes: notesEdit }),
    });
    setFeedback({ type: "ok", msg: "Prisoner record updated and logged." });
    load();
  }

  async function toggleCalling(allowed: boolean) {
    setFeedback(null);
    await apiFetch(`/prisoners/${params.id}`, {
      method: "PATCH",
      body: JSON.stringify({ calling_allowed: allowed, calling_restriction_reason: callReason }),
    });
    setFeedback({ type: "ok", msg: `Calling permission updated to ${allowed ? "ALLOWED" : "RESTRICTED"}.` });
    load();
  }

  async function addContact(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    await apiFetch(`/prisoners/${params.id}/contacts`, {
      method: "POST",
      body: JSON.stringify({
        contact_name: cName,
        relationship_type: cRel,
        verified_reference: cRef,
        is_legal_privileged: cLegal,
      }),
    });
    setCName(""); setCRel(""); setCRef(""); setCLegal(false);
    setShowAddContact(false);
    setFeedback({ type: "ok", msg: "Contact added as PENDING verification." });
    load();
  }

  async function updateContact(id: string, body: Record<string, unknown>) {
    setFeedback(null);
    await apiFetch(`/contacts/${id}`, { method: "PATCH", body: JSON.stringify(body) });
    setFeedback({ type: "ok", msg: "Contact updated and recorded in history." });
    load();
  }

  if (!data) {
    return <div className="py-12 text-sm text-ink-secondary">Loading prisoner profile…</div>;
  }

  const p = data.prisoner;

  return (
    <div className="space-y-6">
      <div>
        <Link href="/prisoners" className="inline-flex items-center gap-1.5 text-[12.5px] text-ink-secondary hover:text-ink mb-3">
          <ArrowLeft className="w-3.5 h-3.5" /> Back to Directory
        </Link>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <div className="flex items-center gap-2.5">
              <span className="font-mono text-[12px] text-ink-secondary">{p.prisoner_code}</span>
              <StatusBadge status={p.record_status} />
            </div>
            <h1 className="mt-1">{p.full_name}</h1>
            <p className="text-[13px] text-ink-secondary mt-0.5">
              Ref: {p.official_ref} · {p.prison_name} ({p.prison_code}){p.block_ward ? ` · ${p.block_ward}` : ""}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Link
              href={`/prisoners/${p.id}/360`}
              className="text-[12px] font-semibold px-3 py-1.5 rounded-lg bg-[#153523] hover:bg-[#1E4A31] text-white"
            >
              Open 360° Dossier
            </Link>
            <span className={`text-[12px] font-medium px-3 py-1.5 rounded-lg border ${
              p.calling_allowed ? "bg-success-soft text-success-dark border-success/30" : "bg-critical-soft text-critical-dark border-critical/30"
            }`}>
              Calling: {p.calling_allowed ? "ALLOWED" : "RESTRICTED"}
            </span>
          </div>
        </div>
      </div>

      {feedback && (
        <div className={`px-4 py-2.5 rounded-lg border text-[13px] flex items-center gap-2 ${
          feedback.type === "ok" ? "bg-success-soft border-success/30 text-success-dark" : "bg-critical-soft border-critical/30 text-critical-dark"
        }`}>
          {feedback.type === "ok" ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
          {feedback.msg}
        </div>
      )}

      <div className="flex flex-wrap gap-1 border-b border-canvas-border">
        {TABS.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`px-3.5 py-2.5 text-[13px] font-medium border-b-2 transition-colors ${
              tab === t.id ? "border-amberx text-ink bg-white" : "border-transparent text-ink-secondary hover:text-ink"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* OVERVIEW */}
      {tab === "overview" && (
        <form onSubmit={saveOverview} className="bg-white border border-canvas-border rounded-lg p-6 space-y-4">
          <div className="grid sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-[11.5px] font-medium text-ink-secondary mb-1">Block / Ward</label>
              <input disabled={!canManagePrisoner} value={blockEdit} onChange={(e) => setBlockEdit(e.target.value)} className="w-full px-3 py-2 bg-canvas border border-canvas-border rounded-lg text-[13px] disabled:opacity-70" />
            </div>
            <div>
              <label className="block text-[11.5px] font-medium text-ink-secondary mb-1">Record Status</label>
              <select disabled={!canManagePrisoner} value={statusEdit} onChange={(e) => setStatusEdit(e.target.value)} className="w-full px-3 py-2 bg-canvas border border-canvas-border rounded-lg text-[13px] disabled:opacity-70">
                <option value="ACTIVE">Active</option>
                <option value="TRANSFERRED">Transferred</option>
                <option value="RELEASED">Released</option>
                <option value="ARCHIVED">Archived</option>
              </select>
            </div>
            <div>
              <label className="block text-[11.5px] font-medium text-ink-secondary mb-1">Admission Date</label>
              <div className="px-3 py-2 bg-canvas border border-canvas-border rounded-lg text-[13px] text-ink-secondary">{p.admission_date || "Not recorded"}</div>
            </div>
          </div>
          <div>
            <label className="block text-[11.5px] font-medium text-ink-secondary mb-1">Administrative Notes</label>
            <textarea disabled={!canManagePrisoner} rows={3} value={notesEdit} onChange={(e) => setNotesEdit(e.target.value)} className="w-full px-3 py-2 bg-canvas border border-canvas-border rounded-lg text-[13px] disabled:opacity-70" />
          </div>
          {canManagePrisoner && (
            <div className="flex justify-end">
              <button type="submit" className="px-4 py-2 bg-obsidian text-white text-[13px] font-medium rounded-lg">Save Changes</button>
            </div>
          )}
        </form>
      )}

      {/* APPROVED CONTACTS */}
      {tab === "contacts" && (
        <div className="space-y-4">
          {data.contacts_restricted ? (
            <div className="bg-white border border-canvas-border rounded-lg p-8 text-center text-sm text-ink-secondary">
              Your role does not have permission to view external contact details.
            </div>
          ) : (
            <>
              <div className="flex items-center justify-between">
                <p className="text-[12.5px] text-ink-secondary">
                  Contacts marked <strong>Privileged Legal</strong> are protected and blocked from monitoring sessions.
                </p>
                {canManageContacts && (
                  <button onClick={() => setShowAddContact((v) => !v)} className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-obsidian text-white text-[13px] font-medium rounded-lg">
                    <Plus className="w-4 h-4 text-amberx" /> Add Contact
                  </button>
                )}
              </div>

              {showAddContact && (
                <form onSubmit={addContact} className="bg-white border border-canvas-border rounded-lg p-5 grid sm:grid-cols-3 gap-3">
                  <input required value={cName} onChange={(e) => setCName(e.target.value)} placeholder="Contact name" className="px-3 py-2 bg-canvas border border-canvas-border rounded-lg text-[13px]" />
                  <input required value={cRel} onChange={(e) => setCRel(e.target.value)} placeholder="Relationship (e.g. Spouse, Counsel)" className="px-3 py-2 bg-canvas border border-canvas-border rounded-lg text-[13px]" />
                  <input value={cRef} onChange={(e) => setCRef(e.target.value)} placeholder="Verified contact reference" className="px-3 py-2 bg-canvas border border-canvas-border rounded-lg text-[13px] font-mono" />
                  <label className="sm:col-span-2 flex items-center gap-2 text-[12.5px] text-ink-secondary cursor-pointer">
                    <input type="checkbox" checked={cLegal} onChange={(e) => setCLegal(e.target.checked)} />
                    Privileged Legal Communication (Exempt from monitoring)
                  </label>
                  <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => setShowAddContact(false)} className="px-3 py-1.5 text-[12.5px] border border-canvas-border rounded-lg">Cancel</button>
                    <button type="submit" className="px-3.5 py-1.5 bg-obsidian text-white text-[12.5px] font-medium rounded-lg">Save</button>
                  </div>
                </form>
              )}

              <div className="bg-white border border-canvas-border rounded-lg divide-y divide-canvas-border">
                {data.contacts.length === 0 ? (
                  <EmptyState icon={UserCheck} title="No approved contacts" description="Add external contacts to track approval status, verification date, and calling permissions." />
                ) : (
                  data.contacts.map((c) => (
                    <div key={c.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-ink">{c.contact_name}</span>
                          <span className="text-[12px] text-ink-secondary">({c.relationship_type})</span>
                          {c.is_legal_privileged && (
                            <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold uppercase px-1.5 py-0.5 bg-[#FAF3D6] border border-[#D9D3B8] text-[#0F172A] rounded-lg">
                              <Shield className="w-3 h-3" /> Privileged Legal
                            </span>
                          )}
                        </div>
                        <div className="text-[11.5px] text-ink-secondary font-mono mt-0.5">
                          {c.contact_code}{c.verified_reference ? ` · Ref: ${c.verified_reference}` : ""}{c.authorising_officer_name ? ` · Auth by: ${c.authorising_officer_name}` : ""}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <StatusBadge status={c.approval_status} />
                        {canManageContacts && c.approval_status !== "APPROVED" && (
                          <button onClick={() => updateContact(c.id, { approval_status: "APPROVED", calling_permission_status: "ALLOWED" })} className="px-2.5 py-1 text-[12px] bg-success text-white rounded-lg">Approve</button>
                        )}
                        {canManageContacts && c.approval_status === "APPROVED" && (
                          <button onClick={() => updateContact(c.id, { approval_status: "SUSPENDED", calling_permission_status: "BLOCKED" })} className="px-2.5 py-1 text-[12px] bg-critical-soft border border-critical/30 text-critical-dark rounded-lg">Suspend</button>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* CALLING PERMISSIONS */}
      {tab === "calling" && (
        <div className="bg-white border border-canvas-border rounded-lg p-6 space-y-4">
          <div className="flex items-center gap-2.5">
            <Phone className="w-4 h-4 text-amberx" />
            <h2 className="text-[15px] text-ink">Current Status: {p.calling_allowed ? "Calling Allowed" : "Calling Restricted"}</h2>
          </div>
          <textarea
            disabled={!canManagePrisoner}
            rows={2}
            value={callReason}
            onChange={(e) => setCallReason(e.target.value)}
            placeholder="Reason for calling permission change (recorded in audit trail)…"
            className="w-full px-3 py-2 bg-canvas border border-canvas-border rounded-lg text-[13px] disabled:opacity-70"
          />
          {canManagePrisoner && (
            <div className="flex gap-2">
              <button onClick={() => toggleCalling(true)} className="px-4 py-2 bg-success text-white text-[13px] font-medium rounded-lg">Allow Calling</button>
              <button onClick={() => toggleCalling(false)} className="px-4 py-2 bg-critical text-white text-[13px] font-medium rounded-lg">Restrict Calling</button>
            </div>
          )}
        </div>
      )}

      {/* RELATED SESSIONS */}
      {tab === "sessions" && (
        <div className="space-y-4">
          <p className="text-[12px] text-ink-secondary">
            Associations are provided by calling-system references only. Speaker diarization is never treated as verified identity.
          </p>
          <div className="bg-white border border-canvas-border rounded-lg divide-y divide-canvas-border">
            {data.sessions.length === 0 && data.recordings.length === 0 ? (
              <EmptyState icon={Radio} title="No linked sessions or recordings" description="When an authorised audio session or recording references this prisoner ID, it will appear here." />
            ) : (
              <>
                {data.recordings.map((r) => (
                  <Link key={r.id} href={`/recordings?id=${r.id}`} className="block p-4 hover:bg-canvas/50">
                    <div className="flex items-center justify-between">
                      <span className="font-medium text-ink">{r.title}</span>
                      <StatusBadge status={r.processing_status} />
                    </div>
                    <div className="text-[11.5px] text-ink-secondary mt-0.5 font-mono">
                      {r.reference_code} · {formatDuration(r.duration_seconds)}
                    </div>
                  </Link>
                ))}
                {data.alerts.map((a) => (
                  <div key={a.id} className="p-4 flex items-center justify-between">
                    <div>
                      <div className="text-[13px] font-medium text-ink">{a.summary}</div>
                      <div className="text-[11.5px] text-ink-secondary font-mono">{a.alert_code} · {a.category_name}</div>
                    </div>
                    <PriorityBadge priority={a.priority} />
                  </div>
                ))}
              </>
            )}
          </div>
        </div>
      )}

      {/* ADMINISTRATIVE HISTORY */}
      {tab === "history" && (
        <div className="bg-white border border-canvas-border rounded-lg divide-y divide-canvas-border">
          {data.history.length === 0 ? (
            <EmptyState icon={History} title="No history events recorded" description="All changes to this prisoner record, contacts, and calling permissions appear here." />
          ) : (
            data.history.map((h) => (
              <div key={h.id} className="p-4 space-y-1.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <span className="font-mono text-[12px] font-semibold text-ink">{h.event_type}</span>
                  <span className="text-[11.5px] text-ink-tertiary">{formatDateTime(h.created_at)}</span>
                </div>
                <p className="text-[13px] text-ink">{h.summary}</p>
                <div className="text-[11.5px] text-ink-secondary">{h.actor_email} ({h.actor_role})</div>
                {(Object.keys(h.previous_values || {}).length > 0 || Object.keys(h.new_values || {}).length > 0) && (
                  <pre className="text-[11px] font-mono bg-canvas p-2 border border-canvas-border rounded-lg overflow-x-auto">
                    {JSON.stringify({ previous: h.previous_values, new: h.new_values })}
                  </pre>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}

