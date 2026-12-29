"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  AudioWaveform,
  Building2,
  Calendar,
  Check,
  Clock,
  FileAudio,
  Gavel,
  Lock,
  Plus,
  Radio,
  Scale,
  ShieldAlert,
  ShieldCheck,
  Upload,
  User,
  UserCheck,
  Users,
} from "lucide-react";
import { apiFetch } from "@/lib/api";
import { formatDateTime, formatDuration } from "@/lib/format";
import { PriorityBadge, StatusBadge } from "@/components/Badges";
import { AcousticContours } from "@/components/ui/AbstractPattern";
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
  asr?: { provider?: string; model_size?: string; is_cloud_api?: boolean };
}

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

interface PrisonerItem {
  id: string;
  prisoner_code: string;
  official_ref: string;
  full_name: string;
  prison_id: string;
  prison_name: string;
  prison_code: string;
  block_ward: string;
  admission_date?: string | null;
  record_status: string;
  calling_allowed: boolean;
  contact_count: number;
  approved_contact_count: number;
}

function cleanAlertSummary(raw: string): { title: string; translated: boolean } {
  const translated = /\[en\s+translation\]/i.test(raw);
  const title = raw
    .replace(/\s*\[en\s+translation\]\s*/gi, "")
    .replace(/\s+indicator\s+in\s+/i, " · ")
    .trim();
  return { title, translated };
}

export default function OperationsDashboardPage() {
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [intel, setIntel] = useState<IntelligenceStatus | null>(null);
  const [prisons, setPrisons] = useState<PrisonItem[]>([]);
  const [prisoners, setPrisoners] = useState<PrisonerItem[]>([]);
  const [selectedFacility, setSelectedFacility] = useState("ALL");
  const [selectedPrisonerId, setSelectedPrisonerId] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [nowText, setNowText] = useState("");

  useEffect(() => {
    const updateClock = () => {
      const d = new Date();
      const datePart = d.toLocaleDateString("en-GB", {
        day: "2-digit",
        month: "short",
        year: "numeric",
      });
      const timePart = d.toLocaleTimeString("en-GB", { hour12: false });
      setNowText(`${datePart} · ${timePart} IST`);
    };
    updateClock();
    const timer = setInterval(updateClock, 1000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    let active = true;
    setLoading(true);
    Promise.all([
      apiFetch<OverviewResponse>("/dashboard/overview"),
      apiFetch<PrisonItem[]>("/prisons").catch(() => []),
      apiFetch<PrisonerItem[]>("/prisoners").catch(() => []),
      apiFetch<IntelligenceStatus>("/intelligence/status").catch(() => null),
    ])
      .then(([ov, pr, ps, st]) => {
        if (!active) return;
        setOverview(ov);
        setPrisons(Array.isArray(pr) ? pr : []);
        const pList = Array.isArray(ps) ? ps : [];
        setPrisoners(pList);
        if (pList.length > 0) setSelectedPrisonerId((prev) => prev || pList[0].id);
        setIntel(st);
        setError("");
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : "Unable to load live dashboard data.");
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const filteredPrisoners = useMemo(() => {
    if (selectedFacility === "ALL") return prisoners;
    return prisoners.filter((p) => p.prison_id === selectedFacility);
  }, [prisoners, selectedFacility]);

  const selectedPrisoner = useMemo(() => {
    if (filteredPrisoners.length === 0) return null;
    return filteredPrisoners.find((p) => p.id === selectedPrisonerId) || filteredPrisoners[0];
  }, [filteredPrisoners, selectedPrisonerId]);

  const selectedPrisonObj = useMemo(() => {
    if (selectedFacility === "ALL") return null;
    return prisons.find((p) => p.id === selectedFacility) || null;
  }, [prisons, selectedFacility]);

  const metrics = overview?.metrics;
  const activeFacilities = prisons.filter((p) => p.is_active).length;
  const totalSources = overview?.audio_sources?.length ?? 0;
  const readySources =
    overview?.audio_sources?.filter((s) => s.health_status === "READY" || s.health_status === "ACTIVE").length ?? 0;
  const activePrisoners = filteredPrisoners.filter((p) => p.record_status === "ACTIVE").length;
  const totalOfficers = prisons.reduce((acc, p) => acc + p.officer_count, 0);

  const recentAlerts = overview?.recent_alerts ?? [];
  const recentIncidents = overview?.recent_incidents ?? [];
  const recentRecordings = overview?.recent_recordings ?? [];
  const recentAuditLogs = overview?.recent_audit_logs ?? [];
  const categories = [...(overview?.category_distribution ?? [])].sort((a, b) => b.count - a.count);
  const maxCatCount = categories.reduce((m, c) => Math.max(m, c.count), 1);

  const pendingAlerts = metrics?.pending_officer_reviews ?? 0;
  const asrLabel = intel?.asr?.provider
    ? intel.asr.provider === "sarvam"
      ? `Sarvam AI · ${intel.asr.model_size || "saaras:v4"}`
      : `Local ${intel.asr.provider} · ${intel.asr.model_size || "small"}`
    : "Engine Status Pending";

  const custodySteps = selectedPrisoner
    ? [
        { label: "Registered", done: true },
        { label: "Ward", done: Boolean(selectedPrisoner.block_ward) },
        { label: "Contacts", done: selectedPrisoner.approved_contact_count > 0 },
        { label: "Calls", done: selectedPrisoner.calling_allowed },
        { label: "Active", done: selectedPrisoner.record_status === "ACTIVE" },
      ]
    : [];

  return (
    <div className="space-y-5">
      {/* Executive Abstract Hero Banner */}
      <section className="relative rounded-md bg-[#000000] text-white border border-[#1F1F1F] overflow-hidden shadow-[0_14px_34px_-22px_rgba(13,33,22,0.55)]">
        <AcousticContours className="absolute inset-0 w-full h-full opacity-95" />
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-r from-[#000000] via-[#000000]/90 to-[#000000]/35 pointer-events-none"
        />

        <div className="relative z-10 px-6 py-6 sm:px-7 sm:py-7 flex flex-col lg:flex-row lg:items-end lg:justify-between gap-5">
          <div className="max-w-2xl">
            <div className="inline-flex items-center gap-2 text-[10.5px] font-semibold uppercase tracking-[0.16em] text-[#D4A843]">
              <span className="w-4 h-px bg-[#D4A843]/80" />
              <span>PRISON360 · Operational Abstract</span>
            </div>

            <h1 className="font-display text-[26px] sm:text-[30px] font-bold tracking-[-0.028em] leading-[1.15] text-white mt-2">
              Operations Command
            </h1>

            <p className="text-[13.5px] leading-[1.6] text-[#D4D4D4] mt-2 max-w-xl">
              Multilingual voice intelligence, SHA-256 protected evidence custody, and visit-escort coordination for authorised prison personnel. Every AI flag is a preliminary indicator requiring human verification.
            </p>

            <div className="mt-4 flex flex-wrap items-center gap-2 text-[11px]">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-sm bg-[#141414]/90 border border-[#2E2E2E] text-[#E5E5E5] font-medium">
                <AudioWaveform className="w-3.5 h-3.5 text-[#D4A843]" />
                {asrLabel}
              </span>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-sm bg-[#141414]/90 border border-[#2E2E2E] text-[#E5E5E5] font-medium">
                <Lock className="w-3 h-3 text-[#A3A3A3]" />
                SHA-256 Custody
              </span>
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-sm bg-[#141414]/90 border border-[#D4A843]/35 text-[#F1D58B] font-medium">
                <ShieldCheck className="w-3.5 h-3.5" />
                Human Verification Mandatory
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5 shrink-0">
            <div className="inline-flex items-center gap-2 px-3 py-2 bg-[#111111]/90 border border-[#2E2E2E] rounded-sm text-[12px] font-medium text-[#F0F0F0]">
              <Calendar className="w-3.5 h-3.5 text-[#D4A843]" />
              <span className="tabular-nums">{nowText || "Syncing IST…"}</span>
            </div>

            <div className="relative">
              <Building2 className="w-3.5 h-3.5 text-[#A3A3A3] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <select
                value={selectedFacility}
                onChange={(e) => setSelectedFacility(e.target.value)}
                aria-label="Filter by facility"
                className="pl-8 pr-8 py-2 bg-[#111111]/90 border border-[#2E2E2E] rounded-sm text-[12px] font-medium text-white focus:outline-none focus:border-[#D4A843]"
              >
                <option value="ALL" className="text-[#0A0A0A]">All Facilities ({prisons.length})</option>
                {prisons.map((p) => (
                  <option key={p.id} value={p.id} className="text-[#0A0A0A]">
                    {p.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>
      </section>

      {error && (
        <div className="p-3.5 bg-[#FDF3F3] border border-[#EAC6C6] rounded-md text-[13px] text-[#8A2424] flex items-center justify-between gap-3">
          <span>{error}</span>
          <Link href="/admin" className="text-[12px] font-semibold underline shrink-0">
            Check System
          </Link>
        </div>
      )}

      {/* Architectural Single-Frame KPI Ledger */}
      <section className="bg-white border border-[#E2E2DC] rounded-md shadow-[0_1px_2px_rgba(13,33,22,0.04)] overflow-hidden">
        <div className="grid grid-cols-2 md:grid-cols-5 divide-y md:divide-y-0 md:divide-x divide-[#ECECE7]">
          <Link href="/alerts" className="px-5 py-4 hover:bg-[#FAFAFA] transition-colors group">
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-[0.08em] text-[#525252]">
              <span>Pending Alerts</span>
              <AlertTriangle className={`w-3.5 h-3.5 ${pendingAlerts > 0 ? "text-[#B32626]" : "text-[#8C988F]"}`} />
            </div>
            <div className={`font-display text-[28px] font-bold tabular-nums leading-none mt-2 ${pendingAlerts > 0 ? "text-[#B32626]" : "text-[#0A0A0A]"}`}>
              {loading ? "—" : pendingAlerts}
            </div>
            <div className="text-[11.5px] text-[#737373] mt-1.5 group-hover:text-[#0A0A0A]">
              {pendingAlerts > 0 ? "Requires officer review" : "Queue clear"}
            </div>
          </Link>

          <Link href="/incidents" className="px-5 py-4 hover:bg-[#FAFAFA] transition-colors group">
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-[0.08em] text-[#525252]">
              <span>Open Cases</span>
              <Gavel className="w-3.5 h-3.5 text-[#9A7420]" />
            </div>
            <div className="font-display text-[28px] font-bold tabular-nums leading-none text-[#0A0A0A] mt-2">
              {loading ? "—" : metrics?.open_incidents ?? 0}
            </div>
            <div className="text-[11.5px] text-[#737373] mt-1.5 group-hover:text-[#0A0A0A]">
              {metrics?.flagged_segments ?? 0} flagged segments
            </div>
          </Link>

          <Link href="/recordings" className="px-5 py-4 hover:bg-[#FAFAFA] transition-colors group">
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-[0.08em] text-[#525252]">
              <span>Recordings</span>
              <FileAudio className="w-3.5 h-3.5 text-[#0A0A0A]" />
            </div>
            <div className="font-display text-[28px] font-bold tabular-nums leading-none text-[#0A0A0A] mt-2">
              {loading ? "—" : metrics?.total_recordings ?? 0}
            </div>
            <div className="text-[11.5px] text-[#737373] mt-1.5 group-hover:text-[#0A0A0A]">
              {metrics?.active_live_sessions ?? 0} active live sessions
            </div>
          </Link>

          <Link href="/prisoners" className="px-5 py-4 hover:bg-[#FAFAFA] transition-colors group">
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-[0.08em] text-[#525252]">
              <span>Prisoners</span>
              <Users className="w-3.5 h-3.5 text-[#0A0A0A]" />
            </div>
            <div className="font-display text-[28px] font-bold tabular-nums leading-none text-[#0A0A0A] mt-2">
              {loading ? "—" : filteredPrisoners.length}
            </div>
            <div className="text-[11.5px] text-[#737373] mt-1.5 group-hover:text-[#0A0A0A]">
              {activePrisoners} active records
            </div>
          </Link>

          <Link href="/prisoners" className="px-5 py-4 hover:bg-[#FAFAFA] transition-colors group col-span-2 md:col-span-1">
            <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-[0.08em] text-[#525252]">
              <span>Facilities</span>
              <Building2 className="w-3.5 h-3.5 text-[#525252]" />
            </div>
            <div className="font-display text-[28px] font-bold tabular-nums leading-none text-[#0A0A0A] mt-2">
              {loading ? "—" : activeFacilities}
            </div>
            <div className="text-[11.5px] text-[#737373] mt-1.5 group-hover:text-[#0A0A0A]">
              {readySources}/{totalSources} audio sources ready
            </div>
          </Link>
        </div>
      </section>

      {/* Main Workspace Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Left (7 cols): Priority Review Alerts + Detection Category Breakdown */}
        <div className="lg:col-span-7 flex flex-col gap-5">
          <section className="bg-white border border-[#E2E2DC] rounded-md overflow-hidden shadow-[0_1px_2px_rgba(13,33,22,0.04)]">
            <div className="px-5 py-3 bg-[#FAFAFA] border-b border-[#E5E5E0] flex items-center justify-between">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-[#7A2020]">
                <ShieldAlert className="w-4 h-4 text-[#B32626]" />
                <span>Priority Review Alerts</span>
              </div>
              <Link href="/alerts" className="text-[12px] font-medium text-[#0A0A0A] hover:underline inline-flex items-center gap-1">
                Review queue <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>

            {recentAlerts.length > 0 ? (
              <div className="divide-y divide-[#EDEDEA]">
                {recentAlerts.slice(0, 5).map((item) => {
                  const cleaned = cleanAlertSummary(item.summary);
                  return (
                    <Link
                      key={item.id}
                      href="/alerts"
                      className="px-5 py-3.5 flex items-start justify-between gap-4 hover:bg-[#F8F8F6] transition-colors border-l-2 border-l-[#B32626]/70"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="text-[13px] font-semibold text-[#0A0A0A] leading-snug">
                            {cleaned.title}
                          </span>
                          {cleaned.translated && (
                            <span className="text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded-sm bg-[#F4EFE0] border border-[#DDD5BC] text-[#6B5A2E]">
                              Translated
                            </span>
                          )}
                        </div>
                        {item.excerpt && (
                          <p className="text-[12px] text-[#525252] mt-1 line-clamp-1">
                            “{item.excerpt}”
                          </p>
                        )}
                        <div className="text-[11px] text-[#737373] mt-1.5 flex items-center gap-2 flex-wrap">
                          <span className="font-mono">{item.alert_code}</span>
                          <span>·</span>
                          <span>{formatDateTime(item.created_at)}</span>
                        </div>
                      </div>
                      <div className="shrink-0 pt-0.5">
                        <PriorityBadge priority={item.priority} />
                      </div>
                    </Link>
                  );
                })}
              </div>
            ) : (
              <div className="p-8 text-center">
                <ShieldCheck className="w-7 h-7 text-[#2E7D4F] mx-auto mb-2" />
                <div className="text-[13.5px] font-semibold text-[#0A0A0A]">No alerts awaiting review</div>
                <p className="text-[12px] text-[#525252] mt-1">
                  Start live monitoring or upload an authorised recording to screen speech.
                </p>
              </div>
            )}
          </section>

          {/* Real Live Detection Distribution */}
          <section className="bg-white border border-[#E2E2DC] rounded-md overflow-hidden shadow-[0_1px_2px_rgba(13,33,22,0.04)]">
            <div className="px-5 py-3 bg-[#FAFAFA] border-b border-[#E5E5E0] flex items-center justify-between">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-[#0A0A0A]">
                <Scale className="w-4 h-4 text-[#9A7420]" />
                <span>Detection Distribution</span>
              </div>
              <Link href="/reports" className="text-[12px] font-medium text-[#0A0A0A] hover:underline inline-flex items-center gap-1">
                Analytics <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>

            {categories.length > 0 ? (
              <div className="p-5 space-y-3.5">
                {categories.slice(0, 6).map((cat) => {
                  const pct = Math.max(4, Math.round((cat.count / maxCatCount) * 100));
                  const isHigh = /threat|escape|violence/i.test(cat.category);
                  return (
                    <div key={cat.category} className="space-y-1.5">
                      <div className="flex items-center justify-between text-[12.5px]">
                        <span className="font-medium text-[#1E3125] truncate pr-3">{cat.category}</span>
                        <span className="font-mono text-[12px] font-semibold text-[#0A0A0A] tabular-nums shrink-0">
                          {cat.count}
                        </span>
                      </div>
                      <div className="h-2 w-full bg-[#EDEDEA] rounded-sm overflow-hidden">
                        <div
                          style={{ width: `${pct}%` }}
                          className={`h-full rounded-sm transition-all ${isHigh ? "bg-[#B32626]" : "bg-[#0A0A0A]"}`}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="p-7 text-center text-[12px] text-[#525252]">
                No flagged category counts recorded yet. Live statistics appear here once audio is analysed.
              </div>
            )}
          </section>
        </div>

        {/* Right (5 cols): Recent Audio + Quick Actions / Prisoner + Compact Case Summary */}
        <div className="lg:col-span-5 flex flex-col gap-5">
          <section className="bg-white border border-[#E2E2DC] rounded-md overflow-hidden shadow-[0_1px_2px_rgba(13,33,22,0.04)]">
            <div className="px-5 py-3 bg-[#FAFAFA] border-b border-[#E5E5E0] flex items-center justify-between">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-[#0A0A0A]">
                <FileAudio className="w-4 h-4 text-[#0A0A0A]" />
                <span>Recent Audio Evidence</span>
              </div>
              <Link href="/recordings" className="text-[12px] font-medium text-[#0A0A0A] hover:underline inline-flex items-center gap-1">
                <Upload className="w-3.5 h-3.5" /> Upload
              </Link>
            </div>
            {recentRecordings.length > 0 ? (
              <div className="divide-y divide-[#EDEDEA]">
                {recentRecordings.slice(0, 5).map((rec) => (
                  <Link
                    key={rec.id}
                    href={`/recordings?id=${rec.id}`}
                    className="px-5 py-3 flex items-center justify-between gap-3 hover:bg-[#F8F8F6] transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium text-[#0A0A0A] truncate">
                        {rec.original_filename}
                      </div>
                      <div className="text-[11px] text-[#737373] font-mono mt-0.5">
                        {formatDuration(rec.duration_seconds)} ·{" "}
                        {rec.detected_languages.length > 0 ? rec.detected_languages.join(", ") : "Pending"}
                      </div>
                    </div>
                    <StatusBadge status={rec.processing_status} />
                  </Link>
                ))}
              </div>
            ) : (
              <div className="p-7 text-center text-[12px] text-[#525252]">
                Upload WAV, MP3, WebM, or M4A evidence files to begin transcription.
              </div>
            )}
          </section>

          {/* Quick Actions or Active Prisoner Snapshot */}
          <section className="bg-white border border-[#E2E2DC] rounded-md overflow-hidden shadow-[0_1px_2px_rgba(13,33,22,0.04)]">
            <div className="px-5 py-3 bg-[#FAFAFA] border-b border-[#E5E5E0] flex items-center justify-between">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-[#0A0A0A]">
                <User className="w-4 h-4 text-[#0A0A0A]" />
                <span>{selectedPrisoner ? "Prisoner Snapshot" : "Quick Actions"}</span>
              </div>
              <Link
                href={selectedPrisoner ? `/prisoners/${selectedPrisoner.id}` : "/prisoners"}
                className="text-[12px] font-medium text-[#0A0A0A] hover:underline inline-flex items-center gap-1"
              >
                {selectedPrisoner ? "Profile" : "Registry"} <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>

            {selectedPrisoner ? (
              <div className="p-5 space-y-3">
                {filteredPrisoners.length > 1 && (
                  <select
                    value={selectedPrisoner.id}
                    onChange={(e) => setSelectedPrisonerId(e.target.value)}
                    aria-label="Select prisoner"
                    className="w-full px-2.5 py-1.5 text-[12px] bg-[#F8F8F6] border border-[#E0E0DA] rounded-sm text-[#1D2D23]"
                  >
                    {filteredPrisoners.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.prisoner_code} — {p.full_name}
                      </option>
                    ))}
                  </select>
                )}
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-sm border border-[#D4D0C2] bg-[#EFF2EC] flex items-center justify-center text-[#0A0A0A] font-display font-bold shrink-0">
                    {selectedPrisoner.full_name.split(" ").map((n) => n[0]).join("").slice(0, 2).toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <div className="text-[14.5px] font-semibold text-[#0A0A0A] truncate">{selectedPrisoner.full_name}</div>
                    <div className="text-[11.5px] font-mono text-[#525252] truncate">
                      {selectedPrisoner.prisoner_code} · {selectedPrisoner.prison_name}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 pt-2.5 border-t border-[#EDEDEA] overflow-x-auto">
                  {custodySteps.map((step) => (
                    <span
                      key={step.label}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-sm text-[10.5px] font-medium whitespace-nowrap ${
                        step.done ? "bg-[#EAF2EC] text-[#0A0A0A]" : "bg-[#F3F2EC] text-[#69776D]"
                      }`}
                    >
                      {step.done && <Check className="w-3 h-3" />} {step.label}
                    </span>
                  ))}
                </div>
              </div>
            ) : (
              <div className="p-5 grid grid-cols-2 gap-2.5">
                <Link
                  href="/live"
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 text-[12px] font-semibold bg-[#0A0A0A] hover:bg-[#1F1F1F] text-white rounded-sm transition-colors"
                >
                  <Radio className="w-3.5 h-3.5 text-[#D4A843]" /> Live Monitor
                </Link>
                <Link
                  href="/prisoners"
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 text-[12px] font-medium bg-[#FAFAFA] hover:bg-[#EDEDEA] border border-[#E0E0DA] text-[#0A0A0A] rounded-sm transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" /> Add Prisoner
                </Link>
                <Link
                  href="/visits/allot"
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 text-[12px] font-medium bg-[#FAFAFA] hover:bg-[#EDEDEA] border border-[#E0E0DA] text-[#0A0A0A] rounded-sm transition-colors"
                >
                  <UserCheck className="w-3.5 h-3.5" /> Book Visit
                </Link>
                <Link
                  href="/incidents"
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2.5 text-[12px] font-medium bg-[#FAFAFA] hover:bg-[#EDEDEA] border border-[#E0E0DA] text-[#0A0A0A] rounded-sm transition-colors"
                >
                  <Gavel className="w-3.5 h-3.5" /> Cases ({recentIncidents.length})
                </Link>
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Bottom Row: Facility Overview + Recent Audit Trail */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <section className="lg:col-span-6 bg-white border border-[#E2E2DC] rounded-md overflow-hidden shadow-[0_1px_2px_rgba(13,33,22,0.04)]">
          <div className="px-5 py-3 bg-[#FAFAFA] border-b border-[#E5E5E0] flex items-center justify-between">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-[#0A0A0A]">
              <Building2 className="w-4 h-4 text-[#0A0A0A]" />
              <span>Facility Overview — {selectedPrisonObj ? selectedPrisonObj.name : "All Facilities"}</span>
            </div>
            <Link href="/prisoners" className="text-[12px] font-medium text-[#0A0A0A] hover:underline inline-flex items-center gap-1">
              Manage <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
          {prisons.length > 0 ? (
            <div className="grid grid-cols-2 sm:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[#ECECE7] text-center">
              <div className="p-4">
                <div className="font-display text-[22px] font-bold text-[#0A0A0A] tabular-nums">
                  {selectedPrisonObj ? (selectedPrisonObj.is_active ? 1 : 0) : activeFacilities}
                </div>
                <div className="text-[11px] uppercase tracking-wider text-[#737373] mt-0.5">Facilities</div>
              </div>
              <div className="p-4">
                <div className="font-display text-[22px] font-bold text-[#0A0A0A] tabular-nums">
                  {selectedPrisonObj ? selectedPrisonObj.prisoner_count : filteredPrisoners.length}
                </div>
                <div className="text-[11px] uppercase tracking-wider text-[#737373] mt-0.5">Prisoners</div>
              </div>
              <div className="p-4">
                <div className="font-display text-[22px] font-bold text-[#0A0A0A] tabular-nums">
                  {selectedPrisonObj ? selectedPrisonObj.officer_count : totalOfficers}
                </div>
                <div className="text-[11px] uppercase tracking-wider text-[#737373] mt-0.5">Officers</div>
              </div>
              <div className="p-4">
                <div className="font-display text-[22px] font-bold text-[#0A0A0A] tabular-nums">
                  {selectedPrisonObj ? selectedPrisonObj.source_count : totalSources}
                </div>
                <div className="text-[11px] uppercase tracking-wider text-[#737373] mt-0.5">Sources</div>
              </div>
            </div>
          ) : (
            <div className="p-6 text-center text-[12px] text-[#525252]">
              Create a facility in Prisoner Management to track officers and authorised audio feeds.
            </div>
          )}
        </section>

        <section className="lg:col-span-6 bg-white border border-[#E2E2DC] rounded-md overflow-hidden shadow-[0_1px_2px_rgba(13,33,22,0.04)]">
          <div className="px-5 py-3 bg-[#FAFAFA] border-b border-[#E5E5E0] flex items-center justify-between">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-[#0A0A0A]">
              <Clock className="w-4 h-4 text-[#0A0A0A]" />
              <span>Recent Operations</span>
            </div>
            <Link href="/admin?tab=audit" className="text-[12px] font-medium text-[#0A0A0A] hover:underline inline-flex items-center gap-1">
              Full audit log <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
          {recentAuditLogs.length > 0 ? (
            <div className="divide-y divide-[#EDEDEA]">
              {recentAuditLogs.slice(0, 4).map((log) => (
                <div
                  key={log.id}
                  className="px-5 py-2.5 grid grid-cols-12 gap-2 items-center text-[12.5px] hover:bg-[#F8F8F6]"
                >
                  <div className="col-span-5 font-medium text-[#0A0A0A] truncate">
                    {log.action.replace(/_/g, " ")}
                  </div>
                  <div className="col-span-3 font-mono text-[11px] text-[#525252] truncate">
                    {log.resource_type}
                  </div>
                  <div className="col-span-4 text-right text-[11px] text-[#737373] tabular-nums whitespace-nowrap">
                    {formatDateTime(log.created_at)}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="p-6 text-center text-[12px] text-[#525252]">
              Every registration, upload, alert review, and case update is recorded here automatically.
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
