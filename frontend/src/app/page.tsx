"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  AudioWaveform,
  Building2,
  Calendar,
  Clock,
  FileAudio,
  Gavel,
  Plus,
  Radio,
  Scale,
  ShieldAlert,
  ShieldCheck,
  Upload,
  UserCheck,
  Users,
} from "lucide-react";
import { apiFetch } from "@/lib/api";
import { formatDateTime, formatDuration } from "@/lib/format";
import { PriorityBadge, StatusBadge } from "@/components/Badges";
import type { AlertItem, AudioSource, AuditLogItem, IncidentItem, Recording } from "@/types";

interface OverviewResponse {
  metrics: {
    total_recordings: number;
    active_live_sessions: number;
    pending_officer_reviews: number;
    flagged_segments: number;
    open_incidents: number;
  };
  category_distribution?: Array<{ category: string; count: number }>;
  recent_alerts: AlertItem[];
  recent_incidents: IncidentItem[];
  recent_recordings: Recording[];
  audio_sources: AudioSource[];
  recent_audit_logs: AuditLogItem[];
}

interface IntelligenceStatus {
  asr?: { provider?: string; model_size?: string; mode?: string };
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

/** Isolated leaf clock so the dashboard never re-renders every second. */
function LiveIstClock() {
  const [text, setText] = useState("—");
  useEffect(() => {
    const tick = () => {
      const d = new Date();
      const datePart = d.toLocaleDateString("en-GB", { day: "2-digit", month: "short" });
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

export default function OperationsDashboardPage() {
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [intel, setIntel] = useState<IntelligenceStatus | null>(null);
  const [patterns, setPatterns] = useState<PatternResponse | null>(null);
  const [liveStrip, setLiveStrip] = useState<LiveStripData | null>(null);
  const [prisons, setPrisons] = useState<PrisonItem[]>([]);
  const [prisoners, setPrisoners] = useState<PrisonerItem[]>([]);
  const [selectedFacility, setSelectedFacility] = useState("ALL");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    Promise.all([
      apiFetch<OverviewResponse>("/dashboard/overview"),
      apiFetch<PrisonItem[]>("/prisons").catch(() => []),
      apiFetch<PrisonerItem[]>("/prisoners").catch(() => []),
      apiFetch<IntelligenceStatus>("/intelligence/status").catch(() => null),
      apiFetch<PatternResponse>("/intelligence/patterns").catch(() => null),
      apiFetch<LiveStripData>("/reports/shift-handover").catch(() => null),
    ])
      .then(([ov, pr, ps, st, pat, strip]) => {
        if (!active) return;
        setOverview(ov);
        setPrisons(Array.isArray(pr) ? pr : []);
        setPrisoners(Array.isArray(ps) ? ps : []);
        setIntel(st);
        setPatterns(pat);
        setLiveStrip(strip);
        setError("");
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "Unable to load dashboard data.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const filteredPrisoners = useMemo(
    () => (selectedFacility === "ALL" ? prisoners : prisoners.filter((p) => p.prison_id === selectedFacility)),
    [prisoners, selectedFacility]
  );

  const metrics = overview?.metrics;
  const activeFacilities = prisons.filter((p) => p.is_active).length;
  const activePrisoners = filteredPrisoners.filter((p) => p.record_status === "ACTIVE").length;
  const totalSources = overview?.audio_sources?.length ?? 0;
  const readySources =
    overview?.audio_sources?.filter((s) => s.health_status === "READY" || s.health_status === "ACTIVE").length ?? 0;

  const recentAlerts = overview?.recent_alerts ?? [];
  const recentRecordings = overview?.recent_recordings ?? [];
  const recentAuditLogs = overview?.recent_audit_logs ?? [];
  const categories = [...(overview?.category_distribution ?? [])].sort((a, b) => b.count - a.count);
  const maxCatCount = categories.reduce((m, c) => Math.max(m, c.count), 1);

  const pendingAlerts = metrics?.pending_officer_reviews ?? 0;
  const asrLabel = intel?.asr?.provider
    ? intel.asr.provider === "sarvam"
      ? `Sarvam AI · ${intel.asr.model_size || "saaras:v4"}`
      : `${intel.asr.provider} · ${intel.asr.model_size || "local"}`
    : "ASR Ready";

  const kpis = [
    {
      label: "Pending Alerts",
      value: loading ? "—" : pendingAlerts,
      sub: pendingAlerts > 0 ? "Needs review" : "Queue clear",
      href: "/alerts",
      icon: AlertTriangle,
      bar: pendingAlerts > 0 ? "from-rose-500 to-red-600" : "from-slate-300 to-slate-400",
      valCls: pendingAlerts > 0 ? "text-red-600" : "text-[#0B1120]",
    },
    {
      label: "Open Cases",
      value: loading ? "—" : metrics?.open_incidents ?? 0,
      sub: `${metrics?.flagged_segments ?? 0} flagged`,
      href: "/incidents",
      icon: Gavel,
      bar: "from-amber-400 to-[#D4A843]",
      valCls: "text-[#0B1120]",
    },
    {
      label: "Recordings",
      value: loading ? "—" : metrics?.total_recordings ?? 0,
      sub: `${metrics?.active_live_sessions ?? 0} live`,
      href: "/recordings",
      icon: FileAudio,
      bar: "from-blue-500 to-indigo-500",
      valCls: "text-[#0B1120]",
    },
    {
      label: "Prisoners",
      value: loading ? "—" : filteredPrisoners.length,
      sub: `${activePrisoners} active`,
      href: "/prisoners",
      icon: Users,
      bar: "from-slate-600 to-slate-800",
      valCls: "text-[#0B1120]",
    },
    {
      label: "Facilities",
      value: loading ? "—" : activeFacilities,
      sub: `${readySources}/${totalSources} sources`,
      href: "/admin",
      icon: Building2,
      bar: "from-emerald-500 to-teal-600",
      valCls: "text-[#0B1120]",
    },
  ];

  return (
    <div className="space-y-5">
      {/* Executive Gradient Hero */}
      <section className="p360-hero-gradient rounded-2xl text-white border border-white/10 shadow-[0_18px_40px_-24px_rgba(11,17,32,0.7)] px-6 py-6 sm:px-7 sm:py-7">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-5">
          <div className="space-y-2 max-w-xl">
            <h1 className="font-display text-[26px] sm:text-[30px] font-bold tracking-[-0.03em] text-white">
              Operations Command
            </h1>
            <p className="text-[13.5px] text-slate-300 leading-relaxed">
              Multilingual voice intelligence, tamper-evident custody, and live visit monitoring.
            </p>
            <div className="pt-1 flex flex-wrap items-center gap-2 text-[11.5px]">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/[0.08] border border-white/10 text-slate-100 font-medium">
                <AudioWaveform className="w-3.5 h-3.5 text-[#E5B84B]" />
                {asrLabel}
              </span>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#D4A843]/15 border border-[#D4A843]/30 text-[#F6DE99] font-medium">
                <ShieldCheck className="w-3.5 h-3.5" />
                Human Review Required
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <div className="inline-flex items-center gap-2 px-3 py-2 bg-white/[0.07] border border-white/15 rounded-lg text-[12px] font-medium text-slate-100">
              <Calendar className="w-3.5 h-3.5 text-[#E5B84B]" />
              <LiveIstClock />
            </div>

            {prisons.length > 0 && (
              <select
                value={selectedFacility}
                onChange={(e) => setSelectedFacility(e.target.value)}
                aria-label="Filter by facility"
                className="px-3 py-2 bg-white/[0.07] border border-white/15 rounded-lg text-[12px] font-medium text-white focus:outline-none focus:border-[#D4A843]"
              >
                <option value="ALL" className="text-[#0B1120]">All Facilities ({prisons.length})</option>
                {prisons.map((p) => (
                  <option key={p.id} value={p.id} className="text-[#0B1120]">
                    {p.name}
                  </option>
                ))}
              </select>
            )}

            <Link
              href="/reports/handover"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-[12px] font-medium bg-white/[0.08] border border-white/15 text-white hover:bg-white/[0.14] transition"
            >
              Shift Handover
            </Link>

            <Link
              href="/visits/allot"
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-[12.5px] font-semibold bg-gradient-to-r from-[#E5B84B] to-[#C9962B] text-[#05070B] hover:brightness-105 transition"
            >
              <Plus className="w-4 h-4" /> Book Visit
            </Link>
          </div>
        </div>
      </section>

      {error && (
        <div className="p-3.5 bg-red-50 border border-red-200 rounded-xl text-[13px] text-red-700 flex items-center justify-between gap-3">
          <span>{error}</span>
          <Link href="/admin" className="text-[12px] font-semibold underline shrink-0">
            System Check
          </Link>
        </div>
      )}

      {liveStrip && (liveStrip.active_live_calls.length > 0 || liveStrip.overdue_unacknowledged.length > 0) && (
        <section className="flex flex-wrap items-center gap-2.5">
          {liveStrip.active_live_calls.slice(0, 3).map((c) => (
            <Link
              key={c.assignment_code}
              href={`/visits/call/${c.assignment_id}`}
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-700 text-white text-[12px] font-semibold shadow-sm hover:brightness-105"
            >
              <Radio className="w-3.5 h-3.5" />
              <span>Live Call: {c.prisoner_name} ↔ {c.visitor_name} (Room {c.room_number})</span>
            </Link>
          ))}
          {liveStrip.overdue_unacknowledged.slice(0, 2).map((u) => (
            <Link
              key={u.id}
              href="/visits"
              className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-[12px] font-semibold"
            >
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
              <span>{u.constable_name} unack&apos;d ({u.minutes_waiting}m)</span>
            </Link>
          ))}
        </section>
      )}

      {/* Gradient-Accented KPI Cards */}
      <section className="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
        {kpis.map((k) => {
          const Icon = k.icon;
          return (
            <Link
              key={k.label}
              href={k.href}
              className="p360-card overflow-hidden hover:border-slate-300 transition-colors group"
            >
              <div className={`h-1 w-full bg-gradient-to-r ${k.bar}`} />
              <div className="p-4">
                <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-[0.06em] text-slate-500">
                  <span>{k.label}</span>
                  <Icon className="w-3.5 h-3.5 text-slate-400 group-hover:text-[#0B1120] transition-colors" />
                </div>
                <div className={`font-display text-[28px] font-bold tabular-nums leading-none mt-2 ${k.valCls}`}>
                  {k.value}
                </div>
                <div className="text-[11.5px] text-slate-500 mt-1.5">{k.sub}</div>
              </div>
            </Link>
          );
        })}
      </section>

      {/* Main Clean 2-Column Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left (7 cols): Priority Alerts + Detection Distribution */}
        <div className="lg:col-span-7 space-y-5">
          <section className="p360-card overflow-hidden">
            <div className="px-5 py-3.5 bg-gradient-to-r from-red-50/80 via-white to-white border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-red-900">
                <ShieldAlert className="w-4 h-4 text-red-600" />
                <span>Priority Review Alerts</span>
              </div>
              <Link href="/alerts" className="text-[12px] font-medium text-slate-700 hover:text-black inline-flex items-center gap-1">
                View all <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>

            {recentAlerts.length > 0 ? (
              <div className="divide-y divide-slate-100">
                {recentAlerts.slice(0, 5).map((item) => (
                  <Link
                    key={item.id}
                    href="/alerts"
                    className="px-5 py-3.5 flex items-start justify-between gap-4 hover:bg-slate-50/80 transition-colors"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-semibold text-[#0B1120] leading-snug truncate">
                        {cleanAlertSummary(item.summary)}
                      </div>
                      {item.excerpt && (
                        <p className="text-[12px] text-slate-600 mt-0.5 line-clamp-1">“{item.excerpt}”</p>
                      )}
                      <div className="text-[11px] text-slate-400 mt-1 flex items-center gap-2 font-mono">
                        <span>{item.alert_code}</span>
                        <span>·</span>
                        <span>{formatDateTime(item.created_at)}</span>
                      </div>
                    </div>
                    <PriorityBadge priority={item.priority} />
                  </Link>
                ))}
              </div>
            ) : (
              <div className="p-8 text-center">
                <ShieldCheck className="w-7 h-7 text-emerald-600 mx-auto mb-2" />
                <div className="text-[13.5px] font-semibold text-[#0B1120]">No pending alerts</div>
                <p className="text-[12px] text-slate-500 mt-1">Flagged speech appears here automatically.</p>
              </div>
            )}
          </section>

          <section className="p360-card overflow-hidden">
            <div className="px-5 py-3.5 bg-slate-50/70 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-[#0B1120]">
                <Scale className="w-4 h-4 text-amber-600" />
                <span>Detection Distribution</span>
              </div>
              <Link href="/reports" className="text-[12px] font-medium text-slate-700 hover:text-black inline-flex items-center gap-1">
                Reports <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>

            {categories.length > 0 ? (
              <div className="p-5 space-y-3.5">
                {categories.slice(0, 5).map((cat) => {
                  const pct = Math.max(5, Math.round((cat.count / maxCatCount) * 100));
                  const isHigh = /threat|escape|violence/i.test(cat.category);
                  return (
                    <div key={cat.category} className="space-y-1.5">
                      <div className="flex items-center justify-between text-[12.5px]">
                        <span className="font-medium text-slate-800 truncate pr-3">{cat.category}</span>
                        <span className="font-mono text-[12px] font-semibold text-[#0B1120] tabular-nums">
                          {cat.count}
                        </span>
                      </div>
                      <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden">
                        <div
                          style={{ width: `${pct}%` }}
                          className={`h-full rounded-full ${
                            isHigh
                              ? "bg-gradient-to-r from-rose-500 to-red-600"
                              : "bg-gradient-to-r from-slate-700 to-blue-600"
                          }`}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="p-7 text-center text-[12px] text-slate-500">
                No detections logged yet.
              </div>
            )}
          </section>
        </div>

        {/* Right (5 cols): Quick Actions + Recent Audio + Recent Operations */}
        <div className="lg:col-span-5 space-y-5">
          <section className="p360-card p-4 grid grid-cols-2 gap-2.5">
            <Link
              href="/live"
              className="p360-btn-primary col-span-2 inline-flex items-center justify-center gap-2 px-4 py-2.5 text-[13px] font-semibold text-white rounded-lg transition"
            >
              <Radio className="w-4 h-4 text-[#E5B84B]" /> Open Live Monitoring
            </Link>
            <Link
              href="/visits"
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-[12.5px] font-medium bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-900 rounded-lg transition-colors"
            >
              <UserCheck className="w-3.5 h-3.5" /> Visits &amp; Calls
            </Link>
            <Link
              href="/recordings"
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-[12.5px] font-medium bg-slate-50 hover:bg-slate-100 border border-slate-200 text-slate-900 rounded-lg transition-colors"
            >
              <Upload className="w-3.5 h-3.5" /> Upload Audio
            </Link>
          </section>

          <section className="p360-card overflow-hidden">
            <div className="px-5 py-3.5 bg-slate-50/70 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-[#0B1120]">
                <FileAudio className="w-4 h-4 text-blue-600" />
                <span>Recent Audio</span>
              </div>
              <Link href="/recordings" className="text-[12px] font-medium text-slate-700 hover:text-black inline-flex items-center gap-1">
                All <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
            {recentRecordings.length > 0 ? (
              <div className="divide-y divide-slate-100">
                {recentRecordings.slice(0, 4).map((rec) => (
                  <Link
                    key={rec.id}
                    href={`/recordings?id=${rec.id}`}
                    className="px-5 py-3 flex items-center justify-between gap-3 hover:bg-slate-50/80 transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium text-[#0B1120] truncate">
                        {rec.original_filename}
                      </div>
                      <div className="text-[11px] text-slate-400 font-mono mt-0.5">
                        {formatDuration(rec.duration_seconds)} ·{" "}
                        {rec.detected_languages.length > 0 ? rec.detected_languages.join(", ") : "Pending"}
                      </div>
                    </div>
                    <StatusBadge status={rec.processing_status} />
                  </Link>
                ))}
              </div>
            ) : (
              <div className="p-7 text-center text-[12px] text-slate-500">
                No recordings uploaded yet.
              </div>
            )}
          </section>

          <section className="p360-card overflow-hidden">
            <div className="px-5 py-3.5 bg-gradient-to-r from-amber-50/70 via-white to-white border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-amber-950">
                <ShieldAlert className="w-4 h-4 text-amber-600" />
                <span>Cross-Visit Patterns</span>
              </div>
              <Link href="/reports/handover" className="text-[12px] font-medium text-slate-700 hover:text-black inline-flex items-center gap-1">
                Handover <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
            {patterns && (patterns.shared_visitors.length > 0 || patterns.repeat_prisoner_patterns.length > 0) ? (
              <div className="divide-y divide-slate-100 text-[12px]">
                {patterns.shared_visitors.slice(0, 3).map((sv) => (
                  <div key={sv.visitor_code} className="px-5 py-3 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-[#0B1120] truncate">
                        {sv.visitor_name} ({sv.distinct_prisoners} prisoners)
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">{sv.prisoners.join(" · ")}</div>
                    </div>
                    <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 font-semibold text-[10.5px] shrink-0">
                      {sv.visit_count} visits
                    </span>
                  </div>
                ))}
                {patterns.repeat_prisoner_patterns.slice(0, 3).map((rp) => (
                  <div key={`${rp.prisoner_code}-${rp.category_name}`} className="px-5 py-3 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-semibold text-[#0B1120] truncate">
                        {rp.prisoner_code} · {rp.category_name}
                      </div>
                      <div className="text-[11px] text-slate-500">{rp.prisoner_name}</div>
                    </div>
                    <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-800 font-semibold text-[10.5px] shrink-0">
                      {rp.count}× flagged
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-6 text-center text-[12px] text-slate-500">
                No shared visitors or repeat threat patterns detected yet.
              </div>
            )}
          </section>

          <section className="p360-card overflow-hidden">
            <div className="px-5 py-3.5 bg-slate-50/70 border-b border-slate-200 flex items-center justify-between">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-[#0B1120]">
                <Clock className="w-4 h-4 text-slate-600" />
                <span>Recent Activity</span>
              </div>
              <Link href="/admin?tab=audit" className="text-[12px] font-medium text-slate-700 hover:text-black inline-flex items-center gap-1">
                Audit log <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
            {recentAuditLogs.length > 0 ? (
              <div className="divide-y divide-slate-100">
                {recentAuditLogs.slice(0, 4).map((log) => (
                  <div
                    key={log.id}
                    className="px-5 py-2.5 flex items-center justify-between gap-3 text-[12px]"
                  >
                    <div className="font-medium text-slate-800 truncate">
                      {log.action.replace(/_/g, " ")}
                    </div>
                    <div className="text-[11px] text-slate-400 tabular-nums whitespace-nowrap">
                      {formatDateTime(log.created_at)}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-6 text-center text-[12px] text-slate-500">No recent activity.</div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
