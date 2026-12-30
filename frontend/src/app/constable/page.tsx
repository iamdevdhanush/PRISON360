"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  Bell,
  Building2,
  CalendarClock,
  CheckCheck,
  CheckCircle2,
  Clock,
  FileText,
  History,
  MapPin,
  Phone,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  User,
  UserCheck,
  Volume2,
  VolumeX,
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
  visitor_checked_in_at?: string | null;
}

interface NotificationItem {
  id: string;
  assignment_id?: string | null;
  title: string;
  message: string;
  is_read: boolean;
  created_at: string;
}

interface ShiftWindow {
  id: string;
  start_time: string;
  end_time: string;
}

interface ConstableProfile {
  constable_code: string;
  full_name: string;
  badge_number: string;
  phone: string;
  email: string;
  is_active: boolean;
  duty_status: string;
  current_shift: ShiftWindow | null;
  next_shift: ShiftWindow | null;
}

interface TodayStats {
  date_ist: string;
  total_today: number;
  pending_ack: number;
  in_escort: number;
  completed_today: number;
  cancelled_today: number;
  unread_notifications: number;
}

interface TodayLogItem {
  id: string;
  assignment_code: string;
  prisoner_code: string;
  prisoner_name: string;
  prisoner_block: string;
  prisoner_cell: string;
  visitor_name: string;
  visitor_relationship: string;
  room_number: string;
  room_location: string;
  status: string;
  visit_purpose: string;
  start_time: string;
  end_time: string;
  visitor_checked_in_at: string | null;
  acknowledged_at: string | null;
  arrived_at: string | null;
  completed_at: string | null;
  updated_at: string;
}

interface BoothRoomStatus {
  room_id: string;
  room_number: string;
  location: string;
  booth_status: "FREE" | "ASSIGNED" | "IN_USE";
  assignment_code: string | null;
  assignment_status: string | null;
  prisoner_name: string | null;
  prisoner_code: string | null;
  constable_name: string | null;
  start_time: string | null;
  end_time: string | null;
  visitor_checked_in_at: string | null;
}

interface ConstableWorkspace {
  profile: ConstableProfile;
  today_stats: TodayStats;
  assignments: ConstableAssignment[];
  today_log: TodayLogItem[];
  booth_rooms: BoothRoomStatus[];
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
  ASSIGNED: "bg-[#FFFAEB] text-[#B54708] border border-[#FEDF89]",
  ACKNOWLEDGED: "bg-[#EFF6FF] text-[#1D4ED8] border border-[#BFDBFE]",
  ARRIVED_AT_ROOM: "bg-[#F5F3FF] text-[#6D28D9] border border-[#DDD6FE]",
  COMPLETED: "bg-[#ECFDF5] text-[#059669] border border-[#A7F3D0]",
  CANCELLED: "bg-[#FEF2F2] text-[#DC2626] border border-[#FECACA]",
};

const DUTY_BADGE: Record<string, { label: string; cls: string }> = {
  ESCORTING: { label: "In Escort", cls: "bg-[#EFF6FF] text-[#1D4ED8] border-[#93C5FD]" },
  PENDING_ACK: { label: "Pending Ack", cls: "bg-[#FFFAEB] text-[#B54708] border-[#FEDF89]" },
  ON_SHIFT: { label: "On Shift · Ready", cls: "bg-[#ECFDF5] text-[#059669] border-[#A7F3D0]" },
  OFF_DUTY: { label: "Off Shift", cls: "bg-white/15 text-slate-200 border-white/25" },
};

function fmtLocPart(prefix: string, val?: string): string {
  const clean = (val || "").trim();
  if (!clean) return `${prefix}: —`;
  return clean.toLowerCase().startsWith(prefix.toLowerCase()) ? clean : `${prefix}: ${clean}`;
}

function playLocalChime() {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.setValueAtTime(784, ctx.currentTime);
    osc.frequency.setValueAtTime(1046, ctx.currentTime + 0.12);
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.36);
  } catch {
    // ignore browser autoplay restrictions before first tap
  }
}

export default function ConstableDashboardPage() {
  const { user } = useAuth();
  const [workspace, setWorkspace] = useState<ConstableWorkspace | null>(null);
  const [notifs, setNotifs] = useState<NotificationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [sosBusy, setSosBusy] = useState(false);
  const [sosMsg, setSosMsg] = useState("");
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [tab, setTab] = useState<"active" | "today_log" | "notifications" | "facility">("active");
  const [logFilter, setLogFilter] = useState<"ALL" | "COMPLETED" | "CANCELLED">("ALL");
  const [notifFilter, setNotifFilter] = useState<"ALL" | "UNREAD">("ALL");
  const seenNotifIdsRef = useRef<Set<string>>(new Set());
  const soundRef = useRef(true);

  useEffect(() => {
    soundRef.current = soundEnabled;
  }, [soundEnabled]);

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [ws, notifList] = await Promise.all([
        apiFetch<ConstableWorkspace>("/constable/workspace"),
        apiFetch<NotificationItem[]>("/notifications").catch(() => []),
      ]);
      setWorkspace(ws);
      setNotifs(Array.isArray(notifList) ? notifList : []);
      for (const n of notifList || []) {
        seenNotifIdsRef.current.add(n.id);
      }
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load constable workspace.");
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll(false);
    const onNotif = (ev: Event) => {
      const custom = ev as CustomEvent<NotificationItem>;
      const incoming = custom.detail;
      if (incoming && !seenNotifIdsRef.current.has(incoming.id)) {
        seenNotifIdsRef.current.add(incoming.id);
        setNotifs((prev) => [incoming, ...prev.filter((n) => n.id !== incoming.id)]);
        if (soundRef.current) playLocalChime();
      }
      void loadAll(true);
    };
    const onVisibility = () => {
      if (!document.hidden) void loadAll(true);
    };
    window.addEventListener("p360:notification", onNotif);
    document.addEventListener("visibilitychange", onVisibility);
    const timer = setInterval(() => {
      if (!document.hidden) void loadAll(true);
    }, 12000);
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
      setError(err instanceof Error ? err.message : "Failed to update assignment status.");
    } finally {
      setBusyId(null);
    }
  }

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

  const profile = workspace?.profile;
  const stats = workspace?.today_stats;
  const items = workspace?.assignments || [];
  const todayLog = workspace?.today_log || [];
  const boothRooms = workspace?.booth_rooms || [];

  const activeItems = items.filter((a) => a.status !== "COMPLETED" && a.status !== "CANCELLED");
  const unreadNotifs = notifs.filter((n) => !n.is_read);
  const unreadCount = unreadNotifs.length;
  const shownNotifs = notifFilter === "UNREAD" ? unreadNotifs : notifs;
  const filteredTodayLog = todayLog.filter((row) => (logFilter === "ALL" ? true : row.status === logFilter));
  const dutyMeta = DUTY_BADGE[profile?.duty_status || "OFF_DUTY"] || DUTY_BADGE.OFF_DUTY;

  // Show up to 3 most recent notifications aligned cleanly at the top when unread alerts exist
  const topLocalPushCards = (unreadCount > 0 ? unreadNotifs : notifs).slice(0, 3);

  return (
    <div className="max-w-5xl mx-auto space-y-5 pb-10">
      {/* 1. Constable Details & Shift Banner */}
      <section className="p360-hero-gradient text-white rounded-2xl p-4 sm:p-5 shadow-sm space-y-3">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-11 h-11 rounded-xl bg-white/10 border border-[#3B82F6]/70 flex items-center justify-center shrink-0">
              <ShieldCheck className="w-6 h-6 text-[#93C5FD]" />
            </div>
            <div className="min-w-0 space-y-1">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="font-display text-[19px] sm:text-[21px] font-bold leading-tight truncate">
                  {profile?.full_name || user?.full_name || "Constable"}
                </h1>
                <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-bold border ${dutyMeta.cls}`}>
                  {dutyMeta.label}
                </span>
              </div>
              <div className="text-[12px] text-slate-300 font-mono flex flex-wrap items-center gap-x-3 gap-y-0.5">
                <span>Badge: <strong className="text-white">{profile?.badge_number || user?.badge_number || "CONSTABLE"}</strong></span>
                <span>Code: <strong className="text-white">{profile?.constable_code || "—"}</strong></span>
                {profile?.phone && (
                  <span className="inline-flex items-center gap-1">
                    <Phone className="w-3 h-3 text-[#93C5FD]" /> {profile.phone}
                  </span>
                )}
                <span className="truncate">{profile?.email || user?.email}</span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setSoundEnabled((v) => !v)}
              className="px-2.5 py-2 bg-white/10 hover:bg-white/20 rounded-lg text-[11.5px] font-semibold text-white inline-flex items-center gap-1.5 cursor-pointer"
              title="Toggle local notification sound"
            >
              {soundEnabled ? <Volume2 className="w-3.5 h-3.5 text-[#93C5FD]" /> : <VolumeX className="w-3.5 h-3.5 text-slate-400" />}
              <span className="hidden sm:inline">{soundEnabled ? "Chime On" : "Muted"}</span>
            </button>
            <button
              type="button"
              disabled={sosBusy}
              onClick={() => triggerSos(activeItems[0]?.id)}
              className="inline-flex items-center gap-1.5 px-3 py-2 bg-gradient-to-r from-rose-600 to-red-700 hover:brightness-110 disabled:opacity-50 rounded-lg text-[12px] font-bold text-white shadow-sm cursor-pointer"
              aria-label="Emergency Escalation"
            >
              <ShieldAlert className="w-4 h-4" />
              <span>{sosBusy ? "Sending…" : "SOS"}</span>
            </button>
            <button
              type="button"
              onClick={() => loadAll(true)}
              className="p-2 bg-white/10 hover:bg-white/20 rounded-lg text-white cursor-pointer"
              aria-label="Refresh workspace"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Active / Next Shift Pill Strip */}
        <div className="pt-2.5 border-t border-white/10 flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-slate-300">
          <div className="inline-flex items-center gap-1.5">
            <CalendarClock className="w-3.5 h-3.5 text-[#93C5FD]" />
            {profile?.current_shift ? (
              <span>
                Active Shift:{" "}
                <strong className="text-white">
                  {fmtIstTime(profile.current_shift.start_time)} – {fmtIstTime(profile.current_shift.end_time)} IST
                </strong>
              </span>
            ) : profile?.next_shift ? (
              <span>
                Next Shift:{" "}
                <strong className="text-white">
                  {fmtIstDate(profile.next_shift.start_time)} · {fmtIstTime(profile.next_shift.start_time)} – {fmtIstTime(profile.next_shift.end_time)} IST
                </strong>
              </span>
            ) : (
              <span>No active shift window scheduled right now</span>
            )}
          </div>
          {stats?.date_ist && (
            <span className="font-mono text-[11px] text-slate-400">Shift Date: {stats.date_ist} (IST)</span>
          )}
        </div>
      </section>

      {sosMsg && (
        <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-[13px] text-emerald-800 font-medium">
          {sosMsg}
        </div>
      )}

      {error && (
        <div className="p-3 rounded-xl bg-[#FEF2F2] border border-[#FECACA] text-[13px] text-[#DC2626]">
          {error}
        </div>
      )}

      {/* 2. Today's Stored Duty Counters */}
      <section className="bg-white border border-[#D6D3CB] rounded-xl overflow-hidden grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[#D6D3CB]">
        <button
          type="button"
          onClick={() => setTab("active")}
          className="px-4 py-3.5 text-left hover:bg-[#F7F5F0] transition cursor-pointer"
        >
          <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#757068]">Pending Ack</div>
          <div className={`font-display text-[26px] font-bold tabular-nums mt-1 leading-none ${(stats?.pending_ack || 0) > 0 ? "text-[#B54708]" : "text-[#111111]"}`}>
            {stats?.pending_ack ?? activeItems.filter((a) => a.status === "ASSIGNED").length}
          </div>
          <div className="text-[11px] text-[#757068] mt-1">Awaiting receipt</div>
        </button>

        <button
          type="button"
          onClick={() => setTab("active")}
          className="px-4 py-3.5 text-left hover:bg-[#F7F5F0] transition cursor-pointer"
        >
          <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#757068]">In Escort</div>
          <div className="font-display text-[26px] font-bold tabular-nums mt-1 leading-none text-[#1D4ED8]">
            {stats?.in_escort ?? activeItems.filter((a) => a.status === "ACKNOWLEDGED" || a.status === "ARRIVED_AT_ROOM").length}
          </div>
          <div className="text-[11px] text-[#757068] mt-1">Active today</div>
        </button>

        <button
          type="button"
          onClick={() => setTab("today_log")}
          className="px-4 py-3.5 text-left hover:bg-[#F7F5F0] transition cursor-pointer"
        >
          <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#757068]">Completed Today</div>
          <div className="font-display text-[26px] font-bold tabular-nums mt-1 leading-none text-[#059669]">
            {stats?.completed_today ?? 0}
          </div>
          <div className="text-[11px] text-[#757068] mt-1">Stored in duty log</div>
        </button>

        <button
          type="button"
          onClick={() => setTab("notifications")}
          className="px-4 py-3.5 text-left hover:bg-[#F7F5F0] transition cursor-pointer"
        >
          <div className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[#757068]">Local Push Inbox</div>
          <div className={`font-display text-[26px] font-bold tabular-nums mt-1 leading-none ${unreadCount > 0 ? "text-[#C83E2B]" : "text-[#111111]"}`}>
            {unreadCount}
          </div>
          <div className="text-[11px] text-[#757068] mt-1">{notifs.length} total alerts</div>
        </button>
      </section>

      {/* 3. Aligned Local In-App Push Notifications Strip (Managed Locally, Updates Live) */}
      {topLocalPushCards.length > 0 && (
        <section className="bg-white border border-[#D6D3CB] rounded-xl p-4 space-y-3">
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2">
              <Bell className={`w-4 h-4 ${unreadCount > 0 ? "text-[#C83E2B]" : "text-[#1D4ED8]"}`} />
              <h2 className="text-[13.5px] font-bold text-[#111111]">
                Admin Push Notifications {unreadCount > 0 ? `(${unreadCount} unread)` : "(Latest)"}
              </h2>
            </div>
            <div className="flex items-center gap-3 text-[12px]">
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={markAllRead}
                  className="font-semibold text-[#1D4ED8] hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <CheckCheck className="w-3.5 h-3.5" /> Mark all read
                </button>
              )}
              <button
                type="button"
                onClick={() => setTab("notifications")}
                className="font-semibold text-[#4A4742] hover:text-[#111111] underline cursor-pointer"
              >
                View all ({notifs.length})
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {topLocalPushCards.map((n) => (
              <div
                key={n.id}
                className={`rounded-lg border p-3 flex flex-col justify-between gap-2 transition ${
                  n.is_read
                    ? "bg-[#FAF9F5] border-[#E6E2DA]"
                    : "bg-[#EFF6FF] border-[#93C5FD] shadow-sm"
                }`}
              >
                <div className="space-y-1">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {!n.is_read && <span className="w-2 h-2 rounded-full bg-[#1D4ED8] shrink-0" />}
                      <span className="font-bold text-[12.5px] text-[#111111] truncate">{n.title}</span>
                    </div>
                    <span className="text-[10.5px] font-mono text-[#757068] shrink-0">
                      {fmtIstTime(n.created_at)}
                    </span>
                  </div>
                  <p className="text-[12px] text-[#33312E] leading-snug line-clamp-3">{n.message}</p>
                </div>

                <div className="flex items-center justify-between gap-2 pt-1.5 border-t border-black/5 text-[11px]">
                  <span className="text-[#757068] font-mono">{fmtIstDate(n.created_at)}</span>
                  <div className="flex items-center gap-2">
                    {n.assignment_id && (
                      <button
                        type="button"
                        onClick={() => setTab("active")}
                        className="font-semibold text-[#1D4ED8] hover:underline cursor-pointer"
                      >
                        Open Duty
                      </button>
                    )}
                    {!n.is_read && (
                      <button
                        type="button"
                        onClick={() => void markRead(n.id)}
                        className="font-semibold text-[#111111] underline cursor-pointer"
                      >
                        Mark read
                      </button>
                    )}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* 4. Warder Navigation Tabs (No Forms) */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 bg-white border border-[#D6D3CB] rounded-xl p-1.5 text-[12.5px] font-semibold">
        <button
          type="button"
          onClick={() => setTab("active")}
          className={`py-2 px-3 rounded-lg text-center transition cursor-pointer ${
            tab === "active" ? "bg-[#111111] text-white" : "text-[#4A4742] hover:bg-[#F7F5F0]"
          }`}
        >
          Active Escorts ({activeItems.length})
        </button>
        <button
          type="button"
          onClick={() => setTab("today_log")}
          className={`py-2 px-3 rounded-lg text-center transition inline-flex items-center justify-center gap-1.5 cursor-pointer ${
            tab === "today_log" ? "bg-[#111111] text-white" : "text-[#4A4742] hover:bg-[#F7F5F0]"
          }`}
        >
          <History className="w-3.5 h-3.5" />
          <span>Today&apos;s Log ({todayLog.length})</span>
        </button>
        <button
          type="button"
          onClick={() => setTab("notifications")}
          className={`py-2 px-3 rounded-lg text-center transition inline-flex items-center justify-center gap-1.5 cursor-pointer ${
            tab === "notifications" ? "bg-[#111111] text-white" : "text-[#4A4742] hover:bg-[#F7F5F0]"
          }`}
        >
          <Bell className="w-3.5 h-3.5" />
          <span>Notifications</span>
          {unreadCount > 0 && (
            <span className="px-1.5 py-0.2 text-[10px] rounded-full bg-[#C83E2B] text-white">{unreadCount}</span>
          )}
        </button>
        <button
          type="button"
          onClick={() => setTab("facility")}
          className={`py-2 px-3 rounded-lg text-center transition inline-flex items-center justify-center gap-1.5 cursor-pointer ${
            tab === "facility" ? "bg-[#111111] text-white" : "text-[#4A4742] hover:bg-[#F7F5F0]"
          }`}
        >
          <Building2 className="w-3.5 h-3.5" />
          <span>Visit Booths ({boothRooms.length})</span>
        </button>
      </div>

      {/* TAB A: ACTIVE ESCORTS */}
      {tab === "active" && (
        loading ? (
          <div className="bg-white border border-[#D6D3CB] rounded-xl p-10 text-center text-[13px] text-[#757068]">
            Loading assignments…
          </div>
        ) : activeItems.length === 0 ? (
          <div className="bg-white border border-[#D6D3CB] rounded-xl p-10 text-center text-[13.5px] text-[#757068]">
            You have no active visit assignments right now. New bookings from Super Admin appear here immediately.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {activeItems.map((a) => {
              const isBusy = busyId === a.id;
              return (
                <div
                  key={a.id}
                  className="bg-white border border-[#D6D3CB] rounded-xl shadow-sm overflow-hidden flex flex-col justify-between"
                >
                  <div>
                    <div className="px-4 py-2.5 bg-[#111111] text-white flex items-center justify-between gap-2">
                      <span className="font-mono text-[12.5px] font-bold">{a.assignment_code}</span>
                      <div className="flex items-center gap-1.5">
                        {a.visitor_checked_in_at && (
                          <span className="px-2 py-0.5 rounded bg-[#ECFDF5] text-[#059669] text-[10px] font-bold">
                            Visitor at Gate
                          </span>
                        )}
                        <span className={`px-2 py-0.5 rounded text-[11px] font-bold ${STATUS_BADGE[a.status] || "bg-gray-200 text-black"}`}>
                          {a.status}
                        </span>
                      </div>
                    </div>

                    <div className="p-4 space-y-3">
                      <div className="flex items-start gap-3">
                        {a.prisoner_photo_url ? (
                          <img
                            src={a.prisoner_photo_url}
                            alt={a.prisoner_name}
                            className="w-16 h-20 object-cover rounded-lg border border-[#D6D3CB] shrink-0"
                          />
                        ) : (
                          <div className="w-16 h-20 rounded-lg border border-[#D6D3CB] bg-[#F7F5F0] flex flex-col items-center justify-center text-[#111111] shrink-0">
                            <User className="w-6 h-6" />
                            <span className="text-[10px] font-mono mt-1">{a.prisoner_code}</span>
                          </div>
                        )}
                        <div className="min-w-0 space-y-0.5 text-[12.5px]">
                          <div className="font-bold text-[15.5px] text-[#111111] truncate">{a.prisoner_name}</div>
                          <div className="font-mono text-[11.5px] text-[#4A4742]">
                            ID: <strong>{a.prisoner_code}</strong> · Age {a.prisoner_age ?? "—"} · {a.prisoner_gender || "—"}
                          </div>
                          <div className="text-[#111111] font-semibold">
                            {fmtLocPart("Block", a.prisoner_block)} · {fmtLocPart("Cell", a.prisoner_cell)}
                          </div>
                        </div>
                      </div>

                      {a.prisoner_notes && (
                        <div className="p-2.5 rounded-lg bg-[#FAF9F5] border border-[#E6E2DA] text-[12px] text-[#33312E] flex items-start gap-2">
                          <FileText className="w-4 h-4 text-[#B54708] shrink-0 mt-0.5" />
                          <span>{a.prisoner_notes}</span>
                        </div>
                      )}

                      <div className="p-3 rounded-lg bg-[#F6FAFD] border border-[#D4E2EE] text-[12px] space-y-1">
                        <div className="font-bold text-[#1D4ED8] flex items-center gap-1.5">
                          <UserCheck className="w-3.5 h-3.5" /> Visitor Details
                        </div>
                        <div className="text-[#111111]">
                          <strong>{a.visitor_name}</strong> ({a.visitor_relationship || "Visitor"} · {a.visitor_code})
                        </div>
                        <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[#4A4742]">
                          {a.visitor_phone && (
                            <span className="inline-flex items-center gap-1">
                              <Phone className="w-3 h-3" /> {a.visitor_phone}
                            </span>
                          )}
                          {a.visitor_id_proof_type && (
                            <span>
                              {a.visitor_id_proof_type}: {a.visitor_id_proof_number}
                            </span>
                          )}
                        </div>
                        {a.visit_purpose && (
                          <div className="pt-0.5 text-[#111111]">
                            <span className="font-semibold">Purpose: </span>
                            {a.visit_purpose}
                          </div>
                        )}
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 pt-2 border-t border-[#EAE7E0] text-[12px]">
                        <div className="flex items-center gap-1.5 text-[#111111] font-semibold">
                          <MapPin className="w-3.5 h-3.5 shrink-0 text-[#1D4ED8]" />
                          <span>Room {a.room_number} ({a.room_location})</span>
                        </div>
                        <div className="flex items-center gap-1.5 text-[#4A4742] tabular-nums">
                          <Clock className="w-3.5 h-3.5 shrink-0" />
                          <span>{fmtIstDate(a.start_time)} · {fmtIstTime(a.start_time)} – {fmtIstTime(a.end_time)}</span>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="px-4 pb-4">
                    {a.status === "ASSIGNED" && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => advance(a.id, "acknowledge")}
                        className="w-full py-2.5 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:opacity-50 text-white font-bold text-[13.5px] rounded-lg cursor-pointer"
                      >
                        {isBusy ? "Updating…" : "Acknowledge Assignment"}
                      </button>
                    )}
                    {a.status === "ACKNOWLEDGED" && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => advance(a.id, "arrive")}
                        className="w-full py-2.5 bg-[#B54708] hover:bg-[#93370D] disabled:opacity-50 text-white font-bold text-[13.5px] rounded-lg cursor-pointer"
                      >
                        {isBusy ? "Updating…" : "Mark Arrived at Room"}
                      </button>
                    )}
                    {a.status === "ARRIVED_AT_ROOM" && (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => advance(a.id, "complete")}
                        className="w-full py-2.5 bg-[#059669] hover:bg-[#047857] disabled:opacity-50 text-white font-bold text-[13.5px] rounded-lg inline-flex items-center justify-center gap-2 cursor-pointer"
                      >
                        <CheckCircle2 className="w-4 h-4" />
                        <span>{isBusy ? "Updating…" : "Complete Escort"}</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )
      )}

      {/* TAB B: TODAY'S DUTY LOG (STORED IN POSTGRESQL) */}
      {tab === "today_log" && (
        <section className="bg-white border border-[#D6D3CB] rounded-xl overflow-hidden">
          <div className="px-4 py-3 bg-[#FAF9F5] border-b border-[#D6D3CB] flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-[14px] font-bold text-[#111111]">
                Today&apos;s Stored Duty Log ({filteredTodayLog.length})
              </h2>
              <p className="text-[11.5px] text-[#757068]">
                All escorts handled today ({stats?.date_ist || "IST"}) with saved acknowledgement and completion timestamps.
              </p>
            </div>
            <div className="inline-flex bg-[#EAE7E0] p-0.5 rounded-lg text-[11.5px] font-semibold">
              {(["ALL", "COMPLETED", "CANCELLED"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setLogFilter(f)}
                  className={`px-2.5 py-1 rounded-md cursor-pointer ${
                    logFilter === f ? "bg-white text-[#111111] shadow-sm" : "text-[#4A4742]"
                  }`}
                >
                  {f === "ALL" ? "All Today" : f === "COMPLETED" ? "Completed" : "Cancelled"}
                </button>
              ))}
            </div>
          </div>

          {filteredTodayLog.length === 0 ? (
            <div className="p-10 text-center text-[13px] text-[#757068]">
              No stored duty records match this filter today.
            </div>
          ) : (
            <div className="divide-y divide-[#EAE7E0]">
              {filteredTodayLog.map((row) => (
                <div key={row.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono text-[12px] font-bold text-[#111111]">{row.assignment_code}</span>
                      <span className={`px-2 py-0.5 rounded text-[10.5px] font-bold ${STATUS_BADGE[row.status] || "bg-gray-200"}`}>
                        {row.status}
                      </span>
                      <span className="text-[11.5px] font-mono text-[#757068]">Room {row.room_number}</span>
                    </div>
                    <div className="text-[13px] text-[#111111]">
                      <strong>{row.prisoner_name}</strong> ({row.prisoner_code}) ↔ <strong>{row.visitor_name}</strong> ({row.visitor_relationship || "Visitor"})
                    </div>
                    {row.visit_purpose && (
                      <div className="text-[12px] text-[#4A4742]">Purpose: {row.visit_purpose}</div>
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px] font-mono text-[#4A4742] shrink-0">
                    <div className="px-2.5 py-1.5 rounded bg-[#F7F5F0] border border-[#E6E2DA]">
                      <div className="text-[#757068]">Slot</div>
                      <div className="font-semibold text-[#111111]">{fmtIstTime(row.start_time)}–{fmtIstTime(row.end_time)}</div>
                    </div>
                    <div className="px-2.5 py-1.5 rounded bg-[#F7F5F0] border border-[#E6E2DA]">
                      <div className="text-[#757068]">Acknowledged</div>
                      <div className="font-semibold text-[#111111]">{row.acknowledged_at ? fmtIstTime(row.acknowledged_at) : "—"}</div>
                    </div>
                    <div className="px-2.5 py-1.5 rounded bg-[#F7F5F0] border border-[#E6E2DA]">
                      <div className="text-[#757068]">Completed</div>
                      <div className="font-semibold text-[#059669]">{row.completed_at ? fmtIstTime(row.completed_at) : "—"}</div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* TAB C: ALIGNED PUSH NOTIFICATIONS ARCHIVE */}
      {tab === "notifications" && (
        <section className="bg-white border border-[#D6D3CB] rounded-xl overflow-hidden">
          <div className="px-4 py-3 bg-[#FAF9F5] border-b border-[#D6D3CB] flex flex-wrap items-center justify-between gap-2">
            <span className="text-[13.5px] font-bold text-[#111111]">
              Push Notifications ({unreadCount} unread · {notifs.length} total)
            </span>
            <div className="flex items-center gap-2">
              <div className="inline-flex bg-[#EAE7E0] p-0.5 rounded-lg text-[11.5px] font-semibold">
                <button
                  type="button"
                  onClick={() => setNotifFilter("ALL")}
                  className={`px-2.5 py-1 rounded-md cursor-pointer ${
                    notifFilter === "ALL" ? "bg-white text-[#111111] shadow-sm" : "text-[#4A4742]"
                  }`}
                >
                  All
                </button>
                <button
                  type="button"
                  onClick={() => setNotifFilter("UNREAD")}
                  className={`px-2.5 py-1 rounded-md cursor-pointer ${
                    notifFilter === "UNREAD" ? "bg-white text-[#111111] shadow-sm" : "text-[#4A4742]"
                  }`}
                >
                  Unread ({unreadCount})
                </button>
              </div>
              {unreadCount > 0 && (
                <button
                  type="button"
                  onClick={markAllRead}
                  className="text-[12px] font-semibold text-[#1D4ED8] hover:underline inline-flex items-center gap-1 cursor-pointer"
                >
                  <CheckCheck className="w-3.5 h-3.5" /> Mark all read
                </button>
              )}
            </div>
          </div>

          {shownNotifs.length === 0 ? (
            <div className="p-10 text-center text-[13px] text-[#757068]">No notifications in this view.</div>
          ) : (
            <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {shownNotifs.map((n) => (
                <div
                  key={n.id}
                  className={`rounded-xl border p-3.5 flex flex-col justify-between gap-2.5 ${
                    n.is_read ? "bg-white border-[#E6E2DA]" : "bg-[#EFF6FF] border-[#93C5FD] shadow-sm"
                  }`}
                >
                  <div className="space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <span className="font-bold text-[13px] text-[#111111]">{n.title}</span>
                      {!n.is_read && (
                        <span className="px-1.5 py-0.5 rounded bg-[#1D4ED8] text-white text-[9.5px] font-bold shrink-0">
                          NEW
                        </span>
                      )}
                    </div>
                    <p className="text-[12.5px] text-[#33312E] leading-relaxed">{n.message}</p>
                  </div>

                  <div className="pt-2 border-t border-black/5 flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-[#757068] font-mono">
                      {fmtIstDate(n.created_at)} · {fmtIstTime(n.created_at)} IST
                    </span>
                    {!n.is_read && (
                      <button
                        type="button"
                        onClick={() => void markRead(n.id)}
                        className="font-semibold text-[#111111] underline cursor-pointer"
                      >
                        Mark read
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* TAB D: WARDER-SIDE PRISON BOOTH & FACILITY STATUS */}
      {tab === "facility" && (
        <section className="space-y-4">
          <div className="bg-white border border-[#D6D3CB] rounded-xl p-4 space-y-3">
            <div>
              <h2 className="text-[14px] font-bold text-[#111111]">Live Visit Booth Occupancy</h2>
              <p className="text-[12px] text-[#757068]">
                Real-time room readiness across the Visitor Block so constables know where booths are busy or free.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {boothRooms.map((r) => {
                const badgeCls =
                  r.booth_status === "IN_USE"
                    ? "bg-[#FEF2F2] text-[#DC2626] border-[#FECACA]"
                    : r.booth_status === "ASSIGNED"
                    ? "bg-[#FFFAEB] text-[#B54708] border-[#FEDF89]"
                    : "bg-[#ECFDF5] text-[#059669] border-[#A7F3D0]";
                return (
                  <div key={r.room_id} className="rounded-xl border border-[#D6D3CB] p-3.5 bg-[#FAF9F5] space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[14px] font-bold text-[#111111]">{r.room_number}</span>
                      <span className={`px-2 py-0.5 rounded-full text-[10.5px] font-bold border ${badgeCls}`}>
                        {r.booth_status === "IN_USE" ? "IN USE" : r.booth_status === "ASSIGNED" ? "UPCOMING" : "FREE"}
                      </span>
                    </div>
                    <div className="text-[11.5px] text-[#757068]">{r.location}</div>
                    {r.assignment_code ? (
                      <div className="pt-2 border-t border-[#E6E2DA] text-[11.5px] space-y-0.5">
                        <div className="font-mono font-semibold text-[#111111]">{r.assignment_code}</div>
                        <div className="text-[#33312E] truncate">{r.prisoner_name} ({r.prisoner_code})</div>
                        {r.start_time && r.end_time && (
                          <div className="text-[#757068] font-mono">
                            {fmtIstTime(r.start_time)}–{fmtIstTime(r.end_time)} IST
                          </div>
                        )}
                      </div>
                    ) : (
                      <div className="pt-2 border-t border-[#E6E2DA] text-[11.5px] text-[#059669] font-medium">
                        Ready for next escort
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
