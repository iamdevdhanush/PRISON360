"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  Ban,
  BellRing,
  Calendar,
  Copy,
  Download,
  History,
  PhoneCall,
  Plus,
  QrCode,
  RefreshCw,
  Repeat,
  X,
} from "lucide-react";
import { API_BASE, apiFetch, getStoredToken } from "@/lib/api";

interface AssignmentItem {
  id: string;
  assignment_code: string;
  prisoner_id: string;
  prisoner_code: string;
  prisoner_name: string;
  prisoner_block: string;
  prisoner_cell: string;
  visitor_name: string;
  constable_id: string;
  constable_name: string;
  constable_badge: string;
  room_id: string;
  room_number: string;
  start_time: string;
  end_time: string;
  status: string;
  cancel_reason: string;
  visitor_checked_in_at?: string | null;
  has_gate_pass?: boolean;
}

interface SlaOverdueItem {
  assignment_id: string;
  assignment_code: string;
  constable_name: string;
  waiting_minutes: number;
  suggested_replacement?: {
    constable_id: string;
    full_name: string;
    badge_number: string;
    reason: string;
  } | null;
}

interface GatePassRes {
  assignment_id: string;
  assignment_code: string;
  gate_pass_token: string;
  checkin_path: string;
  prisoner_code: string;
  prisoner_name: string;
  visitor_name: string;
  visitor_id_proof_type: string;
  room_number: string;
  start_time: string;
  end_time: string;
  visitor_checked_in_at?: string | null;
}

interface HistoryItem {
  id: string;
  actor_name: string;
  actor_role: string;
  action: string;
  old_value: Record<string, unknown>;
  new_value: Record<string, unknown>;
  reason: string;
  created_at: string;
}

interface ConstableOpt {
  id: string;
  full_name: string;
  badge_number: string;
}

interface RoomOpt {
  id: string;
  room_number: string;
  location: string;
}

interface PrisonerOpt {
  id: string;
  prisoner_code: string;
  full_name: string;
  block_ward: string;
  cell_number: string;
  admin_notes: string;
}

interface VisitorOpt {
  id: string;
  visitor_code: string;
  full_name: string;
  relationship_type: string;
  phone: string;
}

function todayIst(): string {
  return new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
}

function fmtIstTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtIstFull(iso: string): string {
  return new Date(iso).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const STATUS_COLORS: Record<string, string> = {
  ASSIGNED: "bg-[#FEF2DA] text-[#9A5B13]",
  ACKNOWLEDGED: "bg-[#DFECF7] text-[#1F5C8B]",
  ARRIVED_AT_ROOM: "bg-[#E6E0F8] text-[#4C2A85]",
  COMPLETED: "bg-[#EAF3ED] text-[#254C33]",
  CANCELLED: "bg-[#FCECEC] text-[#8A2424]",
};

export default function AdminVisitsDashboard() {
  const [dateFilter, setDateFilter] = useState(todayIst);
  const [statusFilter, setStatusFilter] = useState("");
  const [constableFilter, setConstableFilter] = useState("");
  const [roomFilter, setRoomFilter] = useState("");

  const [assignments, setAssignments] = useState<AssignmentItem[]>([]);
  const [constables, setConstables] = useState<ConstableOpt[]>([]);
  const [rooms, setRooms] = useState<RoomOpt[]>([]);
  const [prisoners, setPrisoners] = useState<PrisonerOpt[]>([]);
  const [visitors, setVisitors] = useState<VisitorOpt[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<{ type: "ok" | "err"; text: string } | null>(null);

  // Modals
  const [cancelTarget, setCancelTarget] = useState<AssignmentItem | null>(null);
  const [cancelReason, setCancelReason] = useState("");

  const [reassignTarget, setReassignTarget] = useState<AssignmentItem | null>(null);
  const [freeRooms, setFreeRooms] = useState<RoomOpt[]>([]);
  const [freeConstables, setFreeConstables] = useState<ConstableOpt[]>([]);
  const [newRoomId, setNewRoomId] = useState("");
  const [newConstableId, setNewConstableId] = useState("");
  const [reassignReason, setReassignReason] = useState("");

  const [historyTarget, setHistoryTarget] = useState<AssignmentItem | null>(null);
  const [historyItems, setHistoryItems] = useState<HistoryItem[]>([]);

  const [slaMap, setSlaMap] = useState<Record<string, SlaOverdueItem>>({});
  const [gatePass, setGatePass] = useState<GatePassRes | null>(null);
  const [exportingCsv, setExportingCsv] = useState(false);

  const [pushOpen, setPushOpen] = useState(false);
  const [pushMode, setPushMode] = useState<"ON_DUTY" | "ON_DUTY_FREE" | "ALL_ACTIVE" | "SPECIFIC">("ON_DUTY");
  const [pushConstableId, setPushConstableId] = useState("");
  const [pushPrisonerId, setPushPrisonerId] = useState("");
  const [pushVisitorId, setPushVisitorId] = useState("");
  const [pushRoomId, setPushRoomId] = useState("");
  const [pushNote, setPushNote] = useState("");
  const [pushBusy, setPushBusy] = useState(false);

  async function submitPush(e: React.FormEvent) {
    e.preventDefault();
    setPushBusy(true);
    try {
      const res = await apiFetch<{ sent_count: number; recipients: { constable_code: string; full_name: string }[] }>(
        "/notifications/broadcast-on-duty",
        {
          method: "POST",
          body: JSON.stringify({
            target_mode: pushMode,
            constable_id: pushMode === "SPECIFIC" ? pushConstableId || null : null,
            prisoner_id: pushPrisonerId || null,
            visitor_id: pushVisitorId || null,
            room_id: pushRoomId || null,
            note: pushNote,
          }),
        }
      );
      const names = res.recipients.map((r) => `${r.constable_code} ${r.full_name}`).join(", ");
      setMsg({
        type: res.sent_count > 0 ? "ok" : "err",
        text:
          res.sent_count > 0
            ? `Notification sent to ${res.sent_count} constable(s): ${names}`
            : "No constables matched the selected duty status right now.",
      });
      setPushOpen(false);
      setPushNote("");
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to send notification." });
    } finally {
      setPushBusy(false);
    }
  }

  const loadFilters = useCallback(async () => {
    try {
      const [c, r, p, v] = await Promise.all([
        apiFetch<ConstableOpt[]>("/constables"),
        apiFetch<RoomOpt[]>("/rooms"),
        apiFetch<PrisonerOpt[]>("/visit-prisoners?active_only=true"),
        apiFetch<VisitorOpt[]>("/visitors?active_only=true"),
      ]);
      setConstables(c);
      setRooms(r);
      setPrisoners(p);
      setVisitors(v);
    } catch {
      // ignore
    }
  }, []);

  const loadAssignments = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (dateFilter) params.set("date", dateFilter);
      if (statusFilter) params.set("status", statusFilter);
      if (constableFilter) params.set("constable_id", constableFilter);
      if (roomFilter) params.set("room_id", roomFilter);
      const [list, sla] = await Promise.all([
        apiFetch<AssignmentItem[]>(`/assignments?${params.toString()}`),
        apiFetch<{ overdue: SlaOverdueItem[] }>("/assignments/sla-overdue?minutes=5").catch(() => ({ overdue: [] })),
      ]);
      setAssignments(list);
      const nextMap: Record<string, SlaOverdueItem> = {};
      (sla.overdue || []).forEach((item) => {
        nextMap[item.assignment_id] = item;
      });
      setSlaMap(nextMap);
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Failed to load assignments." });
    } finally {
      setLoading(false);
    }
  }, [dateFilter, statusFilter, constableFilter, roomFilter]);

  async function handleIssueGatePass(a: AssignmentItem) {
    try {
      const res = await apiFetch<GatePassRes>(`/assignments/${a.id}/gate-pass`, { method: "POST" });
      setGatePass(res);
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Could not generate gate pass." });
    }
  }

  async function handleAutoReassign(slaItem: SlaOverdueItem) {
    if (!slaItem.suggested_replacement) {
      setMsg({ type: "err", text: "No free replacement constable available for auto-reassign." });
      return;
    }
    try {
      await apiFetch(`/assignments/${slaItem.assignment_id}/reassign`, {
        method: "POST",
        body: JSON.stringify({
          constable_id: slaItem.suggested_replacement.constable_id,
          reason: `SLA escalation: No acknowledgement after ${slaItem.waiting_minutes} min.`,
        }),
      });
      setMsg({
        type: "ok",
        text: `${slaItem.assignment_code} auto-reassigned to ${slaItem.suggested_replacement.full_name}.`,
      });
      await loadAssignments();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Auto-reassign failed." });
    }
  }

  async function handleExportDailyCsv() {
    setExportingCsv(true);
    try {
      const token = getStoredToken() || "";
      const q = dateFilter ? `?date=${encodeURIComponent(dateFilter)}` : "";
      const res = await fetch(`${API_BASE}/reports/daily-register-export${q}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      if (!res.ok) throw new Error("Export failed.");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `daily_visit_register_${dateFilter || "all"}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Could not export register CSV." });
    } finally {
      setExportingCsv(false);
    }
  }

  useEffect(() => {
    loadFilters();
  }, [loadFilters]);

  useEffect(() => {
    loadAssignments();
    const t = setInterval(() => {
      if (!document.hidden) loadAssignments();
    }, 30000);
    return () => clearInterval(t);
  }, [loadAssignments]);

  async function submitCancel(e: React.FormEvent) {
    e.preventDefault();
    if (!cancelTarget) return;
    try {
      await apiFetch(`/assignments/${cancelTarget.id}/cancel`, {
        method: "POST",
        body: JSON.stringify({ reason: cancelReason }),
      });
      setCancelTarget(null);
      setCancelReason("");
      setMsg({ type: "ok", text: "Assignment cancelled." });
      await loadAssignments();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Cancel failed." });
    }
  }

  async function openReassign(a: AssignmentItem) {
    setReassignTarget(a);
    setNewConstableId(a.constable_id);
    setNewRoomId(a.room_id);
    setReassignReason("");
    const durMins = Math.max(5, Math.round((new Date(a.end_time).getTime() - new Date(a.start_time).getTime()) / 60000));
    try {
      const av = await apiFetch<{ free_rooms: RoomOpt[]; free_constables: ConstableOpt[] }>(
        `/assignments/availability?start_time=${encodeURIComponent(a.start_time)}&duration_minutes=${durMins}&exclude_assignment_id=${a.id}`
      );
      setFreeRooms(av.free_rooms);
      setFreeConstables(av.free_constables);
    } catch {
      setFreeRooms([]);
      setFreeConstables([]);
    }
  }

  async function submitReassign(e: React.FormEvent) {
    e.preventDefault();
    if (!reassignTarget) return;
    try {
      await apiFetch(`/assignments/${reassignTarget.id}/reassign`, {
        method: "POST",
        body: JSON.stringify({
          constable_id: newConstableId || null,
          room_id: newRoomId || null,
          reason: reassignReason,
        }),
      });
      setReassignTarget(null);
      setMsg({ type: "ok", text: "Assignment reassigned and constables notified." });
      await loadAssignments();
    } catch (err) {
      setMsg({ type: "err", text: err instanceof Error ? err.message : "Reassign failed." });
    }
  }

  async function openHistory(a: AssignmentItem) {
    setHistoryTarget(a);
    try {
      const items = await apiFetch<HistoryItem[]>(`/assignments/${a.id}/history`);
      setHistoryItems(items);
    } catch {
      setHistoryItems([]);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="font-display text-[24px] font-bold text-[#0F172A]">Visit Allotment Dashboard</h1>
          <p className="text-[13px] text-[#525252]">
            Monitor today&apos;s prisoner visits in real time (Asia/Kolkata), reassign, cancel, or inspect audit history.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setPushOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#3B82F6] hover:bg-[#D5A73B] text-[#000000] text-[12.5px] font-bold rounded"
          >
            <BellRing className="w-4 h-4" /> Push Notification
          </button>
          <Link
            href="/visits/records"
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-[#E2E8F0] hover:border-[#0F172A]/40 rounded text-[12.5px] font-medium text-[#0F172A]"
          >
            Records &amp; Shifts
          </Link>
          <button
            type="button"
            disabled={exportingCsv}
            onClick={handleExportDailyCsv}
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-[#E2E8F0] hover:border-[#0F172A]/40 rounded text-[12.5px] font-medium text-[#0F172A] disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" /> {exportingCsv ? "Exporting…" : "Daily Register CSV"}
          </button>
          <button
            type="button"
            onClick={loadAssignments}
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-white border border-[#E2E8F0] rounded text-[12.5px] font-medium"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Refresh
          </button>
          <Link
            href="/visits/allot"
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#0F172A] hover:bg-[#1A1A1A] text-white text-[13px] font-semibold rounded"
          >
            <Plus className="w-4 h-4" /> Book Visit
          </Link>
        </div>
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

      {Object.keys(slaMap).length > 0 && (
        <div className="p-3.5 rounded border border-[#E2B857] bg-[#FEF9EA] text-[#6E4905] text-[12.5px] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="w-4 h-4 text-[#B87D14]" />
            <span>
              5-Minute SLA Escalation: {Object.keys(slaMap).length} assignment(s) waiting for constable acknowledgement.
            </span>
          </div>
          <span className="text-[11.5px]">Use <strong>Auto-Reassign</strong> on any amber row below.</span>
        </div>
      )}

      {/* Filters */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 bg-white border border-[#E2E8F0] rounded-lg p-3 shadow-sm">
        <div className="flex items-center gap-2">
          <Calendar className="w-4 h-4 text-[#525252] shrink-0" />
          <input
            type="date"
            value={dateFilter}
            onChange={(e) => setDateFilter(e.target.value)}
            className="w-full px-2.5 py-1.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded text-[13px]"
          />
        </div>
        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="px-2.5 py-1.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded text-[13px]"
        >
          <option value="">All Statuses</option>
          <option value="ASSIGNED">ASSIGNED</option>
          <option value="ACKNOWLEDGED">ACKNOWLEDGED</option>
          <option value="ARRIVED_AT_ROOM">ARRIVED_AT_ROOM</option>
          <option value="COMPLETED">COMPLETED</option>
          <option value="CANCELLED">CANCELLED</option>
        </select>
        <select
          value={constableFilter}
          onChange={(e) => setConstableFilter(e.target.value)}
          className="px-2.5 py-1.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded text-[13px]"
        >
          <option value="">All Constables</option>
          {constables.map((c) => (
            <option key={c.id} value={c.id}>
              {c.full_name} ({c.badge_number})
            </option>
          ))}
        </select>
        <select
          value={roomFilter}
          onChange={(e) => setRoomFilter(e.target.value)}
          className="px-2.5 py-1.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded text-[13px]"
        >
          <option value="">All Rooms</option>
          {rooms.map((r) => (
            <option key={r.id} value={r.id}>
              Room {r.room_number}
            </option>
          ))}
        </select>
      </div>

      {/* Table */}
      <div className="bg-white border border-[#E2E8F0] rounded-lg shadow-sm overflow-x-auto">
        {loading ? (
          <div className="p-8 text-center text-[13px] text-[#525252]">Loading assignments…</div>
        ) : assignments.length === 0 ? (
          <div className="p-10 text-center space-y-3">
            <div className="w-10 h-10 rounded-full bg-[#F1F5F9] border border-[#E2E8F0] flex items-center justify-center mx-auto text-[#525252]">
              <PhoneCall className="w-4 h-4" />
            </div>
            <div className="text-[13.5px] font-semibold text-[#0F172A]">
              No visit assignments yet
            </div>
            <p className="text-[12.5px] text-[#525252] max-w-md mx-auto">
              Each active booked visit shows a <strong>Live Call</strong> action (for 2-phone WebRTC audio + real-time AI monitoring). Add records in <strong>Records &amp; Shifts</strong> and click <strong>+ Book Visit</strong> to create one.
            </p>
            <div className="flex items-center justify-center gap-2 pt-1">
              <Link
                href="/visits/records"
                className="px-3.5 py-2 text-[12.5px] font-medium bg-white border border-[#E2E8F0] hover:border-[#0F172A]/40 rounded text-[#0F172A]"
              >
                Records &amp; Shifts
              </Link>
              <Link
                href="/visits/allot"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-[12.5px] font-semibold bg-[#0F172A] hover:bg-[#1F1F1F] text-white rounded"
              >
                <Plus className="w-3.5 h-3.5 text-[#3B82F6]" /> Book Visit
              </Link>
            </div>
          </div>
        ) : (
          <table className="w-full text-left border-collapse text-[13px]">
            <thead className="bg-[#F1F5F9] border-b border-[#E2E8F0]">
              <tr>
                <th className="p-3">Assignment ID</th>
                <th className="p-3">Time (IST)</th>
                <th className="p-3">Prisoner</th>
                <th className="p-3">Visitor</th>
                <th className="p-3">Room</th>
                <th className="p-3">Constable</th>
                <th className="p-3">Status</th>
                <th className="p-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#ECE9DC]">
              {assignments.map((a) => {
                const canCancel = a.status !== "COMPLETED" && a.status !== "CANCELLED";
                const canReassign = a.status === "ASSIGNED" || a.status === "ACKNOWLEDGED";
                const sla = slaMap[a.id];
                return (
                  <tr key={a.id} className={sla ? "bg-[#FEF9EA]/70 hover:bg-[#FEF2DA]/70" : "hover:bg-[#F8FAFC]"}>
                    <td className="p-3 font-mono font-semibold text-[#0F172A]">{a.assignment_code}</td>
                    <td className="p-3 tabular-nums">
                      {fmtIstTime(a.start_time)} – {fmtIstTime(a.end_time)}
                    </td>
                    <td className="p-3">
                      <div className="font-medium">{a.prisoner_name}</div>
                      <div className="text-[11px] text-[#737373] font-mono">
                        {a.prisoner_code} · B:{a.prisoner_block || "-"} C:{a.prisoner_cell || "-"}{" "}
                        <Link
                          href={`/recordings/visitor-history?prisoner_id=${a.prisoner_id}`}
                          className="text-[#1D4ED8] font-sans font-semibold hover:underline ml-1"
                        >
                          · Audio History
                        </Link>
                      </div>
                    </td>
                    <td className="p-3">
                      <div>{a.visitor_name}</div>
                      {a.visitor_checked_in_at && (
                        <div className="text-[10.5px] font-semibold text-[#254C33]">Gate checked in</div>
                      )}
                    </td>
                    <td className="p-3 font-mono">{a.room_number}</td>
                    <td className="p-3">
                      <div>{a.constable_name}</div>
                      <div className="text-[11px] text-[#737373] font-mono">{a.constable_badge}</div>
                    </td>
                    <td className="p-3 space-y-1">
                      <span className={`px-2 py-0.5 rounded text-[11px] font-semibold ${STATUS_COLORS[a.status] || "bg-gray-100"}`}>
                        {a.status}
                      </span>
                      {sla && (
                        <div className="text-[10.5px] font-bold text-[#9A5B13]">
                          Waiting {sla.waiting_minutes}m (No-Ack)
                        </div>
                      )}
                    </td>
                    <td className="p-3 text-right space-x-2 whitespace-nowrap">
                      {canCancel && (
                        <button
                          type="button"
                          onClick={() => handleIssueGatePass(a)}
                          className="text-[#36462E] hover:underline inline-flex items-center gap-1"
                        >
                          <QrCode className="w-3.5 h-3.5" /> Gate Pass
                        </button>
                      )}
                      {sla && sla.suggested_replacement && (
                        <button
                          type="button"
                          onClick={() => handleAutoReassign(sla)}
                          className="px-2 py-0.5 bg-[#B87D14] hover:bg-[#9A670E] text-white rounded text-[11px] font-semibold"
                        >
                          Auto-Reassign
                        </button>
                      )}
                      {canCancel && (
                        <Link
                          href={`/visits/call/${a.id}`}
                          className="px-2.5 py-1 bg-[#0F172A] hover:bg-[#262626] text-white rounded text-[12px] font-semibold inline-flex items-center gap-1 transition-colors"
                        >
                          <PhoneCall className="w-3 h-3 text-[#3B82F6]" /> Live Call
                        </Link>
                      )}
                      <Link
                        href={`/recordings?assignment_id=${a.id}`}
                        className="text-[#4A5D3F] hover:underline inline-flex items-center gap-1"
                      >
                        Upload Audio
                      </Link>
                      {canReassign && (
                        <button
                          type="button"
                          onClick={() => openReassign(a)}
                          className="text-[#1F5C8B] hover:underline inline-flex items-center gap-1"
                        >
                          <Repeat className="w-3.5 h-3.5" /> Reassign
                        </button>
                      )}
                      {canCancel && (
                        <button
                          type="button"
                          onClick={() => {
                            setCancelTarget(a);
                            setCancelReason("");
                          }}
                          className="text-[#8A2424] hover:underline inline-flex items-center gap-1"
                        >
                          <Ban className="w-3.5 h-3.5" /> Cancel
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openHistory(a)}
                        className="text-[#0F172A] hover:underline inline-flex items-center gap-1"
                      >
                        <History className="w-3.5 h-3.5" /> History
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Cancel Modal */}
      {cancelTarget && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <form onSubmit={submitCancel} className="bg-white rounded-lg shadow-xl w-full max-w-md p-5 space-y-4">
            <div className="flex items-center justify-between font-bold text-[#8A2424]">
              <span>Cancel Assignment {cancelTarget.assignment_code}</span>
              <button type="button" onClick={() => setCancelTarget(null)}><X className="w-4 h-4" /></button>
            </div>
            <textarea
              required
              minLength={3}
              placeholder="Reason for cancellation…"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              className="w-full p-2.5 border rounded text-[13px]"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setCancelTarget(null)} className="px-3 py-1.5 border rounded text-[13px]">Close</button>
              <button type="submit" className="px-4 py-1.5 bg-[#B32626] text-white font-semibold rounded text-[13px]">Confirm Cancel</button>
            </div>
          </form>
        </div>
      )}

      {/* Reassign Modal */}
      {reassignTarget && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <form onSubmit={submitReassign} className="bg-white rounded-lg shadow-xl w-full max-w-md p-5 space-y-3 text-[13px]">
            <div className="flex items-center justify-between font-bold text-[#0F172A]">
              <span>Reassign {reassignTarget.assignment_code}</span>
              <button type="button" onClick={() => setReassignTarget(null)}><X className="w-4 h-4" /></button>
            </div>
            <p className="text-[12px] text-[#525252]">
              Status will reset to ASSIGNED and both old and new constables will be notified.
            </p>
            <label className="block font-semibold">Constable</label>
            <select value={newConstableId} onChange={(e) => setNewConstableId(e.target.value)} className="w-full p-2 border rounded">
              <option value={reassignTarget.constable_id}>Keep {reassignTarget.constable_name}</option>
              {freeConstables.map((c) => (
                <option key={c.id} value={c.id}>{c.full_name} ({c.badge_number})</option>
              ))}
            </select>
            <label className="block font-semibold">Room</label>
            <select value={newRoomId} onChange={(e) => setNewRoomId(e.target.value)} className="w-full p-2 border rounded">
              <option value={reassignTarget.room_id}>Keep Room {reassignTarget.room_number}</option>
              {freeRooms.map((r) => (
                <option key={r.id} value={r.id}>Room {r.room_number} — {r.location}</option>
              ))}
            </select>
            <label className="block font-semibold">Reason</label>
            <input required minLength={3} value={reassignReason} onChange={(e) => setReassignReason(e.target.value)} placeholder="Reason for reassignment" className="w-full p-2 border rounded" />
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setReassignTarget(null)} className="px-3 py-1.5 border rounded">Close</button>
              <button type="submit" className="px-4 py-1.5 bg-[#0F172A] text-white font-semibold rounded">Confirm Reassign</button>
            </div>
          </form>
        </div>
      )}

      {/* Push Notification to Constables Modal */}
      {pushOpen && (() => {
        const selP = prisoners.find((p) => p.id === pushPrisonerId);
        const selV = visitors.find((v) => v.id === pushVisitorId);
        const selR = rooms.find((r) => r.id === pushRoomId);
        return (
          <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
            <form onSubmit={submitPush} className="bg-white rounded-lg shadow-xl w-full max-w-lg p-5 space-y-3 text-[13px] max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between font-bold text-[#0F172A]">
                <span className="inline-flex items-center gap-2">
                  <BellRing className="w-4 h-4 text-[#9A5B13]" /> Send Visit / Escort Notification
                </span>
                <button type="button" onClick={() => setPushOpen(false)}><X className="w-4 h-4" /></button>
              </div>

              <div>
                <label className="block font-semibold mb-1">1. Select Prisoner (ID &amp; Name)</label>
                <select
                  required
                  value={pushPrisonerId}
                  onChange={(e) => setPushPrisonerId(e.target.value)}
                  className="w-full p-2 border rounded bg-[#F8FAFC]"
                >
                  <option value="">-- Choose Prisoner --</option>
                  {prisoners.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.prisoner_code} — {p.full_name} (Block {p.block_ward || "-"}, Cell {p.cell_number || "-"})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block font-semibold mb-1">2. Select Visitor (ID, Name &amp; Relationship)</label>
                <select
                  required
                  value={pushVisitorId}
                  onChange={(e) => setPushVisitorId(e.target.value)}
                  className="w-full p-2 border rounded bg-[#F8FAFC]"
                >
                  <option value="">-- Choose Visitor --</option>
                  {visitors.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.visitor_code} — {v.full_name} ({v.relationship_type})
                    </option>
                  ))}
                </select>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold mb-1">3. Target Constable(s)</label>
                  <select
                    value={pushMode}
                    onChange={(e) => setPushMode(e.target.value as "ON_DUTY" | "ON_DUTY_FREE" | "ALL_ACTIVE" | "SPECIFIC")}
                    className="w-full p-2 border rounded bg-[#F8FAFC]"
                  >
                    <option value="ON_DUTY">Currently Working (On Duty Now)</option>
                    <option value="ON_DUTY_FREE">On Duty &amp; Free Now</option>
                    <option value="SPECIFIC">Specific Constable</option>
                    <option value="ALL_ACTIVE">All Active Constables</option>
                  </select>
                </div>

                <div>
                  <label className="block font-semibold mb-1">4. Meeting Room (Optional)</label>
                  <select
                    value={pushRoomId}
                    onChange={(e) => setPushRoomId(e.target.value)}
                    className="w-full p-2 border rounded bg-[#F8FAFC]"
                  >
                    <option value="">-- Optional --</option>
                    {rooms.map((r) => (
                      <option key={r.id} value={r.id}>
                        Room {r.room_number} ({r.location})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {pushMode === "SPECIFIC" && (
                <div>
                  <label className="block font-semibold mb-1">Select Constable</label>
                  <select
                    required
                    value={pushConstableId}
                    onChange={(e) => setPushConstableId(e.target.value)}
                    className="w-full p-2 border rounded bg-[#F8FAFC]"
                  >
                    <option value="">-- Choose Constable --</option>
                    {constables.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.full_name} ({c.badge_number})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="block font-semibold mb-1">Extra Note (Optional)</label>
                <input
                  value={pushNote}
                  onChange={(e) => setPushNote(e.target.value)}
                  placeholder="e.g. Bring prisoner immediately to booth"
                  className="w-full p-2 border rounded"
                />
              </div>

              {/* Live Auto-Fetched Preview */}
              {(selP || selV) && (
                <div className="p-3 rounded bg-[#F1F5F9] border border-[#E5E5E0] text-[12px] space-y-1">
                  <div className="font-bold text-[#0F172A]">Auto-Fetched Notification Preview:</div>
                  {selP && (
                    <div>
                      <strong>Prisoner:</strong> {selP.full_name} ({selP.prisoner_code}) · Block {selP.block_ward || "-"}, Cell {selP.cell_number || "-"}
                      {selP.admin_notes ? ` · ${selP.admin_notes}` : ""}
                    </div>
                  )}
                  {selV && (
                    <div>
                      <strong>Visitor:</strong> {selV.full_name} ({selV.visitor_code}) · Relationship: {selV.relationship_type} · Ph: {selV.phone}
                    </div>
                  )}
                  {selR && (
                    <div>
                      <strong>Room:</strong> {selR.room_number} ({selR.location})
                    </div>
                  )}
                </div>
              )}

              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setPushOpen(false)} className="px-3 py-1.5 border rounded">Cancel</button>
                <button type="submit" disabled={pushBusy} className="px-4 py-1.5 bg-[#0F172A] text-white font-semibold rounded">
                  {pushBusy ? "Sending…" : "Send Notification"}
                </button>
              </div>
            </form>
          </div>
        );
      })()}

      {/* Gate Pass Modal */}
      {gatePass && (() => {
        const origin = typeof window !== "undefined" ? window.location.origin : "";
        const fullUrl = `${origin}${gatePass.checkin_path}`;
        return (
          <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
            <div className="bg-white border border-[#E2E8F0] rounded-lg shadow-xl w-full max-w-md overflow-hidden text-[13px]">
              <div className="px-4 py-3 bg-[#0F172A] text-white flex items-center justify-between">
                <span className="font-semibold flex items-center gap-2">
                  <QrCode className="w-4 h-4 text-[#3B82F6]" /> Visitor Gate Pass — {gatePass.assignment_code}
                </span>
                <button type="button" onClick={() => setGatePass(null)}><X className="w-4 h-4" /></button>
              </div>
              <div className="p-5 space-y-3">
                <div className="p-3 bg-[#FAF9F5] border border-[#E5E5E0] rounded space-y-1.5">
                  <div><strong>Pass Token:</strong> <code className="font-mono font-bold">{gatePass.gate_pass_token}</code></div>
                  <div><strong>Prisoner:</strong> {gatePass.prisoner_name} ({gatePass.prisoner_code})</div>
                  <div><strong>Visitor:</strong> {gatePass.visitor_name} ({gatePass.visitor_id_proof_type})</div>
                  <div><strong>Booth / Room:</strong> Room {gatePass.room_number}</div>
                  <div><strong>Time (IST):</strong> {fmtIstFull(gatePass.start_time)} – {fmtIstTime(gatePass.end_time)}</div>
                  {gatePass.visitor_checked_in_at && (
                    <div className="text-[#254C33] font-semibold">
                      Checked in at {fmtIstFull(gatePass.visitor_checked_in_at)}
                    </div>
                  )}
                </div>
                <div className="text-[12px] text-[#525252]">
                  Gate Guard Check-In URL:
                  <div className="mt-1 flex items-center gap-1.5">
                    <input readOnly value={fullUrl} className="flex-1 px-2 py-1.5 bg-[#F8FAFC] border rounded font-mono text-[11.5px]" />
                    <button
                      type="button"
                      onClick={() => navigator.clipboard?.writeText(fullUrl)}
                      className="px-2.5 py-1.5 bg-[#0F172A] text-white rounded text-[11.5px] inline-flex items-center gap-1"
                    >
                      <Copy className="w-3 h-3" /> Copy
                    </button>
                  </div>
                </div>
                <div className="flex justify-end gap-2 pt-2">
                  <Link
                    href={gatePass.checkin_path}
                    className="px-3 py-1.5 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white rounded-lg font-semibold transition-colors"
                  >
                    Open Gate Check-In
                  </Link>
                  <button type="button" onClick={() => window.print()} className="px-3 py-1.5 border rounded">
                    Print Pass
                  </button>
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* History Modal */}
      {historyTarget && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg shadow-xl w-full max-w-xl max-h-[80vh] flex flex-col overflow-hidden">
            <div className="px-4 py-3 bg-[#0F172A] text-white flex items-center justify-between">
              <span className="font-semibold text-[14px]">History — {historyTarget.assignment_code}</span>
              <button type="button" onClick={() => setHistoryTarget(null)}><X className="w-4 h-4" /></button>
            </div>
            <div className="p-4 overflow-y-auto divide-y divide-[#ECE9DC] text-[12.5px]">
              {historyItems.map((h) => (
                <div key={h.id} className="py-2.5 space-y-1">
                  <div className="flex justify-between">
                    <span className="font-bold text-[#0F172A]">{h.action}</span>
                    <span className="text-[#737373] tabular-nums">{fmtIstFull(h.created_at)}</span>
                  </div>
                  <div className="text-[#4C5D52]">By: {h.actor_name} ({h.actor_role})</div>
                  {h.reason && <div className="text-[#24372B]">Reason: {h.reason}</div>}
                  <div className="text-[11px] font-mono text-[#737373]">
                    Old: {JSON.stringify(h.old_value)} → New: {JSON.stringify(h.new_value)}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
