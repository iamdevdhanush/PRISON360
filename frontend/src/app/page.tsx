"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  ChevronRight,
  Clock,
  FileAudio,
  Plus,
  Radio,
  RefreshCw,
  ShieldCheck,
  Upload,
  UserCheck,
} from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { apiFetch, getStoredToken, WS_BASE } from "@/lib/api";
import { formatDateTime, formatDuration } from "@/lib/format";
import { StatusBadge } from "@/components/Badges";
import type { AlertItem, AudioSource, AuditLogItem, Recording } from "@/types";

interface ActiveCallItem {
  id: string;
  session_code: string;
  status: string;
  chunks_received: number;
  duration_seconds: number;
  started_at?: string | null;
}

interface OverviewResponse {
  metrics: {
    total_recordings: number;
    analysed_recordings?: number;
    active_live_sessions: number;
    total_flagged_conversations?: number;
    pending_officer_reviews: number;
    high_priority_alerts?: number;
    resolved_alerts?: number;
    flagged_segments: number;
    open_incidents: number;
  };
  available_categories?: Array<{ code: string; name: string }>;
  category_distribution?: Array<{ category_code?: string; category: string; count: number }>;
  incident_category_distribution?: Array<{ category_code?: string; category: string; count: number }>;
  priority_distribution?: Array<{ priority: string; count: number }>;
  daily_trends?: Array<{ date: string; total: number; high_critical: number }>;
  weekly_trends?: Array<{ week: string; count: number }>;
  recent_alerts: AlertItem[];
  pending_review_items?: AlertItem[];
  recent_flagged_conversations?: Recording[];
  active_live_calls?: ActiveCallItem[];
  recent_recordings: Recording[];
  audio_sources?: AudioSource[];
  recent_audit_logs: AuditLogItem[];
}

interface PatternResponse {
  shared_visitors: Array<{
    visitor_name: string;
    visitor_code: string;
    identifier: string;
    visit_count: number;
    distinct_prisoners: number;
    prisoners: string[];
  }>;
  repeat_prisoner_patterns: Array<{
    prisoner_code: string;
    prisoner_name: string;
    category_name: string;
    count: number;
    highest_priority: string;
  }>;
}

interface LiveStripData {
  active_live_calls: Array<{
    assignment_id: string;
    assignment_code: string;
    prisoner_name: string;
    visitor_name: string;
    room_number: string;
  }>;
  overdue_unacknowledged: Array<{
    id: string;
    assignment_code: string;
    constable_name: string;
    minutes_waiting: number;
  }>;
}

interface PrisonItem {
  id: string;
  code: string;
  name: string;
  is_active: boolean;
}

interface PrisonerItem {
  id: string;
  prison_id: string;
  record_status: string;
}

function LiveIstClock() {
  const [text, setText] = useState("—");
  useEffect(() => {
    const tick = () => {
      const d = new Date();
      const datePart = d.toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric" });
      const timePart = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false });
      setText(`${datePart} · ${timePart} IST`);
    };
    tick();
    const id = setInterval(tick, 15000);
    return () => clearInterval(id);
  }, []);
  return <span className="tabular-nums">{text}</span>;
}

function cleanAlertSummary(raw: string): string {
  return raw
    .replace(/\s*\[en\s+translation\]\s*/gi, "")
    .replace(/\s+indicator\s+in\s+/i, " · ")
    .trim();
}

function priorityDotColor(priority: string): string {
  const p = (priority || "").toUpperCase();
  if (p === "CRITICAL") return "bg-[#B42318]";
  if (p === "HIGH") return "bg-[#B54708]";
  return "bg-[#8A8F98]";
}

function priorityTextColor(priority: string): string {
  const p = (priority || "").toUpperCase();
  if (p === "CRITICAL") return "text-[#B42318]";
  if (p === "HIGH") return "text-[#B54708]";
  return "text-[#575B62]";
}

export default function OperationsDashboardPage() {
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [patterns, setPatterns] = useState<PatternResponse | null>(null);
  const [liveStrip, setLiveStrip] = useState<LiveStripData | null>(null);
  const [prisons, setPrisons] = useState<PrisonItem[]>([]);
  const [prisoners, setPrisoners] = useState<PrisonerItem[]>([]);
  const [selectedFacility, setSelectedFacility] = useState("ALL");
  const [days, setDays] = useState("30");
  const [category, setCategory] = useState("ALL");
  const [trendMode, setTrendMode] = useState<"daily" | "weekly">("daily");
  const [alertFilter, setAlertFilter] = useState<"ALL" | "CRITICAL" | "HIGH">("ALL");
  const [wsLive, setWsLive] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const loadDashboard = useCallback(async () => {
    try {
      const p = new URLSearchParams();
      if (days && days !== "all") p.set("days", days);
      if (category && category !== "ALL") p.set("category", category);

      const [ov, pr, ps, pat, strip] = await Promise.all([
        apiFetch<OverviewResponse>(`/dashboard/overview?${p.toString()}`),
        apiFetch<PrisonItem[]>("/prisons").catch(() => []),
        apiFetch<PrisonerItem[]>("/prisoners").catch(() => []),
        apiFetch<PatternResponse>("/intelligence/patterns").catch(() => null),
        apiFetch<LiveStripData>("/reports/shift-handover").catch(() => null),
      ]);
      setOverview(ov);
      setPrisons(Array.isArray(pr) ? pr : []);
      setPrisoners(Array.isArray(ps) ? ps : []);
      setPatterns(pat);
      setLiveStrip(strip);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load live dashboard metrics.");
    } finally {
      setLoading(false);
    }
  }, [days, category]);

  useEffect(() => {
    loadDashboard();
  }, [loadDashboard]);

  // Real-time WebSocket updates for alerts/recordings/live calls
  useEffect(() => {
    const token = getStoredToken();
    if (!token) return;
    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let closed = false;
    const connect = () => {
      if (closed) return;
      ws = new WebSocket(`${WS_BASE}/ws/alerts?token=${encodeURIComponent(token)}`);
      ws.onopen = () => {
        setWsLive(true);
        void loadDashboard();
      };
      ws.onmessage = () => void loadDashboard();
      ws.onclose = () => {
        setWsLive(false);
        if (!closed) retry = setTimeout(connect, 4000);
      };
    };
    connect();
    const poll = setInterval(() => {
      if (!document.hidden) void loadDashboard();
    }, 25000);
    return () => {
      closed = true;
      clearInterval(poll);
      if (retry) clearTimeout(retry);
      if (ws) ws.close();
    };
  }, [loadDashboard]);

  const filteredPrisoners = useMemo(
    () => (selectedFacility === "ALL" ? prisoners : prisoners.filter((p) => p.prison_id === selectedFacility)),
    [prisoners, selectedFacility]
  );

  const metrics = overview?.metrics;
  const pendingAlerts = metrics?.pending_officer_reviews ?? 0;
  const availableCategories = overview?.available_categories ?? [];
  const categoryDist = useMemo(
    () => [...(overview?.category_distribution ?? [])].sort((a, b) => b.count - a.count),
    [overview]
  );
  const incidentCategoryDist = useMemo(
    () => [...(overview?.incident_category_distribution ?? [])].sort((a, b) => b.count - a.count),
    [overview]
  );
  const maxCatCount = categoryDist.reduce((m, c) => Math.max(m, c.count), 1);

  const allAlerts = overview?.pending_review_items ?? overview?.recent_alerts ?? [];
  const visibleAlerts = useMemo(() => {
    if (alertFilter === "ALL") return allAlerts;
    return allAlerts.filter((a) => (a.priority || "").toUpperCase() === alertFilter);
  }, [allAlerts, alertFilter]);

  const activeLiveCalls = overview?.active_live_calls ?? [];
  const flaggedConversations = overview?.recent_flagged_conversations ?? [];
  const recentRecordings = overview?.recent_recordings ?? [];
  const recentAuditLogs = overview?.recent_audit_logs ?? [];
  const dailyData = overview?.daily_trends ?? [];
  const weeklyData = overview?.weekly_trends ?? [];

  const hasLiveStrip =
    Boolean(liveStrip) &&
    ((liveStrip?.active_live_calls?.length ?? 0) > 0 || (liveStrip?.overdue_unacknowledged?.length ?? 0) > 0);

  const hasPatterns =
    Boolean(patterns) &&
    ((patterns?.shared_visitors?.length ?? 0) > 0 || (patterns?.repeat_prisoner_patterns?.length ?? 0) > 0);

  const kpiCells = [
    {
      label: "Recordings Analysed",
      value: loading ? "—" : metrics?.analysed_recordings ?? 0,
      sub: `${metrics?.total_recordings ?? 0} total uploaded`,
      href: "/recordings",
    },
    {
      label: "Live Calls Monitored",
      value: loading ? "—" : metrics?.active_live_sessions ?? 0,
      sub: (metrics?.active_live_sessions ?? 0) > 0 ? "Active audio stream(s)" : "Standby",
      href: "/live",
    },
    {
      label: "Flagged Conversations",
      value: loading ? "—" : metrics?.total_flagged_conversations ?? 0,
      sub: `${metrics?.flagged_segments ?? 0} flagged lines`,
      href: "/recordings?flagged=true",
    },
    {
      label: "Pending Officer Reviews",
      value: loading ? "—" : pendingAlerts,
      sub: pendingAlerts > 0 ? `${metrics?.high_priority_alerts ?? 0} high/critical` : "Queue clear",
      href: "/alerts",
      emphasizeRed: pendingAlerts > 0,
    },
    {
      label: "Category Incidents",
      value: loading ? "—" : metrics?.open_incidents ?? 0,
      sub: `${incidentCategoryDist.length || categoryDist.length} categories tracked`,
      href: "/incidents",
    },
    {
      label: "Resolved Alerts",
      value: loading ? "—" : metrics?.resolved_alerts ?? 0,
      sub: `${filteredPrisoners.length} prisoners · Reports`,
      href: "/reports",
    },
  ];

  return (
    <div className="space-y-6 animate-p360-enter">
      {/* Clean Editorial Header — Zero Giant AI Hero Banner */}
      <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5 text-[11.5px] font-medium text-[#7C8088]">
            <LiveIstClock />
            <span className="text-[#D0D0C8]">·</span>
            <span className="inline-flex items-center gap-1.5">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  wsLive ? "bg-[#067647]" : "bg-[#B54708]"
                }`}
              />
              <span className={wsLive ? "text-[#067647]" : "text-[#7C8088]"}>
                {wsLive ? "Live sync" : "Polling"}
              </span>
            </span>
          </div>
          <h1 className="font-display text-[26px] font-bold tracking-[-0.03em] text-[#141619] leading-tight">
            Operations Overview
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`px-2.5 py-1.5 rounded-md border text-[11.5px] font-medium inline-flex items-center gap-1.5 ${
              wsLive
                ? "bg-[#ECFDF3] border-[#ABEFC6] text-[#067647]"
                : "bg-white border-[#E2E2DB] text-[#575B62]"
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            {wsLive ? "Live Alerts Connected" : "Disconnected — Reconnecting…"}
          </span>
          <select
            value={days}
            onChange={(e) => setDays(e.target.value)}
            aria-label="Date range"
            className="h-9 px-3 bg-white border border-[#E2E2DB] rounded-md text-[12.5px] font-medium text-[#3C4047] hover:border-[#C8C8BE] focus:outline-none cursor-pointer"
          >
            <option value="7">Last 7 days</option>
            <option value="30">Last 30 days</option>
            <option value="90">Last 90 days</option>
            <option value="all">All time</option>
          </select>

          {availableCategories.length > 0 && (
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              aria-label="Category filter"
              className="h-9 px-3 bg-white border border-[#E2E2DB] rounded-md text-[12.5px] font-medium text-[#3C4047] hover:border-[#C8C8BE] focus:outline-none cursor-pointer"
            >
              <option value="ALL">All categories</option>
              {availableCategories.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                </option>
              ))}
            </select>
          )}

          {prisons.length > 1 && (
            <select
              value={selectedFacility}
              onChange={(e) => setSelectedFacility(e.target.value)}
              aria-label="Facility filter"
              className="h-9 px-3 bg-white border border-[#E2E2DB] rounded-md text-[12.5px] font-medium text-[#3C4047] hover:border-[#C8C8BE] focus:outline-none cursor-pointer"
            >
              <option value="ALL">All facilities ({prisons.length})</option>
              {prisons.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => loadDashboard()}
            title="Refresh metrics"
            aria-label="Refresh metrics"
            className="h-9 w-9 inline-flex items-center justify-center bg-white border border-[#E2E2DB] hover:border-[#141619] rounded-md text-[#575B62] hover:text-[#141619] transition cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>

          <Link
            href="/reports/handover"
            className="h-9 px-3.5 inline-flex items-center bg-white border border-[#E2E2DB] hover:border-[#C8C8BE] rounded-md text-[12.5px] font-medium text-[#141619] transition"
          >
            Shift Handover
          </Link>

          <Link
            href="/visits/allot"
            className="h-9 px-3.5 inline-flex items-center gap-1.5 bg-[#141619] hover:bg-[#252930] rounded-md text-[12.5px] font-semibold text-white transition"
          >
            <Plus className="w-3.5 h-3.5" /> Book Visit
          </Link>
        </div>
      </div>

      {error && (
        <div className="px-4 py-3 bg-[#FEF3F2] border border-[#FECDCA] rounded-lg text-[12.5px] text-[#B42318] flex items-center justify-between gap-3">
          <span>{error}</span>
          <button type="button" onClick={loadDashboard} className="font-semibold underline shrink-0">
            Retry
          </button>
        </div>
      )}

      {/* Calm Structured Live Status Ribbon (only when live call or overdue duty exists) */}
      {hasLiveStrip && (
        <div className="bg-white border border-[#E2E2DB] rounded-lg divide-y sm:divide-y-0 sm:divide-x divide-[#ECECE7] flex flex-col sm:flex-row overflow-hidden">
          {liveStrip?.active_live_calls?.slice(0, 2).map((c) => (
            <Link
              key={c.assignment_code}
              href={`/visits/call/${c.assignment_id}`}
              className="flex-1 px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-[#FAFAF8] transition"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="relative flex h-2 w-2 shrink-0">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#12B76A] opacity-60" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-[#067647]" />
                </span>
                <span className="text-[12.5px] font-medium text-[#141619] truncate">
                  <span className="text-[#067647] font-semibold">Live</span> · {c.prisoner_name} ↔ {c.visitor_name}
                </span>
                <span className="text-[11px] font-mono text-[#7C8088] shrink-0 hidden md:inline">
                  Room {c.room_number}
                </span>
              </div>
              <span className="text-[11.5px] font-medium text-[#575B62] inline-flex items-center gap-1 shrink-0">
                Open <ArrowRight className="w-3 h-3" />
              </span>
            </Link>
          ))}
          {liveStrip?.overdue_unacknowledged?.slice(0, 2).map((u) => (
            <Link
              key={u.id}
              href="/visits"
              className="px-4 py-2.5 flex items-center justify-between gap-3 bg-[#FFFAEB]/55 hover:bg-[#FFFAEB] transition sm:max-w-[340px]"
            >
              <div className="flex items-center gap-2 min-w-0">
                <AlertTriangle className="w-3.5 h-3.5 text-[#B54708] shrink-0" />
                <span className="text-[12px] font-medium text-[#93370D] truncate">
                  {u.constable_name} unack&apos;d ({u.minutes_waiting}m)
                </span>
              </div>
              <ChevronRight className="w-3.5 h-3.5 text-[#B54708] shrink-0" />
            </Link>
          ))}
        </div>
      )}

      {/* Connected Architectural KPI Bar — Zero Rainbow Stripes */}
      <section className="bg-white border border-[#E2E2DB] rounded-xl overflow-hidden grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 divide-y md:divide-y-0 md:divide-x divide-[#ECECE7]">
        {kpiCells.map((cell) => (
          <Link
            key={cell.label}
            href={cell.href}
            className="px-5 py-4 hover:bg-[#FAFAF8] transition-colors group"
          >
            <div className="text-[11px] font-medium uppercase tracking-[0.06em] text-[#7C8088] group-hover:text-[#3C4047] transition-colors">
              {cell.label}
            </div>
            <div
              className={`font-display text-[30px] font-semibold tracking-[-0.03em] tabular-nums leading-none mt-2 ${
                cell.emphasizeRed ? "text-[#B42318]" : "text-[#141619]"
              }`}
            >
              {cell.value}
            </div>
            <div className="text-[11.5px] text-[#7C8088] mt-1.5">{cell.sub}</div>
          </Link>
        ))}
      </section>

      {/* Real Analytics Row (8 / 4) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Alert Volume Trend Chart */}
        <section className="lg:col-span-8 p360-card p-5 flex flex-col">
          <div className="flex items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="text-[14px] font-semibold text-[#141619]">Flagged Activity Trend</h2>
              <p className="text-[11.5px] text-[#7C8088] mt-0.5">
                Total detections vs high/critical indicators from database logs
              </p>
            </div>
            <div className="inline-flex items-center bg-[#F4F4F0] p-0.5 rounded-md border border-[#E6E6DE]">
              <button
                type="button"
                onClick={() => setTrendMode("daily")}
                className={`px-2.5 py-1 text-[11.5px] font-medium rounded transition cursor-pointer ${
                  trendMode === "daily" ? "bg-white text-[#141619] shadow-sm" : "text-[#575B62]"
                }`}
              >
                Daily
              </button>
              <button
                type="button"
                onClick={() => setTrendMode("weekly")}
                className={`px-2.5 py-1 text-[11.5px] font-medium rounded transition cursor-pointer ${
                  trendMode === "weekly" ? "bg-white text-[#141619] shadow-sm" : "text-[#575B62]"
                }`}
              >
                Weekly
              </button>
            </div>
          </div>

          <div className="h-[220px] w-full flex-1">
            {trendMode === "daily" ? (
              dailyData.length > 0 ? (
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={dailyData} margin={{ top: 6, right: 8, left: -24, bottom: 0 }}>
                    <defs>
                      <linearGradient id="p360TotalFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#141619" stopOpacity={0.14} />
                        <stop offset="95%" stopColor="#141619" stopOpacity={0.01} />
                      </linearGradient>
                      <linearGradient id="p360CritFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#B42318" stopOpacity={0.18} />
                        <stop offset="95%" stopColor="#B42318" stopOpacity={0.01} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#ECECE7" vertical={false} />
                    <XAxis
                      dataKey="date"
                      tick={{ fontSize: 10.5, fill: "#7C8088" }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      allowDecimals={false}
                      tick={{ fontSize: 10.5, fill: "#7C8088" }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: "#141619",
                        border: "none",
                        borderRadius: "8px",
                        fontSize: "12px",
                        color: "#FFFFFF",
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="total"
                      name="Total Alerts"
                      stroke="#141619"
                      strokeWidth={2}
                      fill="url(#p360TotalFill)"
                    />
                    <Area
                      type="monotone"
                      dataKey="high_critical"
                      name="High / Critical"
                      stroke="#B42318"
                      strokeWidth={1.75}
                      fill="url(#p360CritFill)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              ) : (
                <div className="h-full flex items-center justify-center text-[12.5px] text-[#7C8088]">
                  No daily trend points in this window.
                </div>
              )
            ) : weeklyData.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={weeklyData} margin={{ top: 6, right: 8, left: -24, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#ECECE7" vertical={false} />
                  <XAxis
                    dataKey="week"
                    tick={{ fontSize: 10.5, fill: "#7C8088" }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    allowDecimals={false}
                    tick={{ fontSize: 10.5, fill: "#7C8088" }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#141619",
                      border: "none",
                      borderRadius: "8px",
                      fontSize: "12px",
                      color: "#FFFFFF",
                    }}
                  />
                  <Bar dataKey="count" name="Weekly Detections" fill="#141619" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-[12.5px] text-[#7C8088]">
                No weekly trend points in this window.
              </div>
            )}
          </div>
        </section>

        {/* Category-Wise Incident & Detection Reports */}
        <section className="lg:col-span-4 p360-card p-5 flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-[14px] font-semibold text-[#141619]">Category-Wise Reports</h2>
            <Link
              href="/reports"
              className="text-[11.5px] font-medium text-[#575B62] hover:text-[#141619] inline-flex items-center gap-1"
            >
              Reports <ArrowRight className="w-3 h-3" />
            </Link>
          </div>

          {categoryDist.length > 0 ? (
            <div className="space-y-3.5 flex-1">
              {categoryDist.slice(0, 6).map((cat) => {
                const pct = Math.max(6, Math.round((cat.count / maxCatCount) * 100));
                const incMatch = incidentCategoryDist.find((ic) => ic.category_code === cat.category_code || ic.category === cat.category);
                const isSevere = /threat|escape|violence|weapon/i.test(cat.category);
                return (
                  <div key={cat.category} className="space-y-1.5">
                    <div className="flex items-center justify-between text-[12.5px] gap-2">
                      <span className="font-medium text-[#2A2D32] truncate">{cat.category}</span>
                      <span className="font-mono text-[11.5px] font-semibold text-[#141619] tabular-nums shrink-0">
                        {cat.count}{incMatch ? ` (${incMatch.count} cases)` : ""}
                      </span>
                    </div>
                    <div className="h-1.5 w-full bg-[#F1F1EC] rounded-full overflow-hidden">
                      <div
                        style={{ width: `${pct}%` }}
                        className={`h-full rounded-full ${isSevere ? "bg-[#B42318]" : "bg-[#3C4047]"}`}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex-1 flex items-center justify-center text-[12.5px] text-[#7C8088]">
              No detections logged yet.
            </div>
          )}
        </section>
      </div>

      {/* Main Operational Row (8 / 4) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left: Priority Review Queue */}
        <section className="lg:col-span-8 p360-card overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#ECECE7] flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <h2 className="text-[14px] font-semibold text-[#141619]">Priority Review Queue</h2>
              <div className="inline-flex items-center gap-1">
                {(["ALL", "CRITICAL", "HIGH"] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setAlertFilter(tab)}
                    className={`px-2 py-0.5 text-[11px] font-medium rounded-full transition cursor-pointer ${
                      alertFilter === tab
                        ? "bg-[#141619] text-white"
                        : "text-[#7C8088] hover:text-[#141619] hover:bg-[#F2F2ED]"
                    }`}
                  >
                    {tab === "ALL" ? "All" : tab[0] + tab.slice(1).toLowerCase()}
                  </button>
                ))}
              </div>
            </div>
            <Link
              href="/alerts"
              className="text-[12px] font-medium text-[#575B62] hover:text-[#141619] inline-flex items-center gap-1"
            >
              Open queue <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          {visibleAlerts.length > 0 ? (
            <div className="divide-y divide-[#F1F1EC]">
              {visibleAlerts.slice(0, 6).map((item) => (
                <Link
                  key={item.id}
                  href="/alerts"
                  className="group px-5 py-3.5 flex items-start justify-between gap-4 hover:bg-[#FAFAF8] transition-colors"
                >
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <span
                      className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${priorityDotColor(item.priority)}`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[13px] font-semibold text-[#141619] truncate">
                          {cleanAlertSummary(item.summary)}
                        </span>
                        <span
                          className={`text-[10px] font-semibold uppercase tracking-wider ${priorityTextColor(
                            item.priority
                          )}`}
                        >
                          {item.priority}
                        </span>
                      </div>
                      {item.excerpt && (
                        <p className="text-[13px] text-[#3C4047] mt-1 line-clamp-1 leading-snug">
                          “{item.excerpt}”
                        </p>
                      )}
                      <div className="text-[11px] text-[#8A8F98] mt-1 flex items-center gap-2 font-mono tabular-nums">
                        <span>{item.alert_code}</span>
                        <span>·</span>
                        <span>{formatDateTime(item.created_at)}</span>
                      </div>
                    </div>
                  </div>
                  <span className="text-[11.5px] font-medium text-[#8A8F98] group-hover:text-[#141619] inline-flex items-center gap-0.5 shrink-0 pt-1 transition-colors">
                    Review <ChevronRight className="w-3.5 h-3.5" />
                  </span>
                </Link>
              ))}
            </div>
          ) : (
            <div className="p-10 text-center">
              <ShieldCheck className="w-6 h-6 text-[#067647] mx-auto mb-2" />
              <div className="text-[13.5px] font-semibold text-[#141619]">Queue is clear</div>
              <p className="text-[12px] text-[#7C8088] mt-1">
                No {alertFilter === "ALL" ? "" : alertFilter.toLowerCase() + " "}alerts awaiting officer review.
              </p>
            </div>
          )}
        </section>

        {/* Right Column: Clean Dispatch + Recent Audio + Patterns + Activity */}
        <div className="lg:col-span-4 space-y-5">
          {/* Tactile Dispatch List (replaces clunky wireframe buttons) */}
          <section className="p360-card overflow-hidden">
            <div className="px-4 py-3 border-b border-[#ECECE7]">
              <h2 className="text-[12.5px] font-semibold text-[#141619]">Quick Dispatch</h2>
            </div>
            <div className="divide-y divide-[#F1F1EC]">
              <Link
                href="/live"
                className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-[#FAFAF8] transition group"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-8 h-8 rounded-md bg-[#141619] text-white flex items-center justify-center shrink-0">
                    <Radio className="w-4 h-4 text-[#D4A843]" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-semibold text-[#141619]">Live Monitoring</div>
                    <div className="text-[11px] text-[#7C8088]">Real-time Sarvam transcription</div>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-[#B0B3B8] group-hover:text-[#141619] transition" />
              </Link>
              <Link
                href="/visits"
                className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-[#FAFAF8] transition group"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-8 h-8 rounded-md bg-[#F4F4F0] border border-[#E2E2DB] text-[#141619] flex items-center justify-center shrink-0">
                    <UserCheck className="w-4 h-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-semibold text-[#141619]">Visits &amp; Booth Calls</div>
                    <div className="text-[11px] text-[#7C8088]">Manage allotments &amp; duty</div>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-[#B0B3B8] group-hover:text-[#141619] transition" />
              </Link>
              <Link
                href="/recordings"
                className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-[#FAFAF8] transition group"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-8 h-8 rounded-md bg-[#F4F4F0] border border-[#E2E2DB] text-[#141619] flex items-center justify-center shrink-0">
                    <Upload className="w-4 h-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-semibold text-[#141619]">Upload Audio Evidence</div>
                    <div className="text-[11px] text-[#7C8088]">AES-256-GCM vault ingestion</div>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-[#B0B3B8] group-hover:text-[#141619] transition" />
              </Link>
            </div>
          </section>

          {/* Live Calls & Flagged Conversations Snapshot */}
          <section className="p360-card overflow-hidden">
            <div className="px-4 py-3 border-b border-[#ECECE7] flex items-center justify-between">
              <h2 className="text-[12.5px] font-semibold text-[#141619]">Live Calls &amp; Flagged Conversations</h2>
              <Link href="/live" className="text-[11.5px] font-medium text-[#575B62] hover:text-[#141619]">
                Live monitor
              </Link>
            </div>
            <div className="divide-y divide-[#F1F1EC] text-[12px]">
              {activeLiveCalls.length > 0 ? (
                activeLiveCalls.slice(0, 3).map((lc) => (
                  <Link key={lc.id} href="/live" className="px-4 py-2.5 flex items-center justify-between gap-2 hover:bg-[#FAFAF8]">
                    <span className="font-mono font-semibold text-[#067647] truncate">{lc.session_code}</span>
                    <span className="text-[11px] text-[#575B62]">{lc.status} · {lc.chunks_received} chunks</span>
                  </Link>
                ))
              ) : (
                <div className="px-4 py-2.5 text-[#7C8088]">0 live calls currently active.</div>
              )}
              {flaggedConversations.slice(0, 3).map((fc) => (
                <Link
                  key={fc.id}
                  href={`/recordings?id=${fc.id}`}
                  className="px-4 py-2.5 flex items-center justify-between gap-2 hover:bg-[#FAFAF8]"
                >
                  <span className="font-medium text-[#141619] truncate">{fc.title || fc.reference_code}</span>
                  <span className="text-[11px] font-mono font-semibold text-[#B42318] shrink-0">
                    {fc.detection_count} flag{fc.detection_count !== 1 ? "s" : ""}
                  </span>
                </Link>
              ))}
            </div>
          </section>

          {/* Recent Audio Vault */}
          <section className="p360-card overflow-hidden">
            <div className="px-4 py-3 border-b border-[#ECECE7] flex items-center justify-between">
              <h2 className="text-[12.5px] font-semibold text-[#141619]">Recent Audio</h2>
              <Link
                href="/recordings"
                className="text-[11.5px] font-medium text-[#575B62] hover:text-[#141619] inline-flex items-center gap-0.5"
              >
                All <ArrowRight className="w-3 h-3" />
              </Link>
            </div>
            {recentRecordings.length > 0 ? (
              <div className="divide-y divide-[#F1F1EC]">
                {recentRecordings.slice(0, 4).map((rec) => (
                  <Link
                    key={rec.id}
                    href={`/recordings?id=${rec.id}`}
                    className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-[#FAFAF8] transition"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <FileAudio className="w-3.5 h-3.5 text-[#7C8088] shrink-0" />
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium text-[#141619] truncate">
                          {rec.original_filename}
                        </div>
                        <div className="text-[11px] text-[#8A8F98] font-mono tabular-nums">
                          {formatDuration(rec.duration_seconds)} ·{" "}
                          {rec.detected_languages.length > 0 ? rec.detected_languages.join(", ") : "Pending"}
                        </div>
                      </div>
                    </div>
                    <StatusBadge status={rec.processing_status} />
                  </Link>
                ))}
              </div>
            ) : (
              <div className="p-6 text-center text-[12px] text-[#7C8088]">No recordings uploaded yet.</div>
            )}
          </section>

          {/* Cross-Visit Patterns (only when present) */}
          {hasPatterns && (
            <section className="p360-card overflow-hidden">
              <div className="px-4 py-3 border-b border-[#ECECE7] flex items-center justify-between">
                <h2 className="text-[12.5px] font-semibold text-[#141619]">Cross-Visit Patterns</h2>
                <Link
                  href="/reports/handover"
                  className="text-[11.5px] font-medium text-[#575B62] hover:text-[#141619]"
                >
                  Handover
                </Link>
              </div>
              <div className="divide-y divide-[#F1F1EC] text-[12px]">
                {patterns?.shared_visitors.slice(0, 2).map((sv) => (
                  <div key={sv.visitor_code} className="px-4 py-2.5 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-medium text-[#141619] truncate">
                        {sv.visitor_name} · {sv.distinct_prisoners} prisoners
                      </div>
                      <div className="text-[11px] text-[#7C8088] truncate">{sv.prisoners.join(", ")}</div>
                    </div>
                    <span className="text-[10.5px] font-semibold text-[#B54708] bg-[#FFFAEB] border border-[#FEDF89] px-1.5 py-0.5 rounded-full shrink-0">
                      {sv.visit_count} visits
                    </span>
                  </div>
                ))}
                {patterns?.repeat_prisoner_patterns.slice(0, 2).map((rp) => (
                  <div
                    key={`${rp.prisoner_code}-${rp.category_name}`}
                    className="px-4 py-2.5 flex items-start justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-[#141619] truncate">
                        {rp.prisoner_code} · {rp.category_name}
                      </div>
                      <div className="text-[11px] text-[#7C8088]">{rp.prisoner_name}</div>
                    </div>
                    <span className="text-[10.5px] font-semibold text-[#B42318] bg-[#FEF3F2] border border-[#FECDCA] px-1.5 py-0.5 rounded-full shrink-0">
                      {rp.count}×
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Compact Audit Activity */}
          <section className="p360-card overflow-hidden">
            <div className="px-4 py-3 border-b border-[#ECECE7] flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-[#7C8088]" />
                <h2 className="text-[12.5px] font-semibold text-[#141619]">Recent Activity</h2>
              </div>
              <Link href="/admin?tab=audit" className="text-[11.5px] font-medium text-[#575B62] hover:text-[#141619]">
                Audit log
              </Link>
            </div>
            {recentAuditLogs.length > 0 ? (
              <div className="divide-y divide-[#F1F1EC]">
                {recentAuditLogs.slice(0, 4).map((log) => (
                  <div key={log.id} className="px-4 py-2.5 flex items-center justify-between gap-3 text-[11.5px]">
                    <span className="font-medium text-[#2A2D32] truncate">
                      {log.action.replace(/_/g, " ")}
                    </span>
                    <span className="text-[#8A8F98] tabular-nums shrink-0">
                      {formatDateTime(log.created_at)}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-5 text-center text-[12px] text-[#7C8088]">No recent activity.</div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
