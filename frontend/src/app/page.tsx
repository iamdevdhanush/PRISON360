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
  if (p === "CRITICAL") return "bg-[#C83E2B]";
  if (p === "HIGH") return "bg-[#B54708]";
  return "bg-[#757068]";
}

function priorityTextColor(priority: string): string {
  const p = (priority || "").toUpperCase();
  if (p === "CRITICAL") return "text-[#C83E2B]";
  if (p === "HIGH") return "text-[#B54708]";
  return "text-[#4A4742]";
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
          <div className="flex items-center gap-2.5 text-[11.5px] font-medium text-[#757068]">
            <LiveIstClock />
            {!wsLive && (
              <>
                <span className="text-[#D0D0C8]">·</span>
                <span className="text-[#B54708] font-medium">Reconnecting…</span>
              </>
            )}
          </div>
          <h1 className="font-display text-[26px] font-bold tracking-[-0.03em] text-[#111111] leading-tight">
            Operations Overview
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={days}
            onChange={(e) => setDays(e.target.value)}
            aria-label="Date range"
            className="h-9 px-3 bg-white border border-[#D6D3CB] rounded-md text-[12.5px] font-medium text-[#33312E] hover:border-[#C8C8BE] focus:outline-none cursor-pointer"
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
              className="h-9 px-3 bg-white border border-[#D6D3CB] rounded-md text-[12.5px] font-medium text-[#33312E] hover:border-[#C8C8BE] focus:outline-none cursor-pointer"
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
              className="h-9 px-3 bg-white border border-[#D6D3CB] rounded-md text-[12.5px] font-medium text-[#33312E] hover:border-[#C8C8BE] focus:outline-none cursor-pointer"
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
            className="h-9 w-9 inline-flex items-center justify-center bg-white border border-[#D6D3CB] hover:border-[#111111] rounded-md text-[#4A4742] hover:text-[#111111] transition cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>

          <Link
            href="/reports/handover"
            className="h-9 px-3.5 inline-flex items-center bg-white border border-[#D6D3CB] hover:border-[#C8C8BE] rounded-md text-[12.5px] font-medium text-[#111111] transition"
          >
            Shift Handover
          </Link>

          <Link
            href="/visits/allot"
            className="h-9 px-3.5 inline-flex items-center gap-1.5 bg-[#111111] hover:bg-[#252930] rounded-md text-[12.5px] font-semibold text-white transition"
          >
            <Plus className="w-3.5 h-3.5" /> Book Visit
          </Link>
        </div>
      </div>

      {error && (
        <div className="px-4 py-3 bg-[#F9EBE8] border border-[#E6B8B0] rounded-lg text-[12.5px] text-[#C83E2B] flex items-center justify-between gap-3">
          <span>{error}</span>
          <button type="button" onClick={loadDashboard} className="font-semibold underline shrink-0">
            Retry
          </button>
        </div>
      )}

      {/* Calm Structured Live Status Ribbon (only when live call or overdue duty exists) */}
      {hasLiveStrip && (
        <div className="bg-white border border-[#D6D3CB] rounded-lg divide-y sm:divide-y-0 sm:divide-x divide-[#D6D3CB] flex flex-col sm:flex-row overflow-hidden">
          {liveStrip?.active_live_calls?.slice(0, 2).map((c) => (
            <Link
              key={c.assignment_code}
              href={`/visits/call/${c.assignment_id}`}
              className="flex-1 px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-[#F7F5F0] transition"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="relative flex h-2 w-2 shrink-0">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#12B76A] opacity-60" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-[#1B6A4B]" />
                </span>
                <span className="text-[12.5px] font-medium text-[#111111] truncate">
                  <span className="text-[#1B6A4B] font-semibold">Live</span> · {c.prisoner_name} ↔ {c.visitor_name}
                </span>
                <span className="text-[11px] font-mono text-[#757068] shrink-0 hidden md:inline">
                  Room {c.room_number}
                </span>
              </div>
              <span className="text-[11.5px] font-medium text-[#4A4742] inline-flex items-center gap-1 shrink-0">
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
      <section className="bg-white border border-[#D6D3CB] rounded-xl overflow-hidden grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 divide-y md:divide-y-0 md:divide-x divide-[#D6D3CB]">
        {kpiCells.map((cell) => (
          <Link
            key={cell.label}
            href={cell.href}
            className="px-5 py-4 hover:bg-[#F7F5F0] transition-colors group"
          >
            <div className="text-[11px] font-medium uppercase tracking-[0.06em] text-[#757068] group-hover:text-[#33312E] transition-colors">
              {cell.label}
            </div>
            <div
              className={`font-display text-[30px] font-semibold tracking-[-0.03em] tabular-nums leading-none mt-2 ${
                cell.emphasizeRed ? "text-[#C83E2B]" : "text-[#111111]"
              }`}
            >
              {cell.value}
            </div>
            <div className="text-[11.5px] text-[#757068] mt-1.5">{cell.sub}</div>
          </Link>
        ))}
      </section>

      {/* Real Analytics Row (8 / 4) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Alert Volume Trend Chart */}
        <section className="lg:col-span-8 p360-card p-5 flex flex-col">
          <div className="flex items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="text-[14px] font-semibold text-[#111111]">Flagged Activity Trend</h2>
              <p className="text-[11.5px] text-[#757068] mt-0.5">
                Total detections vs high/critical indicators from database logs
              </p>
            </div>
            <div className="inline-flex items-center bg-[#EAE7E0] p-0.5 rounded-md border border-[#E6E6DE]">
              <button
                type="button"
                onClick={() => setTrendMode("daily")}
                className={`px-2.5 py-1 text-[11.5px] font-medium rounded transition cursor-pointer ${
                  trendMode === "daily" ? "bg-white text-[#111111] shadow-sm" : "text-[#4A4742]"
                }`}
              >
                Daily
              </button>
              <button
                type="button"
                onClick={() => setTrendMode("weekly")}
                className={`px-2.5 py-1 text-[11.5px] font-medium rounded transition cursor-pointer ${
                  trendMode === "weekly" ? "bg-white text-[#111111] shadow-sm" : "text-[#4A4742]"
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
                        <stop offset="5%" stopColor="#111111" stopOpacity={0.14} />
                        <stop offset="95%" stopColor="#111111" stopOpacity={0.01} />
                      </linearGradient>
                      <linearGradient id="p360CritFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#C83E2B" stopOpacity={0.18} />
                        <stop offset="95%" stopColor="#C83E2B" stopOpacity={0.01} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#D6D3CB" vertical={false} />
                    <XAxis
                      dataKey="date"
                      tick={{ fontSize: 10.5, fill: "#757068" }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      allowDecimals={false}
                      tick={{ fontSize: 10.5, fill: "#757068" }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: "#111111",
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
                      stroke="#111111"
                      strokeWidth={2}
                      fill="url(#p360TotalFill)"
                    />
                    <Area
                      type="monotone"
                      dataKey="high_critical"
                      name="High / Critical"
                      stroke="#C83E2B"
                      strokeWidth={1.75}
                      fill="url(#p360CritFill)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              ) : (
                <div className="h-full flex items-center justify-center text-[12.5px] text-[#757068]">
                  No daily trend points in this window.
                </div>
              )
            ) : weeklyData.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={weeklyData} margin={{ top: 6, right: 8, left: -24, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#D6D3CB" vertical={false} />
                  <XAxis
                    dataKey="week"
                    tick={{ fontSize: 10.5, fill: "#757068" }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    allowDecimals={false}
                    tick={{ fontSize: 10.5, fill: "#757068" }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#111111",
                      border: "none",
                      borderRadius: "8px",
                      fontSize: "12px",
                      color: "#FFFFFF",
                    }}
                  />
                  <Bar dataKey="count" name="Weekly Detections" fill="#111111" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-[12.5px] text-[#757068]">
                No weekly trend points in this window.
              </div>
            )}
          </div>
        </section>

        {/* Category-Wise Incident & Detection Reports */}
        <section className="lg:col-span-4 p360-card p-5 flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-[14px] font-semibold text-[#111111]">Category-Wise Reports</h2>
            <Link
              href="/reports"
              className="text-[11.5px] font-medium text-[#4A4742] hover:text-[#111111] inline-flex items-center gap-1"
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
                      <span className="font-mono text-[11.5px] font-semibold text-[#111111] tabular-nums shrink-0">
                        {cat.count}{incMatch ? ` (${incMatch.count} cases)` : ""}
                      </span>
                    </div>
                    <div className="h-1.5 w-full bg-[#EAE7E0] rounded-full overflow-hidden">
                      <div
                        style={{ width: `${pct}%` }}
                        className={`h-full rounded-full ${isSevere ? "bg-[#C83E2B]" : "bg-[#33312E]"}`}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex-1 flex items-center justify-center text-[12.5px] text-[#757068]">
              No detections logged yet.
            </div>
          )}
        </section>
      </div>

      {/* Main Operational Row (8 / 4) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left: Priority Review Queue */}
        <section className="lg:col-span-8 p360-card overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#D6D3CB] flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <h2 className="text-[14px] font-semibold text-[#111111]">Priority Review Queue</h2>
              <div className="inline-flex items-center gap-1">
                {(["ALL", "CRITICAL", "HIGH"] as const).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    onClick={() => setAlertFilter(tab)}
                    className={`px-2 py-0.5 text-[11px] font-medium rounded-full transition cursor-pointer ${
                      alertFilter === tab
                        ? "bg-[#111111] text-white"
                        : "text-[#757068] hover:text-[#111111] hover:bg-[#F2F2ED]"
                    }`}
                  >
                    {tab === "ALL" ? "All" : tab[0] + tab.slice(1).toLowerCase()}
                  </button>
                ))}
              </div>
            </div>
            <Link
              href="/alerts"
              className="text-[12px] font-medium text-[#4A4742] hover:text-[#111111] inline-flex items-center gap-1"
            >
              Open queue <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>

          {visibleAlerts.length > 0 ? (
            <div className="divide-y divide-[#EAE7E0]">
              {visibleAlerts.slice(0, 6).map((item) => (
                <Link
                  key={item.id}
                  href="/alerts"
                  className="group px-5 py-3.5 flex items-start justify-between gap-4 hover:bg-[#F7F5F0] transition-colors"
                >
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <span
                      className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${priorityDotColor(item.priority)}`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[13px] font-semibold text-[#111111] truncate">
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
                        <p className="text-[13px] text-[#33312E] mt-1 line-clamp-1 leading-snug">
                          “{item.excerpt}”
                        </p>
                      )}
                      <div className="text-[11px] text-[#757068] mt-1 flex items-center gap-2 font-mono tabular-nums">
                        <span>{item.alert_code}</span>
                        <span>·</span>
                        <span>{formatDateTime(item.created_at)}</span>
                      </div>
                    </div>
                  </div>
                  <span className="text-[11.5px] font-medium text-[#757068] group-hover:text-[#111111] inline-flex items-center gap-0.5 shrink-0 pt-1 transition-colors">
                    Review <ChevronRight className="w-3.5 h-3.5" />
                  </span>
                </Link>
              ))}
            </div>
          ) : (
            <div className="p-10 text-center">
              <ShieldCheck className="w-6 h-6 text-[#1B6A4B] mx-auto mb-2" />
              <div className="text-[13.5px] font-semibold text-[#111111]">Queue is clear</div>
              <p className="text-[12px] text-[#757068] mt-1">
                No {alertFilter === "ALL" ? "" : alertFilter.toLowerCase() + " "}alerts awaiting officer review.
              </p>
            </div>
          )}
        </section>

        {/* Right Column: Clean Dispatch + Recent Audio + Patterns + Activity */}
        <div className="lg:col-span-4 space-y-5">
          {/* Clean Officer Quick Actions */}
          <section className="p360-card overflow-hidden">
            <div className="px-4 py-3 border-b border-[#D6D3CB] flex items-center justify-between">
              <h2 className="text-[13px] font-semibold text-[#111111]">Quick Actions</h2>
              <span className="text-[10.5px] font-medium text-[#757068]">Shortcuts</span>
            </div>
            <div className="p-2.5 space-y-1.5">
              <Link
                href="/live"
                className="px-3 py-2.5 rounded-lg bg-[#111111] hover:bg-[#292929] text-white flex items-center justify-between gap-3 transition group"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-8 h-8 rounded-md bg-white/[0.12] flex items-center justify-center shrink-0">
                    <Radio className="w-4 h-4 text-[#93C5FD]" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-semibold leading-snug">Live Call Monitor</div>
                    <div className="text-[11px] text-[#DBEAFE] leading-snug">Monitor active booth calls</div>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-[#B8B3A8] group-hover:translate-x-0.5 group-hover:text-white transition shrink-0" />
              </Link>

              <Link
                href="/recordings"
                className="px-3 py-2.5 rounded-lg border border-[#D6D3CB] hover:border-[#C9C5BC] hover:bg-[#F7F5F0] flex items-center justify-between gap-3 transition group"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-8 h-8 rounded-md bg-[#EAE7E0] text-[#111111] flex items-center justify-center shrink-0">
                    <Upload className="w-4 h-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-semibold text-[#111111] leading-snug">Upload Recording</div>
                    <div className="text-[11px] text-[#757068] leading-snug">Transcribe &amp; screen audio</div>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-[#8F8A7F] group-hover:translate-x-0.5 group-hover:text-[#111111] transition shrink-0" />
              </Link>

              <Link
                href="/visits"
                className="px-3 py-2.5 rounded-lg border border-[#D6D3CB] hover:border-[#C9C5BC] hover:bg-[#F7F5F0] flex items-center justify-between gap-3 transition group"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-8 h-8 rounded-md bg-[#EAE7E0] text-[#111111] flex items-center justify-center shrink-0">
                    <UserCheck className="w-4 h-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-semibold text-[#111111] leading-snug">Visits &amp; Duty</div>
                    <div className="text-[11px] text-[#757068] leading-snug">Allot rooms &amp; constables</div>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-[#8F8A7F] group-hover:translate-x-0.5 group-hover:text-[#111111] transition shrink-0" />
              </Link>

              <Link
                href="/alerts"
                className="px-3 py-2.5 rounded-lg border border-[#D6D3CB] hover:border-[#E6B8B0] hover:bg-[#F9EBE8]/50 flex items-center justify-between gap-3 transition group"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-8 h-8 rounded-md bg-[#F9EBE8] text-[#C83E2B] flex items-center justify-center shrink-0">
                    <AlertTriangle className="w-4 h-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-semibold text-[#111111] leading-snug">Review Alerts</div>
                    <div className="text-[11px] text-[#757068] leading-snug">Check flagged conversations</div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {pendingAlerts > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-[#C83E2B] text-white text-[10.5px] font-semibold tabular-nums">
                      {pendingAlerts}
                    </span>
                  )}
                  <ChevronRight className="w-4 h-4 text-[#8F8A7F] group-hover:translate-x-0.5 group-hover:text-[#C83E2B] transition" />
                </div>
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
            <div className="px-4 py-3 border-b border-[#D6D3CB] flex items-center justify-between">
              <h2 className="text-[12.5px] font-semibold text-[#111111]">Recent Audio</h2>
              <Link
                href="/recordings"
                className="text-[11.5px] font-medium text-[#4A4742] hover:text-[#111111] inline-flex items-center gap-0.5"
              >
                All <ArrowRight className="w-3 h-3" />
              </Link>
            </div>
            {recentRecordings.length > 0 ? (
              <div className="divide-y divide-[#EAE7E0]">
                {recentRecordings.slice(0, 4).map((rec) => (
                  <Link
                    key={rec.id}
                    href={`/recordings?id=${rec.id}`}
                    className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-[#F7F5F0] transition"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <FileAudio className="w-3.5 h-3.5 text-[#757068] shrink-0" />
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium text-[#111111] truncate">
                          {rec.original_filename}
                        </div>
                        <div className="text-[11px] text-[#757068] font-mono tabular-nums">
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
              <div className="p-6 text-center text-[12px] text-[#757068]">No recordings uploaded yet.</div>
            )}
          </section>

          {/* Cross-Visit Patterns (only when present) */}
          {hasPatterns && (
            <section className="p360-card overflow-hidden">
              <div className="px-4 py-3 border-b border-[#D6D3CB] flex items-center justify-between">
                <h2 className="text-[12.5px] font-semibold text-[#111111]">Cross-Visit Patterns</h2>
                <Link
                  href="/reports/handover"
                  className="text-[11.5px] font-medium text-[#4A4742] hover:text-[#111111]"
                >
                  Handover
                </Link>
              </div>
              <div className="divide-y divide-[#EAE7E0] text-[12px]">
                {patterns?.shared_visitors.slice(0, 2).map((sv) => (
                  <div key={sv.visitor_code} className="px-4 py-2.5 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-medium text-[#111111] truncate">
                        {sv.visitor_name} · {sv.distinct_prisoners} prisoners
                      </div>
                      <div className="text-[11px] text-[#757068] truncate">{sv.prisoners.join(", ")}</div>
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
                      <div className="font-medium text-[#111111] truncate">
                        {rp.prisoner_code} · {rp.category_name}
                      </div>
                      <div className="text-[11px] text-[#757068]">{rp.prisoner_name}</div>
                    </div>
                    <span className="text-[10.5px] font-semibold text-[#C83E2B] bg-[#F9EBE8] border border-[#E6B8B0] px-1.5 py-0.5 rounded-full shrink-0">
                      {rp.count}×
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

          {/* Compact Audit Activity */}
          <section className="p360-card overflow-hidden">
            <div className="px-4 py-3 border-b border-[#D6D3CB] flex items-center justify-between">
              <div className="flex items-center gap-1.5">
                <Clock className="w-3.5 h-3.5 text-[#757068]" />
                <h2 className="text-[12.5px] font-semibold text-[#111111]">Recent Activity</h2>
              </div>
              <Link href="/admin?tab=audit" className="text-[11.5px] font-medium text-[#4A4742] hover:text-[#111111]">
                Audit log
              </Link>
            </div>
            {recentAuditLogs.length > 0 ? (
              <div className="divide-y divide-[#EAE7E0]">
                {recentAuditLogs.slice(0, 4).map((log) => (
                  <div key={log.id} className="px-4 py-2.5 flex items-center justify-between gap-3 text-[11.5px]">
                    <span className="font-medium text-[#2A2D32] truncate">
                      {log.action.replace(/_/g, " ")}
                    </span>
                    <span className="text-[#757068] tabular-nums shrink-0">
                      {formatDateTime(log.created_at)}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-5 text-center text-[12px] text-[#757068]">No recent activity.</div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
