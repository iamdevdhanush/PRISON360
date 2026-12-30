"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Building2,
  Clock,
  Edit3,
  Plus,
  Search,
  ShieldCheck,
  UserCheck,
  Users,
  X,
} from "lucide-react";
import { apiFetch } from "@/lib/api";

type TabKey = "prisoners" | "visitors" | "constables" | "shifts" | "rooms";

interface PrisonerRec {
  id: string;
  prisoner_code: string;
  full_name: string;
  photo_url?: string | null;
  age?: number | null;
  gender?: string | null;
  block_ward: string;
  cell_number: string;
  crime_category?: string;
  ipc_sections?: string;
  case_number?: string;
  custody_type?: string;
  risk_level?: string;
  admin_notes: string;
  is_active: boolean;
}

interface VisitorRec {
  id: string;
  visitor_code: string;
  full_name: string;
  phone: string;
  relationship_type: string;
  id_proof_type: string;
  id_proof_number: string;
  is_active: boolean;
}

interface ConstableRec {
  id: string;
  constable_code: string;
  email: string;
  full_name: string;
  badge_number: string;
  phone: string;
  is_active: boolean;
}

interface ShiftRec {
  id: string;
  constable_id: string;
  constable_name: string;
  constable_code: string;
  start_time: string;
  end_time: string;
  is_active: boolean;
}

interface RoomRec {
  id: string;
  room_number: string;
  location: string;
  is_active: boolean;
}

function toIstInput(iso: string): string {
  const d = new Date(iso);
  const istMs = d.getTime() + 5.5 * 60 * 60 * 1000;
  return new Date(istMs).toISOString().slice(0, 16);
}

function formatIst(iso: string): string {
  return new Date(iso).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function istInputToIso(localVal: string): string {
  return new Date(`${localVal}:00+05:30`).toISOString();
}

export default function VisitRecordsPage() {
  const [tab, setTab] = useState<TabKey>("prisoners");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  const [prisoners, setPrisoners] = useState<PrisonerRec[]>([]);
  const [visitors, setVisitors] = useState<VisitorRec[]>([]);
  const [constables, setConstables] = useState<ConstableRec[]>([]);
  const [shifts, setShifts] = useState<ShiftRec[]>([]);
  const [rooms, setRooms] = useState<RoomRec[]>([]);

  const [modalOpen, setModalOpen] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [form, setForm] = useState<Record<string, string>>({});

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const q = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : "";
      const [p, v, c, s, r] = await Promise.all([
        apiFetch<PrisonerRec[]>(`/visit-prisoners${q}`),
        apiFetch<VisitorRec[]>(`/visitors${q}`),
        apiFetch<ConstableRec[]>(`/constables${q}`),
        apiFetch<ShiftRec[]>(`/duty-shifts`),
        apiFetch<RoomRec[]>(`/rooms${q}`),
      ]);
      setPrisoners(p);
      setVisitors(v);
      setConstables(c);
      setShifts(s);
      setRooms(r);
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to load records." });
    } finally {
      setLoading(false);
    }
  }, [search]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  function openAdd() {
    setEditId(null);
    setForm(
      tab === "shifts" && constables.length > 0
        ? { constable_id: constables[0].id }
        : {}
    );
    setModalOpen(true);
  }

  function openEdit(item: Record<string, unknown>) {
    setEditId(String(item.id));
    const next: Record<string, string> = {};
    Object.entries(item).forEach(([k, v]) => {
      if (v === null || v === undefined) next[k] = "";
      else if ((k === "start_time" || k === "end_time") && typeof v === "string") next[k] = toIstInput(v);
      else next[k] = String(v);
    });
    setForm(next);
    setModalOpen(true);
  }

  async function toggleActive(endpoint: string, id: string, current: boolean) {
    setMsg(null);
    try {
      await apiFetch(`${endpoint}/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ is_active: !current }),
      });
      setMsg({ type: "ok", text: current ? "Record deactivated." : "Record reactivated." });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Update failed." });
    }
  }

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setMsg(null);
    try {
      if (tab === "prisoners") {
        const body: Record<string, unknown> = {
          full_name: form.full_name,
          photo_url: form.photo_url || null,
          age: form.age ? Number(form.age) : null,
          gender: form.gender || null,
          block_ward: form.block_ward || "",
          cell_number: form.cell_number || "",
          crime_category: form.crime_category || "",
          ipc_sections: form.ipc_sections || "",
          case_number: form.case_number || "",
          custody_type: form.custody_type || "Under-trial",
          risk_level: form.risk_level || "STANDARD",
          admin_notes: form.admin_notes || "",
        };
        if (editId) {
          await apiFetch(`/visit-prisoners/${editId}`, { method: "PATCH", body: JSON.stringify(body) });
        } else {
          await apiFetch(`/visit-prisoners`, {
            method: "POST",
            body: JSON.stringify({ ...body, prisoner_code: form.prisoner_code }),
          });
        }
      } else if (tab === "visitors") {
        const body = {
          full_name: form.full_name,
          phone: form.phone,
          relationship_type: form.relationship_type,
          id_proof_type: form.id_proof_type,
          id_proof_number: form.id_proof_number,
        };
        if (editId) {
          await apiFetch(`/visitors/${editId}`, { method: "PATCH", body: JSON.stringify(body) });
        } else {
          await apiFetch(`/visitors`, {
            method: "POST",
            body: JSON.stringify({ ...body, visitor_code: form.visitor_code }),
          });
        }
      } else if (tab === "constables") {
        if (editId) {
          const body: Record<string, unknown> = {
            full_name: form.full_name,
            badge_number: form.badge_number,
            phone: form.phone || "",
          };
          if (form.password) body.password = form.password;
          await apiFetch(`/constables/${editId}`, { method: "PATCH", body: JSON.stringify(body) });
        } else {
          await apiFetch(`/constables`, {
            method: "POST",
            body: JSON.stringify({
              constable_code: form.constable_code,
              full_name: form.full_name,
              badge_number: form.badge_number,
              phone: form.phone || "",
              email: form.email,
              password: form.password,
            }),
          });
        }
      } else if (tab === "shifts") {
        const body = {
          constable_id: form.constable_id,
          start_time: istInputToIso(form.start_time),
          end_time: istInputToIso(form.end_time),
        };
        if (editId) {
          await apiFetch(`/duty-shifts/${editId}`, { method: "PATCH", body: JSON.stringify(body) });
        } else {
          await apiFetch(`/duty-shifts`, { method: "POST", body: JSON.stringify(body) });
        }
      } else if (tab === "rooms") {
        const body = { room_number: form.room_number, location: form.location };
        if (editId) {
          await apiFetch(`/rooms/${editId}`, { method: "PATCH", body: JSON.stringify(body) });
        } else {
          await apiFetch(`/rooms`, { method: "POST", body: JSON.stringify(body) });
        }
      }

      setModalOpen(false);
      setMsg({ type: "ok", text: editId ? "Record updated." : "Record created." });
      await loadAll();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Save failed." });
    }
  }

  const tabs: { key: TabKey; label: string; icon: React.ElementType; count: number }[] = [
    { key: "prisoners", label: "Prisoners", icon: Users, count: prisoners.length },
    { key: "visitors", label: "Visitors", icon: UserCheck, count: visitors.length },
    { key: "constables", label: "Constables", icon: ShieldCheck, count: constables.length },
    { key: "shifts", label: "Duty Shifts", icon: Clock, count: shifts.length },
    { key: "rooms", label: "Meeting Rooms", icon: Building2, count: rooms.length },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-[24px] font-bold text-[#0F172A]">Records &amp; Duty Shifts</h1>
          <p className="text-[13px] text-[#525252]">
            Manage prisoners, visitors, constable logins, duty shifts (IST), and meeting rooms. Records are deactivated, never deleted.
          </p>
        </div>
        <button
          type="button"
          onClick={openAdd}
          className="inline-flex items-center gap-2 px-4 py-2 bg-[#0F172A] hover:bg-[#1A1A1A] text-white text-[13px] font-semibold rounded shadow-sm"
        >
          <Plus className="w-4 h-4" /> Add New
        </button>
      </div>

      {msg && (
        <div
          className={`p-3 rounded border text-[13px] ${
            msg.type === "ok"
              ? "bg-[#EAF3ED] border-[#B6D6C1] text-[#254C33]"
              : "bg-[#FDF3F3] border-[#EAC6C6] text-[#8A2424]"
          }`}
        >
          {msg.text}
        </div>
      )}

      {/* Tabs + Search */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3 bg-white border border-[#E2E8F0] rounded-lg p-2.5 shadow-sm">
        <div className="flex flex-wrap gap-1.5">
          {tabs.map((t) => {
            const Icon = t.icon;
            const active = tab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => setTab(t.key)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-[12.5px] font-semibold transition-colors ${
                  active ? "bg-[#0F172A] text-white" : "text-[#4C5D52] hover:bg-[#F1F5F9]"
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
                <span className={`px-1.5 py-0.2 rounded-full text-[10.5px] ${active ? "bg-[#2C5B3F]" : "bg-[#ECE9DC]"}`}>
                  {t.count}
                </span>
              </button>
            );
          })}
        </div>

        <div className="relative w-full lg:w-72">
          <Search className="w-4 h-4 text-[#737373] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search ID, name, badge, room…"
            className="w-full pl-9 pr-3 py-1.5 bg-[#F8F8F6] border border-[#E2E8F0] rounded text-[13px] focus:outline-none focus:border-[#0F172A]"
          />
        </div>
      </div>

      {/* Table */}
      <div className="bg-white border border-[#E2E8F0] rounded-lg shadow-sm overflow-x-auto">
        {loading ? (
          <div className="p-8 text-center text-[13px] text-[#525252]">Loading records…</div>
        ) : (
          <table className="w-full text-left border-collapse text-[13px]">
            <thead className="bg-[#F1F5F9] border-b border-[#E2E8F0]">
              {tab === "prisoners" && (
                <tr>
                  <th className="p-3">Prisoner ID</th>
                  <th className="p-3">Name</th>
                  <th className="p-3">IPC / Case / Category</th>
                  <th className="p-3">Custody / Risk</th>
                  <th className="p-3">Block / Cell</th>
                  <th className="p-3">Status</th>
                  <th className="p-3 text-right">Actions</th>
                </tr>
              )}
              {tab === "visitors" && (
                <tr>
                  <th className="p-3">Visitor ID</th>
                  <th className="p-3">Name</th>
                  <th className="p-3">Phone</th>
                  <th className="p-3">Relationship</th>
                  <th className="p-3">ID Proof</th>
                  <th className="p-3">Status</th>
                  <th className="p-3 text-right">Actions</th>
                </tr>
              )}
              {tab === "constables" && (
                <tr>
                  <th className="p-3">Constable ID</th>
                  <th className="p-3">Name</th>
                  <th className="p-3">Badge #</th>
                  <th className="p-3">Phone</th>
                  <th className="p-3">Login ID</th>
                  <th className="p-3">Status</th>
                  <th className="p-3 text-right">Actions</th>
                </tr>
              )}
              {tab === "shifts" && (
                <tr>
                  <th className="p-3">Constable</th>
                  <th className="p-3">Shift Start (IST)</th>
                  <th className="p-3">Shift End (IST)</th>
                  <th className="p-3">Status</th>
                  <th className="p-3 text-right">Actions</th>
                </tr>
              )}
              {tab === "rooms" && (
                <tr>
                  <th className="p-3">Room Number</th>
                  <th className="p-3">Location</th>
                  <th className="p-3">Status</th>
                  <th className="p-3 text-right">Actions</th>
                </tr>
              )}
            </thead>
            <tbody className="divide-y divide-[#ECE9DC]">
              {tab === "prisoners" &&
                prisoners.map((p) => (
                  <tr key={p.id} className="hover:bg-[#F8F8F6]">
                    <td className="p-3 font-mono font-semibold text-[#0F172A]">{p.prisoner_code}</td>
                    <td className="p-3">
                      <div className="font-medium">{p.full_name}</div>
                      <div className="text-[11px] text-[#737373]">{p.age ?? "—"} yrs · {p.gender || "—"}</div>
                    </td>
                    <td className="p-3">
                      <div className="font-mono text-[12px] font-semibold">{p.ipc_sections || "—"}</div>
                      <div className="text-[11px] text-[#525252]">{p.crime_category || p.case_number || "—"}</div>
                    </td>
                    <td className="p-3 text-[12px]">
                      <div>{p.custody_type || "Under-trial"}</div>
                      <div className="text-[11px] font-mono text-[#737373]">{p.risk_level || "STANDARD"}</div>
                    </td>
                    <td className="p-3">{p.block_ward || "—"} / {p.cell_number || "—"}</td>
                    <td className="p-3">
                      <span className={`px-2 py-0.5 rounded text-[11px] font-semibold ${p.is_active ? "bg-[#EAF3ED] text-[#254C33]" : "bg-[#FCECEC] text-[#8A2424]"}`}>
                        {p.is_active ? "ACTIVE" : "INACTIVE"}
                      </span>
                    </td>
                    <td className="p-3 text-right space-x-2 whitespace-nowrap">
                      <Link href={`/prisoners/${p.id}/360`} className="text-[#153523] font-semibold hover:underline">
                        360° View
                      </Link>
                      <button type="button" onClick={() => openEdit(p as unknown as Record<string, unknown>)} className="text-[#0F172A] hover:underline inline-flex items-center gap-1">
                        <Edit3 className="w-3.5 h-3.5" /> Edit
                      </button>
                      <button type="button" onClick={() => toggleActive("/visit-prisoners", p.id, p.is_active)} className="text-[#8A2424] hover:underline">
                        {p.is_active ? "Deactivate" : "Reactivate"}
                      </button>
                    </td>
                  </tr>
                ))}

              {tab === "visitors" &&
                visitors.map((v) => (
                  <tr key={v.id} className="hover:bg-[#F8F8F6]">
                    <td className="p-3 font-mono font-semibold text-[#0F172A]">{v.visitor_code}</td>
                    <td className="p-3 font-medium">{v.full_name}</td>
                    <td className="p-3">{v.phone}</td>
                    <td className="p-3">{v.relationship_type}</td>
                    <td className="p-3">{v.id_proof_type}: {v.id_proof_number}</td>
                    <td className="p-3">
                      <span className={`px-2 py-0.5 rounded text-[11px] font-semibold ${v.is_active ? "bg-[#EAF3ED] text-[#254C33]" : "bg-[#FCECEC] text-[#8A2424]"}`}>
                        {v.is_active ? "ACTIVE" : "INACTIVE"}
                      </span>
                    </td>
                    <td className="p-3 text-right space-x-2">
                      <button type="button" onClick={() => openEdit(v as unknown as Record<string, unknown>)} className="text-[#0F172A] hover:underline inline-flex items-center gap-1">
                        <Edit3 className="w-3.5 h-3.5" /> Edit
                      </button>
                      <button type="button" onClick={() => toggleActive("/visitors", v.id, v.is_active)} className="text-[#8A2424] hover:underline">
                        {v.is_active ? "Deactivate" : "Reactivate"}
                      </button>
                    </td>
                  </tr>
                ))}

              {tab === "constables" &&
                constables.map((c) => (
                  <tr key={c.id} className="hover:bg-[#F8F8F6]">
                    <td className="p-3 font-mono font-semibold text-[#0F172A]">{c.constable_code}</td>
                    <td className="p-3 font-medium">{c.full_name}</td>
                    <td className="p-3 font-mono">{c.badge_number}</td>
                    <td className="p-3">{c.phone || "—"}</td>
                    <td className="p-3 font-mono text-[12px]">{c.email}</td>
                    <td className="p-3">
                      <span className={`px-2 py-0.5 rounded text-[11px] font-semibold ${c.is_active ? "bg-[#EAF3ED] text-[#254C33]" : "bg-[#FCECEC] text-[#8A2424]"}`}>
                        {c.is_active ? "ACTIVE" : "INACTIVE"}
                      </span>
                    </td>
                    <td className="p-3 text-right space-x-2">
                      <button type="button" onClick={() => openEdit(c as unknown as Record<string, unknown>)} className="text-[#0F172A] hover:underline inline-flex items-center gap-1">
                        <Edit3 className="w-3.5 h-3.5" /> Edit
                      </button>
                      <button type="button" onClick={() => toggleActive("/constables", c.id, c.is_active)} className="text-[#8A2424] hover:underline">
                        {c.is_active ? "Deactivate" : "Reactivate"}
                      </button>
                    </td>
                  </tr>
                ))}

              {tab === "shifts" &&
                shifts.map((s) => (
                  <tr key={s.id} className="hover:bg-[#F8F8F6]">
                    <td className="p-3 font-medium">{s.constable_name} ({s.constable_code})</td>
                    <td className="p-3 tabular-nums">{formatIst(s.start_time)}</td>
                    <td className="p-3 tabular-nums">{formatIst(s.end_time)}</td>
                    <td className="p-3">
                      <span className={`px-2 py-0.5 rounded text-[11px] font-semibold ${s.is_active ? "bg-[#EAF3ED] text-[#254C33]" : "bg-[#FCECEC] text-[#8A2424]"}`}>
                        {s.is_active ? "ACTIVE" : "INACTIVE"}
                      </span>
                    </td>
                    <td className="p-3 text-right space-x-2">
                      <button type="button" onClick={() => openEdit(s as unknown as Record<string, unknown>)} className="text-[#0F172A] hover:underline inline-flex items-center gap-1">
                        <Edit3 className="w-3.5 h-3.5" /> Edit
                      </button>
                      <button type="button" onClick={() => toggleActive("/duty-shifts", s.id, s.is_active)} className="text-[#8A2424] hover:underline">
                        {s.is_active ? "Deactivate" : "Reactivate"}
                      </button>
                    </td>
                  </tr>
                ))}

              {tab === "rooms" &&
                rooms.map((r) => (
                  <tr key={r.id} className="hover:bg-[#F8F8F6]">
                    <td className="p-3 font-mono font-semibold text-[#0F172A]">{r.room_number}</td>
                    <td className="p-3">{r.location}</td>
                    <td className="p-3">
                      <span className={`px-2 py-0.5 rounded text-[11px] font-semibold ${r.is_active ? "bg-[#EAF3ED] text-[#254C33]" : "bg-[#FCECEC] text-[#8A2424]"}`}>
                        {r.is_active ? "ACTIVE" : "INACTIVE"}
                      </span>
                    </td>
                    <td className="p-3 text-right space-x-2">
                      <button type="button" onClick={() => openEdit(r as unknown as Record<string, unknown>)} className="text-[#0F172A] hover:underline inline-flex items-center gap-1">
                        <Edit3 className="w-3.5 h-3.5" /> Edit
                      </button>
                      <button type="button" onClick={() => toggleActive("/rooms", r.id, r.is_active)} className="text-[#8A2424] hover:underline">
                        {r.is_active ? "Deactivate" : "Reactivate"}
                      </button>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Add / Edit Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-lg shadow-xl w-full max-w-lg overflow-hidden">
            <div className="px-4 py-3 bg-[#0F172A] text-white flex items-center justify-between">
              <span className="font-semibold text-[14px]">
                {editId ? "Edit" : "Add"} {tabs.find((t) => t.key === tab)?.label}
              </span>
              <button type="button" onClick={() => setModalOpen(false)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSave} className="p-5 space-y-3 text-[13px]">
              {tab === "prisoners" && (
                <>
                  {!editId && (
                    <input required placeholder="Prisoner ID (e.g. KPR-101)" value={form.prisoner_code || ""} onChange={(e) => setForm({ ...form, prisoner_code: e.target.value })} className="w-full px-3 py-2 border rounded" />
                  )}
                  <input required placeholder="Full Name" value={form.full_name || ""} onChange={(e) => setForm({ ...form, full_name: e.target.value })} className="w-full px-3 py-2 border rounded" />
                  <input placeholder="Photo URL (optional)" value={form.photo_url || ""} onChange={(e) => setForm({ ...form, photo_url: e.target.value })} className="w-full px-3 py-2 border rounded" />
                  <div className="grid grid-cols-2 gap-2">
                    <input type="number" min={18} max={120} placeholder="Age" value={form.age || ""} onChange={(e) => setForm({ ...form, age: e.target.value })} className="w-full px-3 py-2 border rounded" />
                    <input placeholder="Gender (Male/Female)" value={form.gender || ""} onChange={(e) => setForm({ ...form, gender: e.target.value })} className="w-full px-3 py-2 border rounded" />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <input placeholder="Block / Ward" value={form.block_ward || ""} onChange={(e) => setForm({ ...form, block_ward: e.target.value })} className="w-full px-3 py-2 border rounded" />
                    <input placeholder="Cell Number" value={form.cell_number || ""} onChange={(e) => setForm({ ...form, cell_number: e.target.value })} className="w-full px-3 py-2 border rounded" />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <input placeholder="IPC Sections (e.g. IPC 302, 307)" value={form.ipc_sections || ""} onChange={(e) => setForm({ ...form, ipc_sections: e.target.value })} className="w-full px-3 py-2 border rounded" />
                    <input placeholder="Case / FIR Number" value={form.case_number || ""} onChange={(e) => setForm({ ...form, case_number: e.target.value })} className="w-full px-3 py-2 border rounded" />
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <input placeholder="Crime Category" value={form.crime_category || ""} onChange={(e) => setForm({ ...form, crime_category: e.target.value })} className="w-full px-3 py-2 border rounded" />
                    <select value={form.custody_type || "Under-trial"} onChange={(e) => setForm({ ...form, custody_type: e.target.value })} className="w-full px-3 py-2 border rounded">
                      <option value="Under-trial">Under-trial</option>
                      <option value="Convicted">Convicted</option>
                      <option value="Remand">Remand</option>
                      <option value="High-Security">High-Security</option>
                    </select>
                    <select value={form.risk_level || "STANDARD"} onChange={(e) => setForm({ ...form, risk_level: e.target.value })} className="w-full px-3 py-2 border rounded">
                      <option value="STANDARD">STANDARD</option>
                      <option value="MEDIUM">MEDIUM</option>
                      <option value="HIGH">HIGH</option>
                      <option value="CRITICAL">CRITICAL</option>
                    </select>
                  </div>
                  <textarea placeholder="Notes" value={form.admin_notes || ""} onChange={(e) => setForm({ ...form, admin_notes: e.target.value })} className="w-full px-3 py-2 border rounded" />
                </>
              )}

              {tab === "visitors" && (
                <>
                  {!editId && (
                    <input required placeholder="Visitor ID (e.g. VIS-101)" value={form.visitor_code || ""} onChange={(e) => setForm({ ...form, visitor_code: e.target.value })} className="w-full px-3 py-2 border rounded" />
                  )}
                  <input required placeholder="Full Name" value={form.full_name || ""} onChange={(e) => setForm({ ...form, full_name: e.target.value })} className="w-full px-3 py-2 border rounded" />
                  <input required placeholder="Phone Number" value={form.phone || ""} onChange={(e) => setForm({ ...form, phone: e.target.value })} className="w-full px-3 py-2 border rounded" />
                  <input required placeholder="Relationship (e.g. Brother, Advocate)" value={form.relationship_type || ""} onChange={(e) => setForm({ ...form, relationship_type: e.target.value })} className="w-full px-3 py-2 border rounded" />
                  <div className="grid grid-cols-2 gap-2">
                    <input required placeholder="ID Proof Type (Aadhaar/PAN)" value={form.id_proof_type || ""} onChange={(e) => setForm({ ...form, id_proof_type: e.target.value })} className="w-full px-3 py-2 border rounded" />
                    <input required placeholder="ID Proof Number" value={form.id_proof_number || ""} onChange={(e) => setForm({ ...form, id_proof_number: e.target.value })} className="w-full px-3 py-2 border rounded" />
                  </div>
                </>
              )}

              {tab === "constables" && (
                <>
                  {!editId && (
                    <input required placeholder="Constable ID (e.g. CON-101)" value={form.constable_code || ""} onChange={(e) => setForm({ ...form, constable_code: e.target.value })} className="w-full px-3 py-2 border rounded" />
                  )}
                  <input required placeholder="Full Name" value={form.full_name || ""} onChange={(e) => setForm({ ...form, full_name: e.target.value })} className="w-full px-3 py-2 border rounded" />
                  <div className="grid grid-cols-2 gap-2">
                    <input required placeholder="Badge Number" value={form.badge_number || ""} onChange={(e) => setForm({ ...form, badge_number: e.target.value })} className="w-full px-3 py-2 border rounded" />
                    <input placeholder="Phone Number" value={form.phone || ""} onChange={(e) => setForm({ ...form, phone: e.target.value })} className="w-full px-3 py-2 border rounded" />
                  </div>
                  {!editId && (
                    <input required type="email" placeholder="Login ID (Email)" value={form.email || ""} onChange={(e) => setForm({ ...form, email: e.target.value })} className="w-full px-3 py-2 border rounded" />
                  )}
                  <input required={!editId} type="password" minLength={8} placeholder={editId ? "New Password (leave blank to keep)" : "Password (min 8 chars)"} value={form.password || ""} onChange={(e) => setForm({ ...form, password: e.target.value })} className="w-full px-3 py-2 border rounded" />
                </>
              )}

              {tab === "shifts" && (
                <>
                  <select required disabled={Boolean(editId)} value={form.constable_id || ""} onChange={(e) => setForm({ ...form, constable_id: e.target.value })} className="w-full px-3 py-2 border rounded">
                    <option value="">Select Constable</option>
                    {constables.filter((c) => c.is_active).map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.full_name} ({c.constable_code})
                      </option>
                    ))}
                  </select>
                  <label className="block text-[11.5px] font-semibold text-[#525252]">Shift Start (IST)</label>
                  <input required type="datetime-local" value={form.start_time || ""} onChange={(e) => setForm({ ...form, start_time: e.target.value })} className="w-full px-3 py-2 border rounded" />
                  <label className="block text-[11.5px] font-semibold text-[#525252]">Shift End (IST, supports overnight)</label>
                  <input required type="datetime-local" value={form.end_time || ""} onChange={(e) => setForm({ ...form, end_time: e.target.value })} className="w-full px-3 py-2 border rounded" />
                </>
              )}

              {tab === "rooms" && (
                <>
                  <input required placeholder="Room Number (e.g. MR-01)" value={form.room_number || ""} onChange={(e) => setForm({ ...form, room_number: e.target.value })} className="w-full px-3 py-2 border rounded" />
                  <input required placeholder="Location (e.g. Ground Floor, Block A)" value={form.location || ""} onChange={(e) => setForm({ ...form, location: e.target.value })} className="w-full px-3 py-2 border rounded" />
                </>
              )}

              <div className="pt-2 flex justify-end gap-2">
                <button type="button" onClick={() => setModalOpen(false)} className="px-4 py-2 border rounded">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-[#0F172A] text-white font-semibold rounded">Save</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
