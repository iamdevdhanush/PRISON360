"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BarChart3,
  CheckCircle2,
  Clock,
  FileAudio,
  Flag,
  Radio,
  RefreshCw,
  ScrollText,
  ShieldAlert,
} from "lucide-react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { apiFetch, getStoredToken, WS_BASE } from "@/lib/api";
import { formatDateTime, formatDuration } from "@/lib/format";
import { PriorityBadge, StatusBadge } from "@/components/Badges";
import type { AlertItem, AuditLogItem, Recording } from "@/types";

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
  priority_distribution?: Array<{ priority: string; count: number }>;
  daily_trends?: Array<{ date: string; total: number; high_critical: number }>;
  weekly_trends?: Array<{ week: string; count: number }>;
  recent_alerts: AlertItem[];
  pending_review_items?: AlertItem[];
  recent_flagged_conversations?: Recording[];
  active_live_calls?: ActiveCallItem[];
  recent_recordings: Recording[];
  recent_audit_logs: AuditLogItem[];
}

const PRIORITY_COLORS: Record<string, string> = {
  CRITICAL: "#B33A3A",
  HIGH: "#C87D20",
  MEDIUM: "#4A5D3F",
  LOW: "#6B8E78",
};

export default function CentralizedMonitoringDashboard() {
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [days, setDays] = useState<string>("30");
  const [category, setCategory] = useState<string>("ALL");
  const [trendMode, setTrendMode] = useState<"daily" | "weekly">("daily");
  const [wsLive, setWsLive] = useState(false);

  const loadDashboard = useCallback(async () => {
    try {
      const p = new URLSearchParams();
      if (days && days !== "all") p.set("days", days);
      if (category && category !== "ALL") p.set("category", category);
      const res = await apiFetch<OverviewResponse>(`/dashboard/overview?${p.toString()}`);
      setData(res);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load live dashboard metrics.");
    } finally {
      setLoading(false);
    }
  }, [days, category]);

  useEffect(() => {
    setLoading(true);
    loadDashboard();
  }, [loadDashboard]);

  // Real-time WebSocket updates when recordings finish, live calls change, or alerts are reviewed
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
      ws.onmessage = () => {
        void loadDashboard();
      };
      ws.onclose = () => {
        setWsLive(false);
        if (!closed) retry = setTimeout(connect, 3000);
      };
    };
    connect();
    const poll = setInterval(loadDashboard, 20000);
    return () => {
      closed = true;
      clearInterval(poll);
      if (retry) clearTimeout(retry);
      if (ws) ws.close();
    };
  }, [loadDashboard]);

  const m = data?.metrics;
  const catData = data?.category_distribution || [];
  const prioData = (data?.priority_distribution || []).filter((p) => p.count > 0);
  const dailyData = data?.daily_trends || [];
  const weeklyData = data?.weekly_trends || [];
  const pendingItems = data?.pending_review_items || data?.recent_alerts || [];
  const flaggedConvs = data?.recent_flagged_conversations || [];
  const activeCalls = data?.active_live_calls || [];
  const auditLogs = data?.recent_audit_logs || [];
  const reports = data?.recent_recordings || [];
  const categories = data?.available_categories || [];

  return (
    <div className="space-y-6">
      {/* Header + Date-Range & Category Filters */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-canvas-border pb-4">
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-secondary">
            Module 5 · Centralized Command &amp; Compliance Overview
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink mt-1">
            Monitoring Dashboard
          </h1>
          <p className="text-[13px] text-ink-secondary mt-0.5">
            Live database metrics across recorded audio, active calls, AI detections, and officer reviews.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`px-2.5 py-1.5 rounded-sm border text-[11.5px] font-medium inline-flex items-center gap-1.5 ${
              wsLive
                ? "bg-[#EAF3ED] border-[#B6D6C1] text-[#254C33]"
                : "bg-white border-canvas-border text-ink-secondary"
            }`}
          >
            <Activity className="w-3.5 h-3.5" />
            {wsLive ? "Live Alerts Connected" : "Disconnected — Reconnecting…"}
          </span>

          <select
            value={days}
            onChange={(e) => setDays(e.target.value)}
            aria-label="Date range"
            className="px-2.5 py-1.5 bg-white border border-canvas-border rounded-sm text-[12.5px]"
          >
            <option value="7">Last 7 Days</option>
            <option value="30">Last 30 Days</option>
            <option value="90">Last 90 Days</option>
            <option value="all">All Time</option>
          </select>

          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            aria-label="Category filter"
            className="px-2.5 py-1.5 bg-white border border-canvas-border rounded-sm text-[12.5px]"
          >
            <option value="ALL">All Categories</option>
            {categories.map((c) => (
              <option key={c.code} value={c.code}>
                {c.name}
              </option>
            ))}
          </select>

          <button
            type="button"
            onClick={() => loadDashboard()}
            className="p-2 bg-white border border-canvas-border hover:border-obsidian rounded-sm text-ink-secondary"
            title="Refresh dashboard"
            aria-label="Refresh dashboard"
          >
            <RefreshCw className="w-4 h-4" />
          </button>
        </div>
      </div>

      {error && (
        <div className="p-3.5 bg-critical-soft border border-critical/35 rounded-sm text-[13px] text-critical-dark flex items-center justify-between gap-2">
          <span>{error}</span>
          <button type="button" onClick={loadDashboard} className="underline font-semibold text-[12px]">
            Retry
          </button>
        </div>
      )}

      {/* 6 Real-Time Statistics Cards */}
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3.5">
        {[
          {
            label: "Recordings Analysed",
            value: m?.analysed_recordings ?? m?.total_recordings ?? 0,
            sub: `${m?.total_recordings ?? 0} total uploaded`,
            icon: FileAudio,
            href: "/recordings",
            accent: "text-ink",
          },
          {
            label: "Active Live Calls",
            value: m?.active_live_sessions ?? 0,
            sub: "Connected now",
            icon: Radio,
            href: "/live",
            accent: (m?.active_live_sessions ?? 0) > 0 ? "text-[#254C33]" : "text-ink",
          },
          {
            label: "Flagged Conversations",
            value: m?.total_flagged_conversations ?? 0,
            sub: `${m?.flagged_segments ?? 0} flagged segments`,
            icon: Flag,
            href: "/intelligence",
            accent: "text-ink",
          },
          {
            label: "Pending Reviews",
            value: m?.pending_officer_reviews ?? 0,
            sub: "Awaiting officer",
            icon: Clock,
            href: "/alerts",
            accent: (m?.pending_officer_reviews ?? 0) > 0 ? "text-[#8A4D09]" : "text-ink",
          },
          {
            label: "High-Priority Alerts",
            value: m?.high_priority_alerts ?? 0,
            sub: "High & Critical open",
            icon: AlertTriangle,
            href: "/alerts?priority=HIGH",
            accent: (m?.high_priority_alerts ?? 0) > 0 ? "text-critical-dark" : "text-ink",
          },
          {
            label: "Resolved Alerts",
            value: m?.resolved_alerts ?? 0,
            sub: "Reviewed / Dismissed",
            icon: CheckCircle2,
            href: "/alerts?status=RESOLVED",
            accent: "text-[#254C33]",
          },
        ].map((card) => {
          const Icon = card.icon;
          return (
            <Link
              key={card.label}
              href={card.href}
              className="bg-white border border-canvas-border hover:border-obsidian/50 rounded-sm p-4 transition-colors flex flex-col justify-between gap-2"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-ink-secondary leading-tight">
                  {card.label}
                </span>
                <Icon className="w-4 h-4 text-ink-tertiary shrink-0" />
              </div>
              <div className={`text-[26px] font-semibold tabular-nums leading-none ${card.accent}`}>
                {loading && !data ? "—" : card.value}
              </div>
              <div className="text-[11px] text-ink-tertiary truncate">{card.sub}</div>
            </Link>
          );
        })}
      </div>

      {/* Charts Row: Category Bar + Daily/Weekly Trend + Priority Donut */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* 1. Category-wise Flagged Conversations */}
        <section className="lg:col-span-5 bg-white border border-canvas-border rounded-sm p-5">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-[14px] font-semibold text-ink flex items-center gap-2">
              <BarChart3 className="w-4 h-4 text-obsidian" /> Category-wise Flags
            </h2>
          </div>
          {catData.length === 0 ? (
            <div className="h-56 flex items-center justify-center text-[12.5px] text-ink-tertiary">
              No flagged detections in this period.
            </div>
          ) : (
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={catData} layout="vertical" margin={{ left: 10, right: 16 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#ECE9DC" />
                  <XAxis type="number" allowDecimals={false} tick={{ fontSize: 11, fill: "#525E49" }} />
                  <YAxis
                    type="category"
                    dataKey="category"
                    width={130}
                    tick={{ fontSize: 11, fill: "#1D2418" }}
                  />
                  <Tooltip />
                  <Bar dataKey="count" fill="#4A5D3F" radius={[0, 2, 2, 0]} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>

        {/* 2. Daily & Weekly Alert Trends */}
        <section className="lg:col-span-4 bg-white border border-canvas-border rounded-sm p-5">
          <div className="flex items-center justify-between gap-2 mb-3">
            <h2 className="text-[14px] font-semibold text-ink">Alert Trends</h2>
            <div className="inline-flex border border-canvas-border rounded-sm overflow-hidden text-[11px] font-medium">
              <button
                type="button"
                onClick={() => setTrendMode("daily")}
                className={`px-2 py-1 ${trendMode === "daily" ? "bg-obsidian text-white" : "bg-white text-ink-secondary"}`}
              >
                Daily
              </button>
              <button
                type="button"
                onClick={() => setTrendMode("weekly")}
                className={`px-2 py-1 ${trendMode === "weekly" ? "bg-obsidian text-white" : "bg-white text-ink-secondary"}`}
              >
                Weekly
              </button>
            </div>
          </div>
          {(trendMode === "daily" ? dailyData : weeklyData).length === 0 ? (
            <div className="h-56 flex items-center justify-center text-[12.5px] text-ink-tertiary">
              No alert trend data for this range yet.
            </div>
          ) : (
            <div className="h-56">
              <ResponsiveContainer width="100%" height="100%">
                {trendMode === "daily" ? (
                  <AreaChart data={dailyData} margin={{ top: 6, right: 10, left: -18, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#ECE9DC" />
                    <XAxis dataKey="date" tick={{ fontSize: 10, fill: "#525E49" }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "#525E49" }} />
                    <Tooltip />
                    <Area type="monotone" dataKey="total" stroke="#4A5D3F" fill="#EFF3EB" strokeWidth={2} />
                    <Area type="monotone" dataKey="high_critical" stroke="#B33A3A" fill="#FCECEC" strokeWidth={1.5} />
                  </AreaChart>
                ) : (
                  <BarChart data={weeklyData} margin={{ top: 6, right: 10, left: -18, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#ECE9DC" />
                    <XAxis dataKey="week" tick={{ fontSize: 10, fill: "#525E49" }} />
                    <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "#525E49" }} />
                    <Tooltip />
                    <Bar dataKey="count" fill="#4A5D3F" radius={[2, 2, 0, 0]} />
                  </BarChart>
                )}
              </ResponsiveContainer>
            </div>
          )}
        </section>

        {/* 3. Alert Priority Distribution */}
        <section className="lg:col-span-3 bg-white border border-canvas-border rounded-sm p-5">
          <h2 className="text-[14px] font-semibold text-ink mb-3">Priority Distribution</h2>
          {prioData.length === 0 ? (
            <div className="h-56 flex items-center justify-center text-[12.5px] text-ink-tertiary">
              No alerts recorded yet.
            </div>
          ) : (
            <div className="h-56 flex flex-col">
              <div className="flex-1 min-h-0">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={prioData}
                      dataKey="count"
                      nameKey="priority"
                      innerRadius={42}
                      outerRadius={68}
                      paddingAngle={2}
                    >
                      {prioData.map((entry) => (
                        <Cell key={entry.priority} fill={PRIORITY_COLORS[entry.priority] || "#737F69"} />
                      ))}
                    </Pie>
                    <Tooltip />
                  </PieChart>
                </ResponsiveContainer>
              </div>
              <div className="flex flex-wrap justify-center gap-x-3 gap-y-1 text-[11px] text-ink-secondary pt-1">
                {prioData.map((p) => (
                  <span key={p.priority} className="inline-flex items-center gap-1">
                    <span
                      className="w-2 h-2 rounded-full"
                      style={{ backgroundColor: PRIORITY_COLORS[p.priority] || "#737F69" }}
                    />
                    {p.priority}: {p.count}
                  </span>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Middle Row: Pending Review Table + Active Live Calls */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Pending Review Table */}
        <section className="lg:col-span-8 bg-white border border-canvas-border rounded-sm overflow-hidden">
          <div className="px-5 py-3.5 border-b border-canvas-border flex items-center justify-between">
            <h2 className="text-[14px] font-semibold text-ink flex items-center gap-2">
              <ShieldAlert className="w-4 h-4 text-critical" /> Pending Officer Reviews
            </h2>
            <Link href="/alerts" className="text-[12px] text-ink-secondary hover:text-ink inline-flex items-center gap-1">
              Open Alerts <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-[12.5px]">
              <thead className="bg-[#FAF6E6] border-b border-canvas-border">
                <tr>
                  <th className="p-3">Alert</th>
                  <th className="p-3">Category</th>
                  <th className="p-3">Priority</th>
                  <th className="p-3">Status</th>
                  <th className="p-3 text-right">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-canvas-border">
                {pendingItems.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="p-8 text-center text-ink-tertiary">
                      No pending reviews in queue.
                    </td>
                  </tr>
                ) : (
                  pendingItems.slice(0, 6).map((a) => (
                    <tr key={a.id} className="hover:bg-[#FAF6E6]/40">
                      <td className="p-3">
                        <Link href="/alerts" className="font-mono text-[11.5px] font-semibold text-obsidian hover:underline">
                          {a.alert_code}
                        </Link>
                        <div className="text-[12px] text-ink-secondary line-clamp-1">“{a.excerpt}”</div>
                      </td>
                      <td className="p-3 text-ink">{a.category_name}</td>
                      <td className="p-3"><PriorityBadge priority={a.priority} /></td>
                      <td className="p-3"><StatusBadge status={a.status} /></td>
                      <td className="p-3 text-right text-[11.5px] text-ink-tertiary tabular-nums">
                        {formatDateTime(a.created_at)}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </section>

        {/* Active Live Calls List */}
        <section className="lg:col-span-4 bg-white border border-canvas-border rounded-sm overflow-hidden flex flex-col">
          <div className="px-5 py-3.5 border-b border-canvas-border flex items-center justify-between">
            <h2 className="text-[14px] font-semibold text-ink flex items-center gap-2">
              <Radio className="w-4 h-4 text-[#254C33]" /> Active Live Calls
            </h2>
            <Link href="/live" className="text-[12px] text-ink-secondary hover:text-ink inline-flex items-center gap-1">
              Monitor <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
          <div className="divide-y divide-canvas-border flex-1">
            {activeCalls.length === 0 ? (
              <div className="p-8 text-center text-[12.5px] text-ink-tertiary">
                No active live calls right now.
              </div>
            ) : (
              activeCalls.map((s) => (
                <div key={s.id} className="px-5 py-3 flex items-center justify-between gap-2 text-[12.5px]">
                  <div className="min-w-0">
                    <div className="font-mono font-semibold text-ink truncate">{s.session_code}</div>
                    <div className="text-[11px] text-ink-tertiary">
                      {s.chunks_received} chunks · {formatDuration(s.duration_seconds)}
                    </div>
                  </div>
                  <StatusBadge status={s.status} />
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {/* Bottom Row: Recent Flagged Conversations + Recent Officer Activity + Historical Reports */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {/* Recent Flagged Conversations */}
        <section className="bg-white border border-canvas-border rounded-sm overflow-hidden">
          <div className="px-5 py-3.5 border-b border-canvas-border flex items-center justify-between">
            <h2 className="text-[14px] font-semibold text-ink">Recent Flagged Conversations</h2>
            <Link href="/recordings" className="text-[12px] text-ink-secondary hover:text-ink">View all</Link>
          </div>
          <div className="divide-y divide-canvas-border">
            {flaggedConvs.length === 0 ? (
              <div className="p-6 text-center text-[12.5px] text-ink-tertiary">
                No flagged conversations yet.
              </div>
            ) : (
              flaggedConvs.slice(0, 5).map((r) => (
                <Link
                  key={r.id}
                  href={`/recordings?id=${r.id}`}
                  className="block px-5 py-3 hover:bg-[#FAF6E6]/40 transition-colors"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-[13px] text-ink truncate">{r.title}</span>
                    <span className="text-[11px] font-mono font-bold text-critical-dark shrink-0">
                      {r.detection_count} flag{r.detection_count !== 1 ? "s" : ""}
                    </span>
                  </div>
                  <div className="text-[11px] text-ink-tertiary font-mono mt-0.5">
                    {r.reference_code} · {formatDuration(r.duration_seconds)}
                  </div>
                </Link>
              ))
            )}
          </div>
        </section>

        {/* Recent Officer Activity */}
        <section className="bg-white border border-canvas-border rounded-sm overflow-hidden">
          <div className="px-5 py-3.5 border-b border-canvas-border flex items-center justify-between">
            <h2 className="text-[14px] font-semibold text-ink flex items-center gap-2">
              <ScrollText className="w-4 h-4 text-ink-secondary" /> Recent Officer Activity
            </h2>
            <Link href="/audit-logs" className="text-[12px] text-ink-secondary hover:text-ink">Audit logs</Link>
          </div>
          <div className="divide-y divide-canvas-border">
            {auditLogs.length === 0 ? (
              <div className="p-6 text-center text-[12.5px] text-ink-tertiary">
                No officer activity logged yet.
              </div>
            ) : (
              auditLogs.slice(0, 5).map((log) => (
                <div key={log.id} className="px-5 py-2.5 text-[12px]">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium text-ink truncate">{log.action.replace(/_/g, " ")}</span>
                    <span className="text-[10.5px] text-ink-tertiary tabular-nums shrink-0">
                      {formatDateTime(log.created_at)}
                    </span>
                  </div>
                  <div className="text-[11px] text-ink-tertiary truncate">
                    {log.actor_email} · {log.resource_type}
                  </div>
                </div>
              ))
            )}
          </div>
        </section>

        {/* Historical Analysis Reports */}
        <section className="bg-white border border-canvas-border rounded-sm overflow-hidden">
          <div className="px-5 py-3.5 border-b border-canvas-border flex items-center justify-between">
            <h2 className="text-[14px] font-semibold text-ink">Historical Analysis Reports</h2>
            <Link href="/reports" className="text-[12px] text-ink-secondary hover:text-ink">Full reports</Link>
          </div>
          <div className="divide-y divide-canvas-border">
            {reports.length === 0 ? (
              <div className="p-6 text-center text-[12.5px] text-ink-tertiary">
                No recordings analysed yet.
              </div>
            ) : (
              reports.slice(0, 5).map((r) => (
                <Link
                  key={r.id}
                  href={`/recordings?id=${r.id}`}
                  className="px-5 py-2.5 flex items-center justify-between gap-2 hover:bg-[#FAF6E6]/40 text-[12px]"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-ink truncate">{r.title}</div>
                    <div className="text-[11px] font-mono text-ink-tertiary">
                      {r.reference_code} · {r.segment_count} segments
                    </div>
                  </div>
                  <StatusBadge status={r.processing_status} />
                </Link>
              ))
            )}
          </div>
        </section>
      </div>
    </div>
  );
}
