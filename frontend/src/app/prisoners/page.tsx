"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  AlertCircle,
  ArrowRightLeft,
  Building2,
  CheckCircle2,
  DoorClosed,
  Plus,
  Search,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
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

interface CellItem {
  id: string;
  cell_code: string;
  prison_id: string;
  prison_code: string;
  block_ward: string;
  cell_number: string;
  capacity: number;
  current_occupancy: number;
  available_beds: number;
  is_full: boolean;
  is_active: boolean;
}

interface PrisonerItem {
  id: string;
  prisoner_code: string;
  official_ref: string;
  full_name: string;
  prison_id: string;
  prison_name: string;
  prison_code: string;
  cell_id?: string | null;
  block_ward: string;
  cell_number?: string;
  cell_capacity?: number | null;
  cell_occupancy?: number;
  admission_date?: string | null;
  record_status: string;
  calling_allowed: boolean;
  contact_count: number;
  approved_contact_count: number;
}

interface StaffUser {
  id: string;
  full_name: string;
  role?: { code: string; name: string };
}

function todayIso(): string {
  const now = new Date();
  const ist = new Date(now.getTime() + 5.5 * 60 * 60 * 1000);
  return ist.toISOString().slice(0, 10);
}

function nowLocalInput(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function PrisonersPage() {
  const router = useRouter();
  const { user, hasPermission } = useAuth();
  const canManage = hasPermission("prisoners:manage");
  const isGlobalAdmin = hasPermission("*");

  const [prisons, setPrisons] = useState<PrisonItem[]>([]);
  const [cells, setCells] = useState<CellItem[]>([]);
  const [prisoners, setPrisoners] = useState<PrisonerItem[]>([]);
  const [officers, setOfficers] = useState<StaffUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; msg: string } | null>(null);

  // Filters
  const [search, setSearch] = useState("");
  const [prisonFilter, setPrisonFilter] = useState("");
  const [cellFilter, setCellFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");

  // New Admission modal
  const [showAdmissionModal, setShowAdmissionModal] = useState(false);
  const [admCode, setAdmCode] = useState("");
  const [admName, setAdmName] = useState("");
  const [admRef, setAdmRef] = useState("");
  const [admDate, setAdmDate] = useState(todayIso);
  const [admPrisonId, setAdmPrisonId] = useState("");
  const [admCellId, setAdmCellId] = useState("");
  const [admCrime, setAdmCrime] = useState("");
  const [admIpc, setAdmIpc] = useState("");
  const [admCustody, setAdmCustody] = useState("Under-trial");
  const [admNotes, setAdmNotes] = useState("");
  const [admError, setAdmError] = useState("");
  const [admBusy, setAdmBusy] = useState(false);

  // Cell management modal
  const [showCellModal, setShowCellModal] = useState(false);
  const [cBlock, setCBlock] = useState("");
  const [cNumber, setCNumber] = useState("");
  const [cCapacity, setCCapacity] = useState("2");
  const [cPrisonId, setCPrisonId] = useState("");
  const [cError, setCError] = useState("");

  // Prison modal
  const [showPrisonModal, setShowPrisonModal] = useState(false);
  const [pCode, setPCode] = useState("");
  const [pName, setPName] = useState("");
  const [pLocation, setPLocation] = useState("");

  // Transfer Cell modal
  const [transferTarget, setTransferTarget] = useState<PrisonerItem | null>(null);
  const [tCellId, setTCellId] = useState("");
  const [tMovedAt, setTMovedAt] = useState(nowLocalInput);
  const [tReason, setTReason] = useState("");
  const [tApproverId, setTApproverId] = useState("");
  const [tError, setTError] = useState("");
  const [tBusy, setTBusy] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [prList, cellList] = await Promise.all([
        apiFetch<PrisonItem[]>("/prisons"),
        apiFetch<CellItem[]>("/cells"),
      ]);
      setPrisons(prList);
      setCells(cellList);
      if (prList.length > 0 && !admPrisonId) {
        setAdmPrisonId(prList[0].id);
        setCPrisonId(prList[0].id);
      }

      const params = new URLSearchParams();
      if (search.trim()) params.set("search", search.trim());
      if (prisonFilter) params.set("prison_id", prisonFilter);
      if (cellFilter) params.set("cell_id", cellFilter);
      if (statusFilter) params.set("status", statusFilter);
      const list = await apiFetch<PrisonerItem[]>(`/prisoners?${params.toString()}`);
      setPrisoners(list);
    } catch (err) {
      setFeedback({ type: "err", msg: err instanceof Error ? err.message : "Failed to load prison records." });
    } finally {
      setLoading(false);
    }
  }, [search, prisonFilter, cellFilter, statusFilter, admPrisonId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (!canManage) return;
    apiFetch<StaffUser[]>("/admin/users")
      .then((list) => {
        setOfficers(Array.isArray(list) ? list : []);
        if (!tApproverId && user?.id) setTApproverId(user.id);
      })
      .catch(() => setOfficers([]));
  }, [canManage, user?.id, tApproverId]);

  async function handleCreatePrison(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    try {
      const created = await apiFetch<PrisonItem>("/prisons", {
        method: "POST",
        body: JSON.stringify({ code: pCode, name: pName, location: pLocation }),
      });
      setPCode("");
      setPName("");
      setPLocation("");
      setAdmPrisonId(created.id);
      setCPrisonId(created.id);
      setShowPrisonModal(false);
      setFeedback({ type: "ok", msg: `Prison ${created.code} registered.` });
      await loadData();
    } catch (err) {
      setFeedback({ type: "err", msg: err instanceof Error ? err.message : "Could not create prison." });
    }
  }

  async function handleCreateCell(e: React.FormEvent) {
    e.preventDefault();
    setCError("");
    if (!cBlock.trim() || !cNumber.trim()) {
      setCError("Enter both Block / Ward and Cell Number.");
      return;
    }
    try {
      const created = await apiFetch<CellItem>("/cells", {
        method: "POST",
        body: JSON.stringify({
          prison_id: cPrisonId || prisons[0]?.id,
          block_ward: cBlock.trim(),
          cell_number: cNumber.trim(),
          capacity: Math.max(1, Number(cCapacity) || 2),
        }),
      });
      setCBlock("");
      setCNumber("");
      setCCapacity("2");
      setFeedback({ type: "ok", msg: `Cell ${created.block_ward} · ${created.cell_number} added (capacity ${created.capacity}).` });
      await loadData();
    } catch (err) {
      setCError(err instanceof Error ? err.message : "Could not create cell.");
    }
  }

  async function handleAdjustCapacity(cell: CellItem, delta: number) {
    setCError("");
    const nextCap = cell.capacity + delta;
    if (nextCap < 1) return;
    try {
      await apiFetch(`/cells/${cell.id}`, {
        method: "PATCH",
        body: JSON.stringify({ capacity: nextCap }),
      });
      await loadData();
    } catch (err) {
      setCError(err instanceof Error ? err.message : "Could not update cell capacity.");
    }
  }

  async function handleNewAdmission(e: React.FormEvent) {
    e.preventDefault();
    setAdmError("");
    const missing: string[] = [];
    if (!admName.trim() || admName.trim().length < 2) missing.push("Full Name (min 2 chars)");
    if (!admRef.trim() || admRef.trim().length < 2) missing.push("Official Admission Reference");
    if (!admDate) missing.push("Admission Date");
    if (!(admPrisonId || prisons[0]?.id)) missing.push("Prison Facility");
    if (!admCellId) missing.push("Initial Cell Assignment");
    if (missing.length > 0) {
      setAdmError(`Please fix required fields: ${missing.join(", ")}.`);
      return;
    }

    const pickedCell = cells.find((c) => c.id === admCellId);
    if (pickedCell && pickedCell.is_full) {
      setAdmError(
        `Cell ${pickedCell.block_ward} · ${pickedCell.cell_number} is at full capacity (${pickedCell.current_occupancy}/${pickedCell.capacity}). Choose another cell.`
      );
      return;
    }

    setAdmBusy(true);
    try {
      const created = await apiFetch<PrisonerItem>("/prisoners", {
        method: "POST",
        body: JSON.stringify({
          prisoner_code: admCode.trim() ? admCode.trim().toUpperCase() : undefined,
          official_ref: admRef.trim(),
          full_name: admName.trim(),
          prison_id: admPrisonId || prisons[0]?.id,
          cell_id: admCellId,
          admission_date: admDate,
          crime_category: admCrime.trim(),
          ipc_sections: admIpc.trim(),
          custody_type: admCustody,
          admin_notes: admNotes.trim(),
        }),
      });
      setShowAdmissionModal(false);
      router.push(`/prisoners/${created.id}/360`);
    } catch (err) {
      setAdmError(err instanceof Error ? err.message : "Could not save admission.");
    } finally {
      setAdmBusy(false);
    }
  }

  async function handleTransferSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!transferTarget) return;
    setTError("");
    if (!tCellId) {
      setTError("Select a destination cell.");
      return;
    }
    if (!tReason.trim() || tReason.trim().length < 3) {
      setTError("Enter a transfer reason (min 3 characters).");
      return;
    }
    const targetCell = cells.find((c) => c.id === tCellId);
    if (targetCell && targetCell.is_full) {
      setTError(
        `Cannot assign: ${targetCell.block_ward} · ${targetCell.cell_number} is full (${targetCell.current_occupancy}/${targetCell.capacity}).`
      );
      return;
    }

    setTBusy(true);
    try {
      await apiFetch(`/prisoners/${transferTarget.id}/transfer`, {
        method: "POST",
        body: JSON.stringify({
          to_cell_id: tCellId,
          moved_at: tMovedAt ? new Date(tMovedAt).toISOString() : undefined,
          reason: tReason.trim(),
          approving_officer_id: tApproverId || undefined,
          approving_officer_name: user?.full_name || undefined,
        }),
      });
      const movedName = transferTarget.full_name;
      setTransferTarget(null);
      setTReason("");
      setTCellId("");
      setFeedback({ type: "ok", msg: `Cell transfer recorded for ${movedName}. Previous cell preserved in movement history.` });
      await loadData();
    } catch (err) {
      setTError(err instanceof Error ? err.message : "Transfer failed.");
    } finally {
      setTBusy(false);
    }
  }

  async function handleDeletePrisoner(p: PrisonerItem) {
    if (!window.confirm(`Remove prisoner record ${p.prisoner_code} (${p.full_name}) from database?`)) return;
    setFeedback(null);
    try {
      await apiFetch(`/prisoners/${p.id}`, { method: "DELETE" });
      setFeedback({ type: "ok", msg: `Removed prisoner record ${p.prisoner_code}.` });
      await loadData();
    } catch (err) {
      setFeedback({ type: "err", msg: err instanceof Error ? err.message : "Could not delete prisoner." });
    }
  }

  const totalCapacity = cells.reduce((sum, c) => sum + c.capacity, 0);
  const totalOccupancy = cells.reduce((sum, c) => sum + c.current_occupancy, 0);
  const admissionCells = cells.filter((c) => c.prison_id === (admPrisonId || prisons[0]?.id));
  const transferCells = transferTarget ? cells.filter((c) => c.prison_id === transferTarget.prison_id) : [];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-[26px] font-bold tracking-[-0.03em] text-[#0F172A]">
            Prison Records
          </h1>
          <p className="text-[13px] text-[#64748B] mt-0.5">
            Admissions, cell occupancy, transfers, and Prisoner 360° case links backed by PostgreSQL.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {isGlobalAdmin && (
            <button
              type="button"
              onClick={() => setShowPrisonModal(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-[12.5px] font-medium bg-white border border-[#E2E8F0] hover:border-[#0F172A] text-[#0F172A] rounded-lg cursor-pointer"
            >
              <Building2 className="w-4 h-4" /> Prisons ({prisons.length})
            </button>
          )}
          {canManage && (
            <button
              type="button"
              onClick={() => {
                setCError("");
                setShowCellModal(true);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-[12.5px] font-medium bg-white border border-[#E2E8F0] hover:border-[#0F172A] text-[#0F172A] rounded-lg cursor-pointer"
            >
              <DoorClosed className="w-4 h-4 text-[#1D4ED8]" /> Cells ({totalOccupancy}/{totalCapacity})
            </button>
          )}
          {canManage && (
            <button
              type="button"
              onClick={() => {
                setAdmError("");
                setAdmDate(todayIso());
                if (prisons.length === 0 && isGlobalAdmin) {
                  setShowPrisonModal(true);
                  setFeedback({ type: "err", msg: "Register a prison facility first before recording a new admission." });
                } else {
                  setShowAdmissionModal(true);
                }
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#0F172A] hover:bg-[#1E293B] text-white text-[13px] font-semibold rounded-lg shadow-sm cursor-pointer"
            >
              <UserPlus className="w-4 h-4 text-[#93C5FD]" /> New Admission
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div
          className={`px-4 py-2.5 rounded-lg border text-[13px] flex items-center gap-2 ${
            feedback.type === "ok"
              ? "bg-success-soft border-success/30 text-success-dark"
              : "bg-critical-soft border-critical/30 text-critical-dark"
          }`}
        >
          {feedback.type === "ok" ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
          <span>{feedback.msg}</span>
        </div>
      )}

      {/* Search & Filters */}
      <div className="p360-card p-3 flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-3.5 h-3.5 absolute left-3 top-2.5 text-[#94A3B8]" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search Prison ID, Name, Official Ref, or Cell…"
            className="w-full h-9 pl-8 pr-3 bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg text-[13px] focus:bg-white focus:outline-none focus:border-[#1D4ED8]"
          />
        </div>
        {prisons.length > 1 && (
          <select
            value={prisonFilter}
            onChange={(e) => setPrisonFilter(e.target.value)}
            className="h-9 px-3 bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg text-[12.5px]"
          >
            <option value="">All Prisons</option>
            {prisons.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        )}
        <select
          value={cellFilter}
          onChange={(e) => setCellFilter(e.target.value)}
          aria-label="Filter by cell"
          className="h-9 px-3 bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg text-[12.5px]"
        >
          <option value="">All Cells ({cells.length})</option>
          {cells.map((c) => (
            <option key={c.id} value={c.id}>
              {c.block_ward} · {c.cell_number} ({c.current_occupancy}/{c.capacity})
            </option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          aria-label="Filter by admission status"
          className="h-9 px-3 bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg text-[12.5px]"
        >
          <option value="">All Admission Statuses</option>
          <option value="ACTIVE">Active</option>
          <option value="TRANSFERRED">Transferred</option>
          <option value="RELEASED">Released</option>
          <option value="ARCHIVED">Archived</option>
        </select>
      </div>

      {/* Live Cell Occupancy Overview Strip */}
      {cells.length > 0 && (
        <section className="p360-card p-3.5 space-y-2">
          <div className="flex items-center justify-between gap-2 text-[11.5px] font-semibold uppercase tracking-wider text-[#64748B]">
            <span>Cell Capacity &amp; Current Occupancy ({totalOccupancy} / {totalCapacity} beds occupied)</span>
            <button
              type="button"
              onClick={() => setCellFilter("")}
              className="text-[#1D4ED8] hover:underline font-medium normal-case cursor-pointer"
            >
              {cellFilter ? "Clear cell filter" : "Click a cell to filter"}
            </button>
          </div>
          <div className="flex gap-2 overflow-x-auto pb-1">
            {cells.map((c) => {
              const selected = cellFilter === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setCellFilter(selected ? "" : c.id)}
                  className={`shrink-0 px-3 py-1.5 rounded-lg border text-left transition cursor-pointer ${
                    selected
                      ? "bg-[#EFF6FF] border-[#1D4ED8] text-[#0F172A]"
                      : c.is_full
                      ? "bg-[#FEF2F2]/60 border-[#FECACA] hover:border-[#DC2626]"
                      : "bg-[#F8FAFC] border-[#E2E8F0] hover:border-[#94A3B8]"
                  }`}
                >
                  <div className="text-[11.5px] font-semibold text-[#0F172A]">
                    {c.block_ward} · {c.cell_number}
                  </div>
                  <div className="flex items-center gap-1.5 text-[11px] font-mono mt-0.5">
                    <span className={c.is_full ? "text-[#DC2626] font-bold" : "text-[#059669] font-semibold"}>
                      {c.current_occupancy}/{c.capacity}
                    </span>
                    <span className="text-[#64748B]">{c.is_full ? "FULL" : `${c.available_beds} free`}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {/* Prisoner Records Table */}
      <div className="p360-card overflow-x-auto">
        {loading ? (
          <div className="p-10 text-center text-sm text-[#64748B]">Loading prison records…</div>
        ) : prisoners.length === 0 ? (
          <EmptyState
            icon={Users}
            title="No prisoner records found"
            description="Adjust your filters or record a new admission to create a prisoner profile."
            actionLabel={canManage ? "New Admission" : undefined}
            onAction={canManage ? () => setShowAdmissionModal(true) : undefined}
          />
        ) : (
          <table className="w-full text-left text-[13px]">
            <thead className="bg-[#F8FAFC] text-[11px] uppercase tracking-wider text-[#64748B] border-b border-[#E2E8F0]">
              <tr>
                <th className="px-5 py-3 font-semibold">Prison ID</th>
                <th className="px-4 py-3 font-semibold">Name &amp; Ref</th>
                <th className="px-4 py-3 font-semibold">Current Cell</th>
                <th className="px-4 py-3 font-semibold">Admission Status</th>
                <th className="px-4 py-3 font-semibold">Contacts</th>
                <th className="px-5 py-3 font-semibold text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {prisoners.map((p) => (
                <tr
                  key={p.id}
                  onClick={() => router.push(`/prisoners/${p.id}/360`)}
                  className="hover:bg-[#F8FAFC] transition-colors cursor-pointer"
                >
                  <td className="px-5 py-3 font-mono text-[12px] font-semibold text-[#1D4ED8] whitespace-nowrap">
                    <Link href={`/prisoners/${p.id}/360`} onClick={(e) => e.stopPropagation()} className="hover:underline">
                      {p.prisoner_code}
                    </Link>
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-semibold text-[#0F172A]">{p.full_name}</div>
                    <div className="text-[11px] font-mono text-[#64748B]">Ref: {p.official_ref}</div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-medium text-[#0F172A]">
                      {p.block_ward || "Unassigned"}{p.cell_number ? ` · ${p.cell_number}` : ""}
                    </div>
                    {p.cell_capacity != null && (
                      <div className="text-[11px] font-mono text-[#64748B]">
                        Occupancy: {p.cell_occupancy ?? 0}/{p.cell_capacity}
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2">
                      <StatusBadge status={p.record_status} />
                      {p.admission_date && (
                        <span className="text-[11px] font-mono text-[#64748B]">{p.admission_date}</span>
                      )}
                    </div>
                  </td>
                  <td className="px-4 py-3 tabular-nums text-[#64748B]">
                    {p.approved_contact_count} / {p.contact_count}
                  </td>
                  <td className="px-5 py-3 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                    <div className="inline-flex items-center gap-2">
                      {canManage && (
                        <button
                          type="button"
                          onClick={() => {
                            setTransferTarget(p);
                            setTCellId("");
                            setTReason("");
                            setTError("");
                            setTMovedAt(nowLocalInput());
                          }}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-[11.5px] font-semibold text-[#0F172A] cursor-pointer"
                        >
                          <ArrowRightLeft className="w-3 h-3 text-[#1D4ED8]" /> Transfer
                        </button>
                      )}
                      <Link
                        href={`/prisoners/${p.id}/360`}
                        className="px-2.5 py-1 rounded-md bg-[#EFF6FF] border border-[#BFDBFE] text-[11.5px] font-semibold text-[#1D4ED8] hover:bg-[#DBEAFE]"
                      >
                        360°
                      </Link>
                      {canManage && (
                        <button
                          type="button"
                          onClick={() => handleDeletePrisoner(p)}
                          title="Delete record (only if unlinked)"
                          className="p-1.5 rounded-md text-[#64748B] hover:text-[#DC2626] hover:bg-[#FEF2F2] cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* NEW ADMISSION MODAL */}
      {showAdmissionModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
          <form onSubmit={handleNewAdmission} className="w-full max-w-xl bg-white border border-[#E2E8F0] rounded-xl shadow-xl p-6 space-y-4 max-h-[92vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
              <div>
                <h2 className="text-[16px] font-bold text-[#0F172A]">New Admission</h2>
                <p className="text-[12px] text-[#64748B]">Checks duplicates and cell capacity before saving to PostgreSQL.</p>
              </div>
              <button type="button" onClick={() => setShowAdmissionModal(false)} className="text-[#64748B] hover:text-[#0F172A]">
                <X className="w-4 h-4" />
              </button>
            </div>

            {admError && (
              <div className="p-3 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-[12.5px] text-[#DC2626] flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{admError}</span>
              </div>
            )}

            <div className="grid sm:grid-cols-2 gap-3 text-[13px]">
              <div>
                <label className="block text-[11.5px] font-semibold text-[#475569] mb-1">Prison ID (optional, auto if blank)</label>
                <input
                  value={admCode}
                  onChange={(e) => setAdmCode(e.target.value)}
                  placeholder="e.g. KPR-220"
                  className="w-full h-9 px-3 bg-[#F8FAFC] border border-[#CBD5E1] rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block text-[11.5px] font-semibold text-[#475569] mb-1">Full Name *</label>
                <input
                  value={admName}
                  onChange={(e) => setAdmName(e.target.value)}
                  placeholder="Full legal name"
                  className="w-full h-9 px-3 bg-[#F8FAFC] border border-[#CBD5E1] rounded-lg"
                />
              </div>
              <div>
                <label className="block text-[11.5px] font-semibold text-[#475569] mb-1">Official Admission Reference *</label>
                <input
                  value={admRef}
                  onChange={(e) => setAdmRef(e.target.value)}
                  placeholder="e.g. ADM-2026-0412"
                  className="w-full h-9 px-3 bg-[#F8FAFC] border border-[#CBD5E1] rounded-lg font-mono"
                />
              </div>
              <div>
                <label className="block text-[11.5px] font-semibold text-[#475569] mb-1">Admission Date *</label>
                <input
                  type="date"
                  value={admDate}
                  onChange={(e) => setAdmDate(e.target.value)}
                  className="w-full h-9 px-3 bg-[#F8FAFC] border border-[#CBD5E1] rounded-lg"
                />
              </div>

              {prisons.length > 1 && (
                <div className="sm:col-span-2">
                  <label className="block text-[11.5px] font-semibold text-[#475569] mb-1">Prison Facility *</label>
                  <select
                    value={admPrisonId}
                    onChange={(e) => {
                      setAdmPrisonId(e.target.value);
                      setAdmCellId("");
                    }}
                    className="w-full h-9 px-3 bg-[#F8FAFC] border border-[#CBD5E1] rounded-lg"
                  >
                    {prisons.map((p) => (
                      <option key={p.id} value={p.id}>{p.name} ({p.code})</option>
                    ))}
                  </select>
                </div>
              )}

              <div className="sm:col-span-2">
                <label className="block text-[11.5px] font-semibold text-[#475569] mb-1">Initial Cell Assignment *</label>
                <select
                  value={admCellId}
                  onChange={(e) => setAdmCellId(e.target.value)}
                  className="w-full h-9 px-3 bg-[#F8FAFC] border border-[#CBD5E1] rounded-lg"
                >
                  <option value="">-- Select Cell (shows current occupancy / capacity) --</option>
                  {admissionCells.map((c) => (
                    <option key={c.id} value={c.id} disabled={c.is_full}>
                      {c.block_ward} · {c.cell_number} — {c.current_occupancy}/{c.capacity} occupied {c.is_full ? "(FULL)" : `(${c.available_beds} free)`}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11.5px] font-semibold text-[#475569] mb-1">Custody Type</label>
                <select
                  value={admCustody}
                  onChange={(e) => setAdmCustody(e.target.value)}
                  className="w-full h-9 px-3 bg-[#F8FAFC] border border-[#CBD5E1] rounded-lg"
                >
                  <option value="Under-trial">Under-trial</option>
                  <option value="Remand">Remand</option>
                  <option value="Convicted">Convicted</option>
                </select>
              </div>
              <div>
                <label className="block text-[11.5px] font-semibold text-[#475569] mb-1">IPC Sections / Case Category</label>
                <input
                  value={admIpc}
                  onChange={(e) => setAdmIpc(e.target.value)}
                  placeholder="e.g. IPC 420"
                  className="w-full h-9 px-3 bg-[#F8FAFC] border border-[#CBD5E1] rounded-lg"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-[11.5px] font-semibold text-[#475569] mb-1">Crime / Administrative Notes</label>
                <input
                  value={admCrime}
                  onChange={(e) => {
                    setAdmCrime(e.target.value);
                    setAdmNotes(e.target.value);
                  }}
                  placeholder="Optional case summary or custody notes"
                  className="w-full h-9 px-3 bg-[#F8FAFC] border border-[#CBD5E1] rounded-lg"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
              <button
                type="button"
                onClick={() => setShowAdmissionModal(false)}
                className="px-4 py-2 text-[13px] border border-[#CBD5E1] rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={admBusy}
                className="px-4 py-2 bg-[#0F172A] hover:bg-[#1E293B] disabled:opacity-50 text-white text-[13px] font-semibold rounded-lg cursor-pointer"
              >
                {admBusy ? "Saving Admission…" : "Save & Open Profile"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* TRANSFER CELL MODAL */}
      {transferTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
          <form onSubmit={handleTransferSubmit} className="w-full max-w-lg bg-white border border-[#E2E8F0] rounded-xl shadow-xl p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
              <div>
                <h2 className="text-[16px] font-bold text-[#0F172A]">Transfer Cell — {transferTarget.full_name}</h2>
                <p className="text-[12px] text-[#64748B]">
                  Current: {transferTarget.block_ward || "Unassigned"} · {transferTarget.cell_number || "—"} (previous assignment is preserved in history)
                </p>
              </div>
              <button type="button" onClick={() => setTransferTarget(null)} className="text-[#64748B] hover:text-[#0F172A]">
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
                  <option value="">-- Choose Destination Cell --</option>
                  {transferCells.map((c) => {
                    const isSame = c.id === transferTarget.cell_id;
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
                    {officers.length === 0 ? (
                      <option value={user?.id || ""}>{user?.full_name || "Current Officer"}</option>
                    ) : (
                      officers.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.full_name}{u.role ? ` (${u.role.code})` : ""}
                        </option>
                      ))
                    )}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-[11.5px] font-semibold text-[#475569] mb-1">Reason for Transfer *</label>
                <textarea
                  rows={2}
                  value={tReason}
                  onChange={(e) => setTReason(e.target.value)}
                  placeholder="e.g. Block segregation review, medical observation, security wing move"
                  className="w-full px-3 py-2 bg-[#F8FAFC] border border-[#CBD5E1] rounded-lg"
                />
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
              <button type="button" onClick={() => setTransferTarget(null)} className="px-4 py-2 text-[13px] border border-[#CBD5E1] rounded-lg cursor-pointer">
                Cancel
              </button>
              <button type="submit" disabled={tBusy} className="px-4 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 text-white text-[13px] font-semibold rounded-lg cursor-pointer">
                {tBusy ? "Recording…" : "Confirm Cell Transfer"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* CELL CAPACITY MANAGEMENT MODAL */}
      {showCellModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4">
          <div className="w-full max-w-2xl bg-white border border-[#E2E8F0] rounded-xl shadow-xl p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
              <h2 className="text-[16px] font-bold text-[#0F172A]">Cell Capacity &amp; Occupancy</h2>
              <button type="button" onClick={() => setShowCellModal(false)} className="text-[#64748B] hover:text-[#0F172A]">
                <X className="w-4 h-4" />
              </button>
            </div>

            {cError && (
              <div className="p-3 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-[12.5px] text-[#DC2626]">
                {cError}
              </div>
            )}

            <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-lg max-h-64 overflow-y-auto text-[13px]">
              {cells.map((c) => (
                <div key={c.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                  <div>
                    <div className="font-semibold text-[#0F172A]">{c.block_ward} · {c.cell_number}</div>
                    <div className="text-[11px] font-mono text-[#64748B]">
                      {c.cell_code} · Occupied {c.current_occupancy}/{c.capacity}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handleAdjustCapacity(c, -1)}
                      className="px-2 py-0.5 rounded border border-[#CBD5E1] text-[12px] font-bold cursor-pointer"
                    >
                      −
                    </button>
                    <span className="font-mono text-[12px] px-1.5">{c.capacity}</span>
                    <button
                      type="button"
                      onClick={() => handleAdjustCapacity(c, 1)}
                      className="px-2 py-0.5 rounded border border-[#CBD5E1] text-[12px] font-bold cursor-pointer"
                    >
                      +
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <form onSubmit={handleCreateCell} className="space-y-3 pt-2 border-t border-[#E2E8F0]">
              <div className="text-[12px] font-semibold uppercase tracking-wider text-[#64748B]">Add New Cell</div>
              <div className="grid sm:grid-cols-3 gap-2.5 text-[13px]">
                <input
                  value={cBlock}
                  onChange={(e) => setCBlock(e.target.value)}
                  placeholder="Block / Ward (e.g. Block E)"
                  className="h-9 px-3 bg-[#F8FAFC] border border-[#CBD5E1] rounded-lg"
                />
                <input
                  value={cNumber}
                  onChange={(e) => setCNumber(e.target.value)}
                  placeholder="Cell No. (e.g. Cell 02)"
                  className="h-9 px-3 bg-[#F8FAFC] border border-[#CBD5E1] rounded-lg"
                />
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={cCapacity}
                  onChange={(e) => setCCapacity(e.target.value)}
                  placeholder="Capacity"
                  className="h-9 px-3 bg-[#F8FAFC] border border-[#CBD5E1] rounded-lg"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setShowCellModal(false)} className="px-3.5 py-2 text-[13px] border border-[#CBD5E1] rounded-lg">
                  Close
                </button>
                <button type="submit" className="px-4 py-2 bg-[#0F172A] text-white text-[13px] font-semibold rounded-lg cursor-pointer">
                  Add Cell
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MANAGE PRISONS MODAL */}
      {showPrisonModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-lg bg-white border border-canvas-border rounded-lg shadow-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-ink">Prisons</h2>
              <button type="button" onClick={() => setShowPrisonModal(false)} className="text-ink-secondary hover:text-ink"><X className="w-4 h-4" /></button>
            </div>

            {prisons.length > 0 && (
              <div className="divide-y divide-canvas-border border border-canvas-border rounded-lg max-h-48 overflow-y-auto">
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
                <input required value={pCode} onChange={(e) => setPCode(e.target.value)} placeholder="Code (e.g. KP-BLR)" className="px-3 py-2 bg-canvas border border-canvas-border rounded-lg text-[13px] font-mono" />
                <input required value={pName} onChange={(e) => setPName(e.target.value)} placeholder="Official prison name" className="px-3 py-2 bg-canvas border border-canvas-border rounded-lg text-[13px]" />
              </div>
              <input value={pLocation} onChange={(e) => setPLocation(e.target.value)} placeholder="City / District location" className="w-full px-3 py-2 bg-canvas border border-canvas-border rounded-lg text-[13px]" />
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setShowPrisonModal(false)} className="px-3.5 py-2 text-[13px] border border-canvas-border rounded-lg">Close</button>
                <button type="submit" className="px-4 py-2 bg-obsidian text-white text-[13px] font-medium rounded-lg">Add Prison</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
