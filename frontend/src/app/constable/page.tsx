"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  Bell,
  CheckCheck,
  CheckCircle2,
  Clock,
  FileText,
  MapPin,
  Phone,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  User,
  UserCheck,
} from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth";

interface ConstableAssignment {
  id: string;
  assignment_code: string;
  prisoner_code: string;
  prisoner_name: string;
  prisoner_photo_url?: string | null;
  prisoner_age?: number | null;
  prisoner_gender?: string | null;
  prisoner_block: string;
  prisoner_cell: string;
  prisoner_notes?: string;
  visitor_code: string;
  visitor_name: string;
  visitor_phone?: string;
  visitor_relationship?: string;
  visitor_id_proof_type?: string;
  visitor_id_proof_number?: string;
  room_number: string;
  room_location: string;
  start_time: string;
  end_time: string;
  status: string;
  visit_purpose?: string;
}

interface NotificationItem {
  id: string;
  assignment_id?: string | null;
  title: string;
  message: string;
  is_read: boolean;
  created_at: string;
}

function fmtIstDate(iso: string): string {
  return new Date(iso).toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

function fmtIstTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("en-IN", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const STATUS_BADGE: Record<string, string> = {
  ASSIGNED: "bg-[#D4A843] text-[#000000]",
  ACKNOWLEDGED: "bg-[#3B82F6] text-white",
  ARRIVED_AT_ROOM: "bg-[#8B5CF6] text-white",
  COMPLETED: "bg-[#22C55E] text-white",
  CANCELLED: "bg-[#EF4444] text-white",
};

function fmtLocPart(prefix: string, val?: string): string {
  const clean = (val || "").trim();
  if (!clean) return `${prefix}: —`;
  return clean.toLowerCase().startsWith(prefix.toLowerCase()) ? clean : `${prefix}: ${clean}`;
}

export default function ConstableDashboardPage() {
  const { user } = useAuth();
  const [items, setItems] = useState<ConstableAssignment[]>([]);
  const [notifs, setNotifs] = useState<NotificationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [liveAlert, setLiveAlert] = useState<NotificationItem | null>(null);
  const [sosBusy, setSosBusy] = useState(false);
  const [sosMsg, setSosMsg] = useState("");
  const [tab, setTab] = useState<"active" | "completed" | "notifications">("active");

  async function triggerSos(assignmentId?: string) {
    const ok = window.confirm("Send an IMMEDIATE emergency escalation alert to all active Supervisors / Admins?");
    if (!ok) return;
    setSosBusy(true);
    setSosMsg("");
    setError("");
    try {
      const res = await apiFetch<{ notified_admins: number }>("/constable/emergency", {
        method: "POST",
        body: JSON.stringify({ assignment_id: assignmentId || null }),
      });
      setSosMsg(`Emergency escalation sent to ${res.notified_admins} supervisor(s).`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to send emergency alert.");
    } finally {
      setSosBusy(false);
    }
  }

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [list, notifList] = await Promise.all([
        apiFetch<ConstableAssignment[]>("/constable/assignments"),
        apiFetch<NotificationItem[]>("/notifications").catch(() => []),
      ]);
      setItems(list);
      setNotifs(notifList);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load your assignments.");
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll(false);
    const onNotif = (ev: Event) => {
      const custom = ev as CustomEvent<NotificationItem>;
      if (custom.detail) setLiveAlert(custom.detail);
      void loadAll(true);
    };
    const onVisibility = () => {
      if (!document.hidden) void loadAll(true);
    };
    window.addEventListener("p360:notification", onNotif);
    document.addEventListener("visibilitychange", onVisibility);
    const timer = setInterval(() => {
      if (!document.hidden) void loadAll(true);
    }, 15000);
    return () => {
      clearInterval(timer);
      window.removeEventListener("p360:notification", onNotif);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [loadAll]);

  async function advance(id: string, action: "acknowledge" | "arrive" | "complete") {
    setBusyId(id);
    setError("");
    try {
      await apiFetch(`/constable/assignments/${id}/${action}`, { method: "POST" });
      await loadAll(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update status.");
    } finally {
      setBusyId(null);
    }
  }

  async function markRead(id: string) {
    try {
      await apiFetch(`/notifications/${id}/read`, { method: "POST" });
      setNotifs((prev) => prev.map((n) => (n.id === id ? { ...n, is_read: true } : n)));
      window.dispatchEvent(new Event("p360:notifications-updated"));
    } catch {
      // ignore
    }
  }

  async function markAllRead() {
    try {
      await apiFetch("/notifications/read-all", { method: "POST" });
      setNotifs((prev) => prev.map((n) => ({ ...n, is_read: true })));
      window.dispatchEvent(new Event("p360:notifications-updated"));
    } catch {
      // ignore
    }
  }

  const activeItems = items.filter((a) => a.status !== "COMPLETED" && a.status !== "CANCELLED");
  const finishedItems = items.filter((a) => a.status === "COMPLETED" || a.status === "CANCELLED");
  const unreadCount = notifs.filter((n) => !n.is_read).length;

  const shownItems = tab === "active" ? activeItems : finishedItems;

  return (
    <div className="max-w-2xl mx-auto space-y-4 pb-8">
      {/* Constable Header Card */}
      <div className="p360-hero-gradient text-white rounded-2xl p-4 shadow-sm flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-white/10 border border-[#D4A843]/70 flex items-center justify-center shrink-0">
            <ShieldCheck className="w-5 h-5 text-[#E5B84B]" />
          </div>
          <div className="min-w-0">
            <div className="font-display text-[17px] font-bold truncate">
              {user?.full_name || "Constable"}
            </div>
            <div className="text-[11.5px] text-slate-300 font-mono truncate">
              {user?.badge_number || "CONSTABLE"} · {user?.email}
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            disabled={sosBusy}
            onClick={() => triggerSos(activeItems[0]?.id)}
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-gradient-to-r from-rose-600 to-red-700 hover:brightness-110 disabled:opacity-50 rounded-lg text-[12px] font-bold text-white shadow-sm"
            aria-label="Emergency Escalation"
          >
            <ShieldAlert className="w-4 h-4" />
            <span>{sosBusy ? "Sending…" : "SOS"}</span>
          </button>
          <button
            type="button"
            onClick={() => loadAll(true)}
            className="p-2 bg-white/10 hover:bg-white/20 rounded-lg text-white shrink-0"
            aria-label="Refresh"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {sosMsg && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-[13px] text-emerald-800 font-medium">
          {sosMsg}
        </div>
      )}

      {liveAlert && (
        <div className="p-3.5 rounded-xl bg-[#141619] text-white border-2 border-[#D4A843] shadow-lg space-y-1.5 animate-p360-enter">
          <div className="flex items-start justify-between gap-2">
            <span className="font-bold text-[13.5px] text-[#E5B84B] flex items-center gap-1.5">
              <Bell className="w-4 h-4 shrink-0" /> {liveAlert.title}
            </span>
            <button
              type="button"
              onClick={() => {
                void markRead(liveAlert.id);
                setLiveAlert(null);
              }}
              className="text-[11px] font-semibold text-white/75 underline shrink-0"
            >
              Dismiss
            </button>
          </div>
          <p className="text-[12.5px] text-white/90 leading-snug">{liveAlert.message}</p>
        </div>
      )}

      {/* Tabs: Active | History | Notifications */}
      <div className="grid grid-cols-3 gap-1.5 bg-white border border-[#E0E0DA] rounded-lg p-1.5 shadow-sm text-[12.5px] font-semibold">
        <button
          type="button"
          onClick={() => setTab("active")}
          className={`py-2 rounded text-center transition-colors ${
            tab === "active" ? "bg-[#0A0A0A] text-white" : "text-[#4C5D52] hover:bg-[#F5F5F3]"
          }`}
        >
          Active ({activeItems.length})
        </button>
        <button
          type="button"
          onClick={() => setTab("completed")}
          className={`py-2 rounded text-center transition-colors ${
            tab === "completed" ? "bg-[#0A0A0A] text-white" : "text-[#4C5D52] hover:bg-[#F5F5F3]"
          }`}
        >
          Done ({finishedItems.length})
        </button>
        <button
          type="button"
          onClick={() => setTab("notifications")}
          className={`py-2 rounded text-center transition-colors inline-flex items-center justify-center gap-1 ${
            tab === "notifications" ? "bg-[#0A0A0A] text-white" : "text-[#4C5D52] hover:bg-[#F5F5F3]"
          }`}
        >
          <Bell className="w-3.5 h-3.5" />
          <span>Alerts</span>
          {unreadCount > 0 && (
            <span className="px-1.5 py-0.2 text-[10px] rounded-full bg-[#C63838] text-white">
              {unreadCount}
            </span>
          )}
        </button>
      </div>

      {error && (
        <div className="p-3 rounded bg-[#FDF3F3] border border-[#EAC6C6] text-[13px] text-[#8A2424]">{error}</div>
      )}

      {/* Notifications Tab */}
      {tab === "notifications" ? (
        <div className="bg-white border border-[#E0E0DA] rounded-lg shadow-sm overflow-hidden">
          <div className="px-4 py-2.5 bg-[#F5F5F3] border-b border-[#E0E0DA] flex items-center justify-between">
            <span className="text-[13px] font-bold text-[#0A0A0A]">Notifications ({unreadCount} unread)</span>
            {unreadCount > 0 && (
              <button
                type="button"
                onClick={markAllRead}
                className="text-[12px] font-semibold text-[#0A0A0A] hover:underline inline-flex items-center gap-1"
              >
                <CheckCheck className="w-3.5 h-3.5" /> Mark all read
              </button>
            )}
          </div>
          {notifs.length === 0 ? (
            <div className="p-8 text-center text-[13px] text-[#525252]">No notifications yet.</div>
          ) : (
            <div className="divide-y divide-[#ECE9DC]">
              {notifs.map((n) => (
                <div key={n.id} className={`p-3.5 text-[13px] ${n.is_read ? "bg-white" : "bg-[#F5F5F3]"}`}>
                  <div className="flex items-start justify-between gap-2">
                    <div className="font-bold text-[#0A0A0A]">{n.title}</div>
                    {!n.is_read && (
                      <button
                        type="button"
                        onClick={() => markRead(n.id)}
                        className="text-[11.5px] font-semibold text-[#0A0A0A] underline shrink-0"
                      >
                        Mark read
                      </button>
                    )}
                  </div>
                  <p className="text-[#24372B] mt-1">{n.message}</p>
                  <div className="text-[11px] text-[#737373] mt-1">
                    {fmtIstDate(n.created_at)} · {fmtIstTime(n.created_at)} IST
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : loading ? (
        <div className="p-8 text-center text-[13px] text-[#525252]">Loading assignments…</div>
      ) : shownItems.length === 0 ? (
        <div className="bg-white border border-[#E0E0DA] rounded-lg p-8 text-center text-[13.5px] text-[#525252]">
          {tab === "active" ? "You have no active visit assignments right now." : "No completed or cancelled assignments yet."}
        </div>
      ) : (
        <div className="space-y-4">
          {shownItems.map((a) => {
            const isBusy = busyId === a.id;
            return (
              <div
                key={a.id}
                className="bg-white border border-[#E0E0DA] rounded-lg shadow-sm overflow-hidden"
              >
                {/* Assignment Top Bar */}
                <div className="px-4 py-2.5 bg-[#0A0A0A] text-white flex items-center justify-between">
                  <span className="font-mono text-[12.5px] font-bold">{a.assignment_code}</span>
                  <span className={`px-2.5 py-0.5 rounded text-[11px] font-bold ${STATUS_BADGE[a.status] || "bg-gray-200 text-black"}`}>
                    {a.status}
                  </span>
                </div>

                <div className="p-4 space-y-3.5">
                  {/* Prisoner / Criminal Details */}
                  <div className="flex items-start gap-3.5">
                    {a.prisoner_photo_url ? (
                      <img
                        src={a.prisoner_photo_url}
                        alt={a.prisoner_name}
                        className="w-20 h-24 object-cover rounded border border-[#D4D0C2] shrink-0"
                      />
                    ) : (
                      <div className="w-20 h-24 rounded border border-[#D4D0C2] bg-[#EFF2EC] flex flex-col items-center justify-center text-[#0A0A0A] shrink-0">
                        <User className="w-8 h-8" />
                        <span className="text-[10px] font-mono mt-1">{a.prisoner_code}</span>
                      </div>
                    )}

                    <div className="min-w-0 space-y-1 text-[13px]">
                      <div className="font-bold text-[16.5px] text-[#0A0A0A]">{a.prisoner_name}</div>
                      <div className="font-mono text-[12px] text-[#4C5D52]">
                        Prisoner ID: <strong>{a.prisoner_code}</strong>
                      </div>
                      <div className="text-[#24372B]">
                        Age: <strong>{a.prisoner_age ?? "—"}</strong> · Gender: <strong>{a.prisoner_gender || "—"}</strong>
                      </div>
                      <div className="text-[#0A0A0A] font-semibold">
                        {fmtLocPart("Block", a.prisoner_block)} · {fmtLocPart("Cell", a.prisoner_cell)}
                      </div>
                    </div>
                  </div>

                  {/* Prisoner / Case Explanation Notes */}
                  {a.prisoner_notes && (
                    <div className="p-2.5 rounded bg-[#F5F5F3] border border-[#E5E5E0] text-[12.5px] text-[#24372B] flex items-start gap-2">
                      <FileText className="w-4 h-4 text-[#9A5B13] shrink-0 mt-0.5" />
                      <div>
                        <span className="font-semibold">Notes / Details: </span>
                        {a.prisoner_notes}
                      </div>
                    </div>
                  )}

                  {/* Visitor Information */}
                  <div className="p-3 rounded bg-[#F6FAFD] border border-[#D4E2EE] text-[12.5px] space-y-1">
                    <div className="font-bold text-[#1F5C8B] flex items-center gap-1.5">
                      <UserCheck className="w-4 h-4" /> Visitor Details
                    </div>
                    <div className="text-[#0A0A0A]">
                      <strong>{a.visitor_name}</strong> ({a.visitor_relationship || "Visitor"} · {a.visitor_code})
                    </div>
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-[#46596B]">
                      {a.visitor_phone && (
                        <span className="inline-flex items-center gap-1">
                          <Phone className="w-3.5 h-3.5" /> {a.visitor_phone}
                        </span>
                      )}
                      {a.visitor_id_proof_type && (
                        <span>
                          {a.visitor_id_proof_type}: {a.visitor_id_proof_number}
                        </span>
                      )}
                    </div>
                    {a.visit_purpose && (
                      <div className="pt-1 text-[#0A0A0A]">
                        <span className="font-semibold">Purpose: </span>
                        {a.visit_purpose}
                      </div>
                    )}
                  </div>

                  {/* Room & Time */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 border-t border-[#ECE9DC] text-[13px]">
                    <div className="flex items-center gap-1.5 text-[#0A0A0A] font-semibold">
                      <MapPin className="w-4 h-4 shrink-0" />
                      <span>Room {a.room_number} ({a.room_location})</span>
                    </div>
                    <div className="flex items-center gap-1.5 text-[#24372B] tabular-nums">
                      <Clock className="w-4 h-4 shrink-0 text-[#525252]" />
                      <span>{fmtIstDate(a.start_time)} · {fmtIstTime(a.start_time)} – {fmtIstTime(a.end_time)} IST</span>
                    </div>
                  </div>

                  {/* Single Valid Next Action Button */}
                  {a.status === "ASSIGNED" && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => advance(a.id, "acknowledge")}
                      className="w-full py-3 bg-[#1F5C8B] hover:bg-[#17486D] disabled:opacity-50 text-white font-bold text-[14px] rounded-md"
                    >
                      {isBusy ? "Updating…" : "Acknowledge"}
                    </button>
                  )}
                  {a.status === "ACKNOWLEDGED" && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => advance(a.id, "arrive")}
                      className="w-full py-3 bg-[#9A5B13] hover:bg-[#7A470E] disabled:opacity-50 text-white font-bold text-[14px] rounded-md"
                    >
                      {isBusy ? "Updating…" : "Arrived at Room"}
                    </button>
                  )}
                  {a.status === "ARRIVED_AT_ROOM" && (
                    <button
                      type="button"
                      disabled={isBusy}
                      onClick={() => advance(a.id, "complete")}
                      className="w-full py-3 bg-[#246A3D] hover:bg-[#1B522F] disabled:opacity-50 text-white font-bold text-[14px] rounded-md inline-flex items-center justify-center gap-2"
                    >
                      <CheckCircle2 className="w-4 h-4" />
                      <span>{isBusy ? "Updating…" : "Complete"}</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
