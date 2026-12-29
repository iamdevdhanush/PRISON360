"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AlertCircle, Building2, CheckCircle2, Plus, Search, Users, X } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { StatusBadge } from "@/components/Badges";
import { EmptyState } from "@/components/EmptyState";
import { useAuth } from "@/lib/auth";

interface PrisonItem {
  id: string;
  code: string;
  name: string;
  location: string;
  is_active: boolean;
  prisoner_count: number;
  officer_count: number;
  source_count: number;
}

interface PrisonerItem {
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
  contact_count: number;
  approved_contact_count: number;
}

export default function PrisonersPage() {
  const { hasPermission } = useAuth();
  const canManage = hasPermission("prisoners:manage");
  const isGlobalAdmin = hasPermission("*");

  const [prisons, setPrisons] = useState<PrisonItem[]>([]);
  const [prisoners, setPrisoners] = useState<PrisonerItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; msg: string } | null>(null);

  // Filters
  const [search, setSearch] = useState("");
  const [prisonFilter, setPrisonFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");

  // Modals
  const [showPrisonModal, setShowPrisonModal] = useState(false);
  const [pCode, setPCode] = useState("");
  const [pName, setPName] = useState("");
  const [pLocation, setPLocation] = useState("");

  const [showRegisterModal, setShowRegisterModal] = useState(false);
  const [rRef, setRRef] = useState("");
  const [rName, setRName] = useState("");
  const [rPrisonId, setRPrisonId] = useState("");
  const [rBlock, setRBlock] = useState("");
  const [rAdmission, setRAdmission] = useState("");
  const [rNotes, setRNotes] = useState("");

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const prList = await apiFetch<PrisonItem[]>("/prisons");
      setPrisons(prList);
      if (prList.length > 0 && !rPrisonId) {
        setRPrisonId(prList[0].id);
      }

      const params = new URLSearchParams();
      if (search.trim()) params.set("search", search.trim());
      if (prisonFilter) params.set("prison_id", prisonFilter);
      if (statusFilter) params.set("status", statusFilter);
      const list = await apiFetch<PrisonerItem[]>(`/prisoners?${params.toString()}`);
      setPrisoners(list);
    } catch (err) {
      setFeedback({ type: "err", msg: err instanceof Error ? err.message : "Failed to load records." });
    } finally {
      setLoading(false);
    }
  }, [search, prisonFilter, statusFilter, rPrisonId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleCreatePrison(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    try {
      const created = await apiFetch<PrisonItem>("/prisons", {
        method: "POST",
        body: JSON.stringify({ code: pCode, name: pName, location: pLocation }),
      });
      setPCode(""); setPName(""); setPLocation("");
      setRPrisonId(created.id);
      setShowPrisonModal(false);
      setFeedback({ type: "ok", msg: `Prison ${created.code} registered.` });
      loadData();
    } catch (err) {
      setFeedback({ type: "err", msg: err instanceof Error ? err.message : "Could not create prison." });
    }
  }

  async function handleRegisterPrisoner(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    try {
      const created = await apiFetch<PrisonerItem>("/prisoners", {
        method: "POST",
        body: JSON.stringify({
          official_ref: rRef,
          full_name: rName,
          prison_id: rPrisonId,
          block_ward: rBlock,
          admission_date: rAdmission || null,
          admin_notes: rNotes,
        }),
      });
      setRRef(""); setRName(""); setRBlock(""); setRAdmission(""); setRNotes("");
      setShowRegisterModal(false);
      setFeedback({ type: "ok", msg: `Prisoner registered with ID ${created.prisoner_code}.` });
      loadData();
    } catch (err) {
      setFeedback({ type: "err", msg: err instanceof Error ? err.message : "Registration failed." });
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1>Prisoners</h1>
          <p className="text-[13.5px] text-ink-secondary mt-0.5">
            Register prisoners, manage approved contacts, and audit calling permissions.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {isGlobalAdmin && (
            <button
              onClick={() => setShowPrisonModal(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[13px] font-medium bg-white border border-canvas-border hover:border-obsidian text-ink rounded-sm"
            >
              <Building2 className="w-4 h-4" /> Manage Prisons
            </button>
          )}
          {canManage && (
            <button
              onClick={() => {
                if (prisons.length === 0 && isGlobalAdmin) {
                  setShowPrisonModal(true);
                  setFeedback({ type: "err", msg: "Register a prison facility first before registering prisoners." });
                } else {
                  setShowRegisterModal(true);
                }
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-obsidian hover:bg-obsidian-soft text-white text-[13px] font-medium rounded-sm"
            >
              <Plus className="w-4 h-4 text-amberx" /> Register Prisoner
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div className={`px-4 py-2.5 rounded-sm border text-[13px] flex items-center gap-2 ${
          feedback.type === "ok"
            ? "bg-success-soft border-success/30 text-success-dark"
            : "bg-critical-soft border-critical/30 text-critical-dark"
        }`}>
          {feedback.type === "ok" ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
          <span>{feedback.msg}</span>
        </div>
      )}

      {/* Search & Filters */}
      <div className="flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-ink-tertiary" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search name, Prisoner ID, reference, or block…"
            className="w-full pl-8 pr-3 py-2 bg-white border border-canvas-border rounded-sm text-[13px] focus:outline-none focus:border-obsidian"
          />
        </div>
        {prisons.length > 1 && (
          <select
            value={prisonFilter}
            onChange={(e) => setPrisonFilter(e.target.value)}
            className="px-3 py-2 bg-white border border-canvas-border rounded-sm text-[13px]"
          >
            <option value="">All Prisons</option>
            {prisons.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        )}
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-3 py-2 bg-white border border-canvas-border rounded-sm text-[13px]"
        >
          <option value="">All Statuses</option>
          <option value="ACTIVE">Active</option>
          <option value="TRANSFERRED">Transferred</option>
          <option value="RELEASED">Released</option>
          <option value="ARCHIVED">Archived</option>
        </select>
      </div>

      {/* Directory Table */}
      <div className="bg-white border border-canvas-border rounded-sm overflow-x-auto">
        {loading ? (
          <div className="p-10 text-center text-sm text-ink-secondary">Loading directory…</div>
        ) : prisoners.length === 0 ? (
          <EmptyState
            icon={Users}
            title="No prisoner records found"
            description={
              prisons.length === 0
                ? "Register a prison facility first, then add prisoner records to manage approved contacts and calling permissions."
                : "Register a prisoner record to begin managing approved contacts and associating authorised audio sessions."
            }
            actionLabel={canManage ? (prisons.length === 0 && isGlobalAdmin ? "Register Prison" : "Register Prisoner") : undefined}
            onAction={
              canManage
                ? () => (prisons.length === 0 && isGlobalAdmin ? setShowPrisonModal(true) : setShowRegisterModal(true))
                : undefined
            }
          />
        ) : (
          <table className="w-full text-left text-[13px]">
            <thead className="bg-canvas text-[11px] uppercase tracking-wider text-ink-secondary border-b border-canvas-border">
              <tr>
                <th className="px-5 py-3 font-medium">Prisoner ID</th>
                <th className="px-4 py-3 font-medium">Full Name</th>
                <th className="px-4 py-3 font-medium">Official Ref</th>
                <th className="px-4 py-3 font-medium">Prison / Block</th>
                <th className="px-4 py-3 font-medium">Contacts</th>
                <th className="px-4 py-3 font-medium">Calling</th>
                <th className="px-5 py-3 font-medium text-right">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-canvas-border">
              {prisoners.map((p) => (
                <tr key={p.id} className="hover:bg-canvas/50 transition-colors">
                  <td className="px-5 py-3 font-mono text-[12px] text-ink-secondary whitespace-nowrap">
                    <Link href={`/prisoners/${p.id}`} className="hover:text-amberx-dark underline-offset-2 hover:underline">
                      {p.prisoner_code}
                    </Link>
                  </td>
                  <td className="px-4 py-3 font-medium text-ink">
                    <Link href={`/prisoners/${p.id}`} className="hover:underline">
                      {p.full_name}
                    </Link>
                  </td>
                  <td className="px-4 py-3 font-mono text-[12px] text-ink-secondary">{p.official_ref}</td>
                  <td className="px-4 py-3 text-ink-secondary">
                    {p.prison_code}{p.block_ward ? ` · ${p.block_ward}` : ""}
                  </td>
                  <td className="px-4 py-3 tabular-nums text-ink-secondary">
                    {p.approved_contact_count} / {p.contact_count} approved
                  </td>
                  <td className="px-4 py-3">
                    <span className={`text-[11px] font-medium px-2 py-0.5 rounded-sm border ${
                      p.calling_allowed
                        ? "bg-success-soft text-success-dark border-success/30"
                        : "bg-critical-soft text-critical-dark border-critical/30"
                    }`}>
                      {p.calling_allowed ? "ALLOWED" : "RESTRICTED"}
                    </span>
                  </td>
                  <td className="px-5 py-3 text-right whitespace-nowrap space-x-2">
                    <Link
                      href={`/prisoners/${p.id}/360`}
                      className="text-[11.5px] font-semibold text-[#153523] hover:underline"
                    >
                      360°
                    </Link>
                    <StatusBadge status={p.record_status} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Register Prisoner Modal */}
      {showRegisterModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form onSubmit={handleRegisterPrisoner} className="w-full max-w-lg bg-white border border-canvas-border rounded-sm shadow-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-ink">Register Prisoner</h2>
              <button type="button" onClick={() => setShowRegisterModal(false)} className="text-ink-secondary hover:text-ink"><X className="w-4 h-4" /></button>
            </div>
            <div className="grid sm:grid-cols-2 gap-3">
              <input required value={rName} onChange={(e) => setRName(e.target.value)} placeholder="Full name" className="px-3 py-2 bg-canvas border border-canvas-border rounded-sm text-[13px]" />
              <input required value={rRef} onChange={(e) => setRRef(e.target.value)} placeholder="Official reference number" className="px-3 py-2 bg-canvas border border-canvas-border rounded-sm text-[13px] font-mono" />
              <select required value={rPrisonId} onChange={(e) => setRPrisonId(e.target.value)} className="px-3 py-2 bg-canvas border border-canvas-border rounded-sm text-[13px]">
                {prisons.map((p) => (
                  <option key={p.id} value={p.id}>{p.name} ({p.code})</option>
                ))}
              </select>
              <input value={rBlock} onChange={(e) => setRBlock(e.target.value)} placeholder="Block / Ward" className="px-3 py-2 bg-canvas border border-canvas-border rounded-sm text-[13px]" />
              <div className="sm:col-span-2">
                <label className="block text-[11.5px] text-ink-secondary mb-1">Admission Date (optional)</label>
                <input type="date" value={rAdmission} onChange={(e) => setRAdmission(e.target.value)} className="w-full px-3 py-2 bg-canvas border border-canvas-border rounded-sm text-[13px]" />
              </div>
              <textarea value={rNotes} onChange={(e) => setRNotes(e.target.value)} rows={2} placeholder="Administrative notes (avoid unnecessary personal data)" className="sm:col-span-2 px-3 py-2 bg-canvas border border-canvas-border rounded-sm text-[13px]" />
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button type="button" onClick={() => setShowRegisterModal(false)} className="px-3.5 py-2 text-[13px] border border-canvas-border rounded-sm">Cancel</button>
              <button type="submit" className="px-4 py-2 bg-obsidian text-white text-[13px] font-medium rounded-sm">Save Record</button>
            </div>
          </form>
        </div>
      )}

      {/* Manage Prisons Modal */}
      {showPrisonModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-lg bg-white border border-canvas-border rounded-sm shadow-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-ink">Prisons</h2>
              <button type="button" onClick={() => setShowPrisonModal(false)} className="text-ink-secondary hover:text-ink"><X className="w-4 h-4" /></button>
            </div>

            {prisons.length > 0 && (
              <div className="divide-y divide-canvas-border border border-canvas-border rounded-sm max-h-48 overflow-y-auto">
                {prisons.map((p) => (
                  <div key={p.id} className="px-3.5 py-2.5 flex items-center justify-between text-[13px]">
                    <div>
                      <div className="font-medium text-ink">{p.name}</div>
                      <div className="text-[11.5px] text-ink-secondary font-mono">{p.code}{p.location ? ` · ${p.location}` : ""}</div>
                    </div>
                    <span className="text-[11.5px] text-ink-tertiary tabular-nums">{p.prisoner_count} prisoners</span>
                  </div>
                ))}
              </div>
            )}

            <form onSubmit={handleCreatePrison} className="space-y-3 pt-2 border-t border-canvas-border">
              <div className="text-[12px] font-semibold uppercase tracking-wider text-ink-secondary">Register New Prison</div>
              <div className="grid sm:grid-cols-2 gap-3">
                <input required value={pCode} onChange={(e) => setPCode(e.target.value)} placeholder="Code (e.g. KP-BLR)" className="px-3 py-2 bg-canvas border border-canvas-border rounded-sm text-[13px] font-mono" />
                <input required value={pName} onChange={(e) => setPName(e.target.value)} placeholder="Official prison name" className="px-3 py-2 bg-canvas border border-canvas-border rounded-sm text-[13px]" />
              </div>
              <input value={pLocation} onChange={(e) => setPLocation(e.target.value)} placeholder="City / District location" className="w-full px-3 py-2 bg-canvas border border-canvas-border rounded-sm text-[13px]" />
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setShowPrisonModal(false)} className="px-3.5 py-2 text-[13px] border border-canvas-border rounded-sm">Close</button>
                <button type="submit" className="px-4 py-2 bg-obsidian text-white text-[13px] font-medium rounded-sm">Add Prison</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

