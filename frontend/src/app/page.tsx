"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ChevronRight,
  Clock,
  FileAudio,
  FolderOpen,
  Plus,
  Radio,
  RefreshCw,
  ShieldCheck,
  Upload,
  UserCheck,
  Users,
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
  if (p === "CRITICAL") return "bg-[#DC2626]";
  if (p === "HIGH") return "bg-[#D97706]";
  return "bg-[#64748B]";
}

function priorityTextColor(priority: string): string {
  const p = (priority || "").toUpperCase();
  if (p === "CRITICAL") return "text-[#DC2626]";
  if (p === "HIGH") return "text-[#D97706]";
  return "text-[#475569]";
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
  const activePrisoners = filteredPrisoners.filter((p) => p.record_status === "ACTIVE").length;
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
      label: "Pending Alerts",
      value: loading ? "—" : pendingAlerts,
      sub: pendingAlerts > 0 ? "Awaiting review" : "Queue clear",
      href: "/alerts",
      icon: AlertTriangle,
      cardCls:
        "bg-gradient-to-br from-[#FEF2F2] via-white to-white border-[#FECACA] hover:border-[#F87171]",
      barCls: "bg-[#DC2626]",
      iconCls: "bg-[#FEE2E2] text-[#DC2626] border-[#FECACA]",
      valueCls: "text-[#B91C1C]",
      labelCls: "text-[#991B1B]",
    },
    {
      label: "Open Cases",
      value: loading ? "—" : metrics?.open_incidents ?? 0,
      sub: `${metrics?.flagged_segments ?? 0} flagged lines`,
      href: "/incidents",
      icon: FolderOpen,
      cardCls:
        "bg-gradient-to-br from-[#FFFBEB] via-white to-white border-[#FDE68A] hover:border-[#FBBF24]",
      barCls: "bg-[#D97706]",
      iconCls: "bg-[#FEF3C7] text-[#B45309] border-[#FDE68A]",
      valueCls: "text-[#92400E]",
      labelCls: "text-[#92400E]",
    },
    {
      label: "Recordings",
      value: loading ? "—" : metrics?.total_recordings ?? 0,
      sub: `${metrics?.active_live_sessions ?? 0} live sessions`,
      href: "/recordings",
      icon: FileAudio,
      cardCls:
        "bg-gradient-to-br from-[#EFF6FF] via-white to-white border-[#BFDBFE] hover:border-[#60A5FA]",
      barCls: "bg-[#1D4ED8]",
      iconCls: "bg-[#DBEAFE] text-[#1D4ED8] border-[#BFDBFE]",
      valueCls: "text-[#1E3A8A]",
      labelCls: "text-[#1E40AF]",
    },
    {
      label: "Prisoners",
      value: loading ? "—" : filteredPrisoners.length,
      sub: `${activePrisoners} active records`,
      href: "/prisoners",
      icon: Users,
      cardCls:
        "bg-gradient-to-br from-[#EEF2FF] via-white to-white border-[#C7D2FE] hover:border-[#818CF8]",
      barCls: "bg-[#4F46E5]",
      iconCls: "bg-[#E0E7FF] text-[#4338CA] border-[#C7D2FE]",
      valueCls: "text-[#312E81]",
      labelCls: "text-[#3730A3]",
    },
    {
      label: "Resolved",
      value: loading ? "—" : metrics?.resolved_alerts ?? 0,
      sub: `${metrics?.high_priority_alerts ?? 0} high/critical`,
      href: "/reports",
      icon: CheckCircle2,
      cardCls:
        "bg-gradient-to-br from-[#ECFDF5] via-white to-white border-[#A7F3D0] hover:border-[#34D399]",
      barCls: "bg-[#059669]",
      iconCls: "bg-[#D1FAE5] text-[#047857] border-[#A7F3D0]",
      valueCls: "text-[#065F46]",
      labelCls: "text-[#065F46]",
    },
  ];

  return (
    <div className="space-y-6 animate-p360-enter">
      {/* Clean Editorial Header — Zero Giant AI Hero Banner */}
      <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5 text-[12.5px] font-semibold text-[#64748B]">
            <LiveIstClock />
            {!wsLive && (
              <>
                <span className="text-[#CBD5E1]">·</span>
                <span className="text-[#D97706] font-semibold">Reconnecting…</span>
              </>
            )}
          </div>
          <h1 className="font-display text-[32px] font-extrabold tracking-[-0.035em] text-[#0F172A] leading-tight">
            Operations Overview
          </h1>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={days}
            onChange={(e) => setDays(e.target.value)}
            aria-label="Date range"
            className="h-9 px-3 bg-white border border-[#E2E8F0] rounded-md text-[12.5px] font-medium text-[#334155] hover:border-[#CBD5E1] focus:outline-none cursor-pointer"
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
              className="h-9 max-w-[165px] px-3 bg-white border border-[#E2E8F0] rounded-md text-[12.5px] font-medium text-[#334155] hover:border-[#CBD5E1] focus:outline-none cursor-pointer truncate"
            >
              <option value="ALL">All categories</option>
              {availableCategories.map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name}
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            onClick={() => loadDashboard()}
            title="Refresh metrics"
            aria-label="Refresh metrics"
            className="h-9 w-9 inline-flex items-center justify-center bg-white border border-[#E2E8F0] hover:border-[#0F172A] rounded-md text-[#475569] hover:text-[#0F172A] transition cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
          </button>

          <Link
            href="/reports/handover"
            className="h-9 px-3.5 inline-flex items-center bg-white border border-[#E2E8F0] hover:bg-[#F8FAFC] rounded-lg text-[12.5px] font-medium text-[#334155] transition"
          >
            Handover
          </Link>

          <Link
            href="/recordings?upload=1"
            className="h-9 px-3.5 inline-flex items-center gap-1.5 bg-white border border-[#CBD5E1] hover:border-[#1D4ED8] hover:text-[#1D4ED8] rounded-lg text-[12.5px] font-semibold text-[#0F172A] transition"
          >
            <Upload className="w-3.5 h-3.5" /> Upload Audio
          </Link>

          <Link
            href="/live"
            className="h-9 px-4 inline-flex items-center gap-1.5 bg-[#1D4ED8] hover:bg-[#1E40AF] rounded-lg text-[12.5px] font-semibold text-white shadow-[0_1px_2px_rgba(29,78,216,0.25)] transition"
          >
            <Radio className="w-3.5 h-3.5" /> Live Monitor
          </Link>
        </div>
      </div>

      {error && (
        <div className="px-4 py-3 bg-[#FEF2F2] border border-[#FECACA] rounded-lg text-[12.5px] text-[#DC2626] flex items-center justify-between gap-3">
          <span>{error}</span>
          <button type="button" onClick={loadDashboard} className="font-semibold underline shrink-0">
            Retry
          </button>
        </div>
      )}

      {/* Calm Structured Live Status Ribbon (only when live call or overdue duty exists) */}
      {hasLiveStrip && (
        <div className="bg-white border border-[#E2E8F0] rounded-lg divide-y sm:divide-y-0 sm:divide-x divide-[#E2E8F0] flex flex-col sm:flex-row overflow-hidden">
          {liveStrip?.active_live_calls?.slice(0, 2).map((c) => (
            <Link
              key={c.assignment_code}
              href={`/visits/call/${c.assignment_id}`}
              className="flex-1 px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-[#F8FAFC] transition"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <span className="relative flex h-2 w-2 shrink-0">
                  <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-[#12B76A] opacity-60" />
                  <span className="relative inline-flex rounded-full h-2 w-2 bg-[#059669]" />
                </span>
                <span className="text-[12.5px] font-medium text-[#0F172A] truncate">
                  <span className="text-[#059669] font-semibold">Live</span> · {c.prisoner_name} ↔ {c.visitor_name}
                </span>
                <span className="text-[11px] font-mono text-[#64748B] shrink-0 hidden md:inline">
                  Room {c.room_number}
                </span>
              </div>
              <span className="text-[11.5px] font-medium text-[#475569] inline-flex items-center gap-1 shrink-0">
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
                <AlertTriangle className="w-3.5 h-3.5 text-[#D97706] shrink-0" />
                <span className="text-[12px] font-medium text-[#93370D] truncate">
                  {u.constable_name} unack&apos;d ({u.minutes_waiting}m)
                </span>
              </div>
              <ChevronRight className="w-3.5 h-3.5 text-[#D97706] shrink-0" />
            </Link>
          ))}
        </div>
      )}

      {/* Semantic Multi-Color KPI Cards */}
      <section className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3.5">
        {kpiCells.map((cell) => {
          const Icon = cell.icon;
          return (
            <Link
              key={cell.label}
              href={cell.href}
              className={`relative overflow-hidden rounded-xl border px-4 py-4 shadow-[0_1px_2px_rgba(15,23,42,0.04)] hover:shadow-[0_6px_16px_-8px_rgba(15,23,42,0.16)] hover:-translate-y-0.5 transition-all group ${cell.cardCls}`}
            >
              <span
                aria-hidden="true"
                className={`absolute top-0 left-0 right-0 h-[3px] ${cell.barCls}`}
              />
              <div className="flex items-start justify-between gap-2">
                <div className={`text-[12px] font-bold uppercase tracking-[0.06em] ${cell.labelCls}`}>
                  {cell.label}
                </div>
                <span
                  className={`w-8 h-8 rounded-lg border flex items-center justify-center shrink-0 transition-transform group-hover:scale-105 ${cell.iconCls}`}
                >
                  <Icon className="w-4 h-4" />
                </span>
              </div>
              <div
                className={`font-display text-[38px] font-extrabold tracking-[-0.04em] tabular-nums leading-none mt-2.5 ${cell.valueCls}`}
              >
                {cell.value}
              </div>
              <div className="text-[12.5px] font-medium text-[#475569] mt-2">
                {cell.sub}
              </div>
            </Link>
          );
        })}
      </section>

      {/* Real Analytics Row (8 / 4) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
        {/* Alert Volume Trend Chart */}
        <section className="lg:col-span-8 p360-card p-5 flex flex-col">
          <div className="flex items-center justify-between gap-3 mb-4">
            <div>
              <h2 className="text-[16px] font-bold text-[#0F172A]">Flagged Activity Trend</h2>
              <p className="text-[12.5px] text-[#64748B] mt-0.5">
                Total detections vs high/critical indicators from database logs
              </p>
            </div>
            <div className="inline-flex items-center bg-[#F1F5F9] p-0.5 rounded-md border border-[#E2E8F0]">
              <button
                type="button"
                onClick={() => setTrendMode("daily")}
                className={`px-2.5 py-1 text-[11.5px] font-medium rounded transition cursor-pointer ${
                  trendMode === "daily" ? "bg-white text-[#0F172A] shadow-sm" : "text-[#475569]"
                }`}
              >
                Daily
              </button>
              <button
                type="button"
                onClick={() => setTrendMode("weekly")}
                className={`px-2.5 py-1 text-[11.5px] font-medium rounded transition cursor-pointer ${
                  trendMode === "weekly" ? "bg-white text-[#0F172A] shadow-sm" : "text-[#475569]"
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
                        <stop offset="5%" stopColor="#1D4ED8" stopOpacity={0.14} />
                        <stop offset="95%" stopColor="#1D4ED8" stopOpacity={0.01} />
                      </linearGradient>
                      <linearGradient id="p360CritFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#DC2626" stopOpacity={0.18} />
                        <stop offset="95%" stopColor="#DC2626" stopOpacity={0.01} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                    <XAxis
                      dataKey="date"
                      tick={{ fontSize: 10.5, fill: "#64748B" }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <YAxis
                      allowDecimals={false}
                      tick={{ fontSize: 10.5, fill: "#64748B" }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: "#0F172A",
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
                      stroke="#1D4ED8"
                      strokeWidth={2}
                      fill="url(#p360TotalFill)"
                    />
                    <Area
                      type="monotone"
                      dataKey="high_critical"
                      name="High / Critical"
                      stroke="#DC2626"
                      strokeWidth={1.75}
                      fill="url(#p360CritFill)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              ) : (
                <div className="h-full flex items-center justify-center text-[13.5px] font-medium text-[#64748B]">
                  No daily trend points in this window.
                </div>
              )
            ) : weeklyData.length > 0 ? (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={weeklyData} margin={{ top: 6, right: 8, left: -24, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                  <XAxis
                    dataKey="week"
                    tick={{ fontSize: 10.5, fill: "#64748B" }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <YAxis
                    allowDecimals={false}
                    tick={{ fontSize: 10.5, fill: "#64748B" }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: "#0F172A",
                      border: "none",
                      borderRadius: "8px",
                      fontSize: "12px",
                      color: "#FFFFFF",
                    }}
                  />
                  <Bar dataKey="count" name="Weekly Detections" fill="#1D4ED8" radius={[4, 4, 0, 0]} />
                </BarChart>
              </ResponsiveContainer>
            ) : (
              <div className="h-full flex items-center justify-center text-[12.5px] text-[#64748B]">
                No weekly trend points in this window.
              </div>
            )}
          </div>
        </section>

        {/* Category-Wise Incident & Detection Reports */}
        <section className="lg:col-span-4 p360-card p-5 flex flex-col">
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-[16px] font-bold text-[#0F172A]">By Category</h2>
            <Link
              href="/reports"
              className="text-[11.5px] font-medium text-[#475569] hover:text-[#0F172A] inline-flex items-center gap-1"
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
                      <span className="font-medium text-[#1E293B] truncate">{cat.category}</span>
                      <span className="font-mono text-[11.5px] font-semibold text-[#0F172A] tabular-nums shrink-0">
                        {cat.count}{incMatch ? ` (${incMatch.count} cases)` : ""}
                      </span>
                    </div>
                    <div className="h-1.5 w-full bg-[#F1F5F9] rounded-full overflow-hidden">
                      <div
                        style={{ width: `${pct}%` }}
                        className={`h-full rounded-full ${isSevere ? "bg-[#DC2626]" : "bg-[#334155]"}`}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="flex-1 flex items-center justify-center text-[13.5px] font-medium text-[#64748B]">
              No detections logged yet.
            </div>
          )}
        </section>
      </div>

      {/* Main Operational Row (8 / 4) */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left: Priority Review Queue */}
        <section className="lg:col-span-8 p360-card overflow-hidden">
          <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-[16px] font-bold text-[#0F172A] leading-none">
              Priority Review Queue
            </h2>
            <div className="flex items-center gap-3">
              <div className="inline-flex items-center bg-[#F1F5F9] p-0.5 rounded-lg border border-[#E2E8F0] gap-0.5">
                {(["ALL", "CRITICAL", "HIGH"] as const).map((tab) => {
                  const active = alertFilter === tab;
                  const cls =
                    tab === "CRITICAL"
                      ? active
                        ? "bg-[#DC2626] text-white shadow-sm"
                        : "text-[#B91C1C] hover:bg-[#FEF2F2]"
                      : tab === "HIGH"
                        ? active
                          ? "bg-[#D97706] text-white shadow-sm"
                          : "text-[#B45309] hover:bg-[#FFFBEB]"
                        : active
                          ? "bg-white text-[#0F172A] shadow-sm"
                          : "text-[#475569] hover:text-[#0F172A]";
                  const dotCls =
                    tab === "CRITICAL"
                      ? active
                        ? "bg-white"
                        : "bg-[#DC2626]"
                      : tab === "HIGH"
                        ? active
                          ? "bg-white"
                          : "bg-[#D97706]"
                        : "";
                  return (
                    <button
                      key={tab}
                      type="button"
                      onClick={() => setAlertFilter(tab)}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-[11.5px] font-bold rounded-md transition cursor-pointer leading-none ${cls}`}
                    >
                      {dotCls && <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotCls}`} />}
                      {tab === "ALL" ? "All" : tab[0] + tab.slice(1).toLowerCase()}
                    </button>
                  );
                })}
              </div>
              <Link
                href="/alerts"
                className="text-[12px] font-semibold text-[#1D4ED8] hover:text-[#1E40AF] inline-flex items-center gap-1 whitespace-nowrap"
              >
                Open queue <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
          </div>

          {visibleAlerts.length > 0 ? (
            <div className="divide-y divide-[#F1F5F9]">
              {visibleAlerts.slice(0, 6).map((item) => (
                <Link
                  key={item.id}
                  href="/alerts"
                  className="group px-5 py-3.5 flex items-start justify-between gap-4 hover:bg-[#F8FAFC] transition-colors"
                >
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <span
                      className={`mt-1.5 w-2 h-2 rounded-full shrink-0 ${priorityDotColor(item.priority)}`}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[13px] font-semibold text-[#0F172A] truncate">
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
                        <p className="text-[14px] font-medium text-[#1E293B] mt-1 line-clamp-1 leading-snug">
                          “{item.excerpt}”
                        </p>
                      )}
                      <div className="text-[11px] text-[#64748B] mt-1 flex items-center gap-2 font-mono tabular-nums">
                        <span>{item.alert_code}</span>
                        <span>·</span>
                        <span>{formatDateTime(item.created_at)}</span>
                      </div>
                    </div>
                  </div>
                  <span className="text-[11.5px] font-medium text-[#64748B] group-hover:text-[#0F172A] inline-flex items-center gap-0.5 shrink-0 pt-1 transition-colors">
                    Review <ChevronRight className="w-3.5 h-3.5" />
                  </span>
                </Link>
              ))}
            </div>
          ) : (
            <div className="p-10 text-center">
              <ShieldCheck className="w-6 h-6 text-[#059669] mx-auto mb-2" />
              <div className="text-[15px] font-bold text-[#0F172A]">Queue is clear</div>
              <p className="text-[13.5px] text-[#64748B] mt-1">
                No {alertFilter === "ALL" ? "" : alertFilter.toLowerCase() + " "}alerts awaiting officer review.
              </p>
            </div>
          )}
        </section>

        {/* Right Column: Clean Dispatch + Recent Audio + Patterns + Activity */}
        <div className="lg:col-span-4 space-y-5">
          {/* Clean Officer Quick Actions */}
          <section className="p360-card overflow-hidden">
            <div className="px-4 py-3 border-b border-[#E2E8F0] flex items-center justify-between">
              <h2 className="text-[15px] font-bold text-[#0F172A]">Quick Actions</h2>
              <span className="text-[11.5px] font-medium text-[#64748B]">Shortcuts</span>
            </div>
            <div className="p-2.5 space-y-1.5">
              <Link
                href="/live"
                className="px-3 py-2.5 rounded-lg bg-[#1D4ED8] hover:bg-[#1E40AF] text-white flex items-center justify-between gap-3 transition group"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-8 h-8 rounded-md bg-white/[0.16] flex items-center justify-center shrink-0">
                    <Radio className="w-4 h-4 text-white" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-bold leading-snug">Live Call Monitor</div>
                    <div className="text-[12px] text-[#DBEAFE] leading-snug">Monitor active booth calls</div>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-[#BFDBFE] group-hover:translate-x-0.5 group-hover:text-white transition shrink-0" />
              </Link>

              <Link
                href="/recordings?upload=1"
                className="px-3 py-2.5 rounded-lg border border-[#E2E8F0] hover:border-[#CBD5E1] hover:bg-[#F8FAFC] flex items-center justify-between gap-3 transition group"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-8 h-8 rounded-md bg-[#F1F5F9] text-[#0F172A] flex items-center justify-center shrink-0">
                    <Upload className="w-4 h-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-bold text-[#0F172A] leading-snug">Upload Recording</div>
                    <div className="text-[12px] text-[#64748B] leading-snug">Transcribe &amp; screen audio</div>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-[#94A3B8] group-hover:translate-x-0.5 group-hover:text-[#0F172A] transition shrink-0" />
              </Link>

              <Link
                href="/visits"
                className="px-3 py-2.5 rounded-lg border border-[#E2E8F0] hover:border-[#CBD5E1] hover:bg-[#F8FAFC] flex items-center justify-between gap-3 transition group"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-8 h-8 rounded-md bg-[#F1F5F9] text-[#0F172A] flex items-center justify-center shrink-0">
                    <UserCheck className="w-4 h-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-bold text-[#0F172A] leading-snug">Visits &amp; Duty</div>
                    <div className="text-[12px] text-[#64748B] leading-snug">Allot rooms &amp; constables</div>
                  </div>
                </div>
                <ChevronRight className="w-4 h-4 text-[#94A3B8] group-hover:translate-x-0.5 group-hover:text-[#0F172A] transition shrink-0" />
              </Link>

              <Link
                href="/alerts"
                className="px-3 py-2.5 rounded-lg border border-[#E2E8F0] hover:border-[#FECACA] hover:bg-[#FEF2F2]/50 flex items-center justify-between gap-3 transition group"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <span className="w-8 h-8 rounded-md bg-[#FEF2F2] text-[#DC2626] flex items-center justify-center shrink-0">
                    <AlertTriangle className="w-4 h-4" />
                  </span>
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-bold text-[#0F172A] leading-snug">Review Alerts</div>
                    <div className="text-[12px] text-[#64748B] leading-snug">Check flagged conversations</div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  {pendingAlerts > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-[#DC2626] text-white text-[10.5px] font-semibold tabular-nums">
                      {pendingAlerts}
                    </span>
                  )}
                  <ChevronRight className="w-4 h-4 text-[#94A3B8] group-hover:translate-x-0.5 group-hover:text-[#DC2626] transition" />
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
            <div className="px-4 py-3 border-b border-[#E2E8F0] flex items-center justify-between">
              <h2 className="text-[14.5px] font-bold text-[#0F172A]">Recent Audio</h2>
              <Link
                href="/recordings"
                className="text-[11.5px] font-medium text-[#475569] hover:text-[#0F172A] inline-flex items-center gap-0.5"
              >
                All <ArrowRight className="w-3 h-3" />
              </Link>
            </div>
            {recentRecordings.length > 0 ? (
              <div className="divide-y divide-[#F1F5F9]">
                {recentRecordings.slice(0, 4).map((rec) => (
                  <Link
                    key={rec.id}
                    href={`/recordings/${rec.id}`}
                    className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-[#F8FAFC] transition"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <FileAudio className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                      <div className="min-w-0">
                        <div className="text-[12.5px] font-medium text-[#0F172A] truncate">
                          {rec.original_filename}
                        </div>
                        <div className="text-[11px] text-[#64748B] font-mono tabular-nums">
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
              <div className="p-6 text-center text-[13px] text-[#64748B]">No recordings uploaded yet.</div>
            )}
          </section>

          {/* Cross-Visit Patterns (only when present) */}
          {hasPatterns && (
            <section className="p360-card overflow-hidden">
              <div className="px-4 py-3 border-b border-[#E2E8F0] flex items-center justify-between">
                <h2 className="text-[12.5px] font-semibold text-[#0F172A]">Cross-Visit Patterns</h2>
                <Link
                  href="/reports/handover"
                  className="text-[11.5px] font-medium text-[#475569] hover:text-[#0F172A]"
                >
                  Handover
                </Link>
              </div>
              <div className="divide-y divide-[#F1F5F9] text-[12px]">
                {patterns?.shared_visitors.slice(0, 2).map((sv) => (
                  <div key={sv.visitor_code} className="px-4 py-2.5 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-medium text-[#0F172A] truncate">
                        {sv.visitor_name} · {sv.distinct_prisoners} prisoners
                      </div>
                      <div className="text-[11px] text-[#64748B] truncate">{sv.prisoners.join(", ")}</div>
                    </div>
                    <span className="text-[10.5px] font-semibold text-[#D97706] bg-[#FFFAEB] border border-[#FEDF89] px-1.5 py-0.5 rounded-full shrink-0">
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
                      <div className="font-medium text-[#0F172A] truncate">
                        {rp.prisoner_code} · {rp.category_name}
                      </div>
                      <div className="text-[11px] text-[#64748B]">{rp.prisoner_name}</div>
                    </div>
                    <span className="text-[10.5px] font-semibold text-[#DC2626] bg-[#FEF2F2] border border-[#FECACA] px-1.5 py-0.5 rounded-full shrink-0">
                      {rp.count}×
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}

        </div>
      </div>
    </div>
  );
}
