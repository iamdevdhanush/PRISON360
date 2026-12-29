"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  Building2,
  Calendar,
  Check,
  Clock,
  FileAudio,
  FileText,
  Gavel,
  PhoneCall,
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
import type { AlertItem, AudioSource, AuditLogItem, IncidentItem, Recording } from "@/types";

interface OverviewResponse {
  metrics: {
    total_recordings: number;
    active_live_sessions: number;
    pending_officer_reviews: number;
    flagged_segments: number;
    open_incidents: number;
  };
  recent_alerts: AlertItem[];
  recent_incidents: IncidentItem[];
  recent_recordings: Recording[];
  audio_sources: AudioSource[];
  recent_audit_logs: AuditLogItem[];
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
  notes?: string | null;
}

export default function OperationsDashboardPage() {
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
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
        weekday: "short",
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
    ])
      .then(([ov, pr, ps]) => {
        if (!active) return;
        setOverview(ov);
        setPrisons(Array.isArray(pr) ? pr : []);
        const pList = Array.isArray(ps) ? ps : [];
        setPrisoners(pList);
        if (pList.length > 0) {
          setSelectedPrisonerId((prev) => prev || pList[0].id);
        }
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

  const custodySteps = selectedPrisoner
    ? [
        {
          label: "Registered",
          sub: selectedPrisoner.prisoner_code,
          done: true,
        },
        {
          label: "Facility & Ward",
          sub: selectedPrisoner.block_ward || "Assigned",
          done: Boolean(selectedPrisoner.block_ward),
        },
        {
          label: "Contacts Verified",
          sub: `${selectedPrisoner.approved_contact_count}/${selectedPrisoner.contact_count} approved`,
          done: selectedPrisoner.approved_contact_count > 0,
        },
        {
          label: "Call Access",
          sub: selectedPrisoner.calling_allowed ? "Permitted" : "Restricted",
          done: selectedPrisoner.calling_allowed,
        },
        {
          label: "Custody Status",
          sub: selectedPrisoner.record_status,
          done: selectedPrisoner.record_status === "ACTIVE",
        },
      ]
    : [];

  return (
    <div className="space-y-5">
      {/* Page Title + Live Clock + Facility Selector */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div>
          <h1 className="font-display text-[26px] font-bold text-[#14291D] tracking-tight leading-tight">
            Operations Dashboard
          </h1>
          <p className="text-[13px] text-[#526358] mt-0.5">
            Real-time prisoner administration, voice intelligence, and incident monitoring
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex items-center gap-2 px-3 py-2 bg-white border border-[#DCD8C8] rounded-md text-[12.5px] font-medium text-[#24372B] shadow-sm">
            <Calendar className="w-4 h-4 text-[#4A6452]" />
            <span className="tabular-nums">{nowText || "Loading time…"}</span>
          </div>

          <div className="relative">
            <Building2 className="w-4 h-4 text-[#4A6452] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <select
              value={selectedFacility}
              onChange={(e) => setSelectedFacility(e.target.value)}
              aria-label="Filter by facility"
              className="pl-9 pr-8 py-2 bg-white border border-[#DCD8C8] rounded-md text-[12.5px] font-medium text-[#1D2D23] shadow-sm focus:outline-none focus:border-[#1B432C]"
            >
              <option value="ALL">All Facilities ({prisons.length})</option>
              {prisons.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {error && (
        <div className="p-3.5 bg-[#FDF3F3] border border-[#EAC6C6] rounded-lg text-[13px] text-[#8A2424] flex items-center justify-between gap-3">
          <span>{error}</span>
          <Link href="/admin" className="text-[12px] font-semibold underline shrink-0">
            Check System
          </Link>
        </div>
      )}

      {/* Top 5 Unified KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <Link
          href="/alerts"
          className={`bg-white border rounded-md px-4 py-3.5 transition-colors border-t-2 ${
            (metrics?.pending_officer_reviews ?? 0) > 0
              ? "border-[#E5C9C9] border-t-[#B32626] hover:border-[#B32626]/60"
              : "border-[#E2DFD2] border-t-[#173826] hover:border-[#173826]/50"
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11.5px] font-medium text-[#526358]">Pending Alerts</span>
            <AlertTriangle className={`w-4 h-4 ${(metrics?.pending_officer_reviews ?? 0) > 0 ? "text-[#B32626]" : "text-[#7A8A7E]"}`} />
          </div>
          <div className={`text-[24px] font-bold tabular-nums leading-tight mt-1 ${(metrics?.pending_officer_reviews ?? 0) > 0 ? "text-[#B32626]" : "text-[#14291D]"}`}>
            {loading ? "—" : metrics?.pending_officer_reviews ?? 0}
          </div>
          <div className="text-[11px] text-[#66766B] mt-0.5">
            {(metrics?.pending_officer_reviews ?? 0) > 0 ? "Requires officer review" : "Queue clear"}
          </div>
        </Link>

        <Link
          href="/incidents"
          className="bg-white border border-[#E2DFD2] border-t-2 border-t-[#B58A2A] hover:border-[#B58A2A]/60 rounded-md px-4 py-3.5 transition-colors"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11.5px] font-medium text-[#526358]">Open Cases</span>
            <Gavel className="w-4 h-4 text-[#8A6A1E]" />
          </div>
          <div className="text-[24px] font-bold text-[#14291D] tabular-nums leading-tight mt-1">
            {loading ? "—" : metrics?.open_incidents ?? 0}
          </div>
          <div className="text-[11px] text-[#66766B] mt-0.5">
            {metrics?.flagged_segments ?? 0} flagged segments
          </div>
        </Link>

        <Link
          href="/recordings"
          className="bg-white border border-[#E2DFD2] border-t-2 border-t-[#173826] hover:border-[#173826]/60 rounded-md px-4 py-3.5 transition-colors"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11.5px] font-medium text-[#526358]">Recordings</span>
            <FileAudio className="w-4 h-4 text-[#173826]" />
          </div>
          <div className="text-[24px] font-bold text-[#14291D] tabular-nums leading-tight mt-1">
            {loading ? "—" : metrics?.total_recordings ?? 0}
          </div>
          <div className="text-[11px] text-[#66766B] mt-0.5">
            {metrics?.active_live_sessions ?? 0} live active
          </div>
        </Link>

        <Link
          href="/prisoners"
          className="bg-white border border-[#E2DFD2] border-t-2 border-t-[#173826] hover:border-[#173826]/60 rounded-md px-4 py-3.5 transition-colors"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11.5px] font-medium text-[#526358]">Prisoners</span>
            <Users className="w-4 h-4 text-[#173826]" />
          </div>
          <div className="text-[24px] font-bold text-[#14291D] tabular-nums leading-tight mt-1">
            {loading ? "—" : filteredPrisoners.length}
          </div>
          <div className="text-[11px] text-[#66766B] mt-0.5">
            {activePrisoners} active records
          </div>
        </Link>

        <Link
          href="/prisoners"
          className="bg-white border border-[#E2DFD2] border-t-2 border-t-[#526358] hover:border-[#526358]/60 rounded-md px-4 py-3.5 transition-colors"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[11.5px] font-medium text-[#526358]">Facilities</span>
            <Building2 className="w-4 h-4 text-[#526358]" />
          </div>
          <div className="text-[24px] font-bold text-[#14291D] tabular-nums leading-tight mt-1">
            {loading ? "—" : activeFacilities}
          </div>
          <div className="text-[11px] text-[#66766B] mt-0.5">
            {readySources}/{totalSources} sources ready
          </div>
        </Link>
      </div>

      {/* Main Operational Grid: Priority Queues First */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
        {/* Left (7 cols): Urgent Alerts + Case Queue */}
        <div className="lg:col-span-7 flex flex-col gap-4">
          {/* Urgent Alerts */}
          <section className="bg-white border border-[#E2DFD2] rounded-md overflow-hidden">
            <div className="px-4 py-2.5 bg-[#FAF8F1] border-b border-[#E8E4D5] flex items-center justify-between">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-[#7A2020]">
                <ShieldAlert className="w-4 h-4 text-[#B32626]" />
                <span>Priority Review Alerts</span>
              </div>
              <Link
                href="/alerts"
                className="text-[12px] font-medium text-[#173826] hover:underline inline-flex items-center gap-1"
              >
                View all <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
            {recentAlerts.length > 0 ? (
              <div className="divide-y divide-[#EFECE2]">
                {recentAlerts.slice(0, 4).map((item) => (
                  <Link
                    key={item.id}
                    href="/alerts"
                    className="px-4 py-3 flex items-start justify-between gap-3 hover:bg-[#FAF9F5] transition-colors border-l-2 border-l-[#B32626]/70"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-semibold text-[#17231B] truncate">
                        {item.summary}
                      </div>
                      <div className="text-[11px] text-[#66766B] mt-0.5 flex items-center gap-2 flex-wrap">
                        <span className="font-mono whitespace-nowrap">{item.alert_code}</span>
                        <span>·</span>
                        <span className="whitespace-nowrap">{formatDateTime(item.created_at)}</span>
                      </div>
                    </div>
                    <div className="shrink-0">
                      <PriorityBadge priority={item.priority} />
                    </div>
                  </Link>
                ))}
              </div>
            ) : (
              <div className="p-6 text-center">
                <div className="text-[13px] font-semibold text-[#18291F]">No alerts in queue</div>
                <p className="text-[12px] text-[#5B6B5E] mt-1">
                  Start live monitoring or upload a call recording to run real-time threat screening.
                </p>
              </div>
            )}
          </section>

          {/* Active Cases & Incidents */}
          <section className="bg-white border border-[#E2DFD2] rounded-md overflow-hidden">
            <div className="px-4 py-2.5 bg-[#FAF8F1] border-b border-[#E8E4D5] flex items-center justify-between">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-[#17231B]">
                <Scale className="w-4 h-4 text-[#8A6A1E]" />
                <span>Case &amp; Incident Queue</span>
              </div>
              <Link
                href="/incidents"
                className="text-[12px] font-medium text-[#173826] hover:underline inline-flex items-center gap-1"
              >
                View all <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>
            {recentIncidents.length > 0 ? (
              <div className="divide-y divide-[#EFECE2]">
                {recentIncidents.slice(0, 4).map((inc) => (
                  <Link
                    key={inc.id}
                    href="/incidents"
                    className="px-4 py-3 flex items-start justify-between gap-3 hover:bg-[#FAF9F5] transition-colors"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-medium text-[#17231B] truncate">
                        {inc.title.replace(/^Pending Review:\s*/i, "")}
                      </div>
                      <div className="text-[11px] text-[#66766B] mt-0.5 flex items-center gap-2 flex-wrap">
                        <span className="font-mono whitespace-nowrap">{inc.reference_code}</span>
                        <span>·</span>
                        <span className="capitalize">{inc.status.replace(/_/g, " ").toLowerCase()}</span>
                      </div>
                    </div>
                    <div className="shrink-0">
                      <PriorityBadge priority={inc.priority} />
                    </div>
                  </Link>
                ))}
              </div>
            ) : (
              <div className="p-6 text-center">
                <ShieldCheck className="w-6 h-6 text-[#2E7D4F] mx-auto mb-1.5" />
                <div className="text-[13px] font-semibold text-[#18291F]">No open cases</div>
                <p className="text-[12px] text-[#5B6B5E] mt-0.5">
                  Escalated alerts and officer-logged cases appear here.
                </p>
              </div>
            )}
          </section>
        </div>

        {/* Right (5 cols): Recent Recordings + Compact Prisoner/Quick Actions */}
        <div className="lg:col-span-5 flex flex-col gap-4">
          {/* Recent Audio Recordings & Evidence */}
          <section className="bg-white border border-[#E2DFD2] rounded-md overflow-hidden">
            <div className="px-4 py-2.5 bg-[#FAF8F1] border-b border-[#E8E4D5] flex items-center justify-between">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-[#17231B]">
                <FileAudio className="w-4 h-4 text-[#173826]" />
                <span>Recent Audio Evidence</span>
              </div>
              <Link
                href="/recordings"
                className="text-[12px] font-medium text-[#173826] hover:underline inline-flex items-center gap-1"
              >
                <Upload className="w-3.5 h-3.5" /> Upload
              </Link>
            </div>
            {recentRecordings.length > 0 ? (
              <div className="divide-y divide-[#EFECE2]">
                {recentRecordings.slice(0, 5).map((rec) => (
                  <Link
                    key={rec.id}
                    href={`/recordings?id=${rec.id}`}
                    className="px-4 py-2.5 flex items-center justify-between gap-3 hover:bg-[#FAF9F5] transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="text-[12.5px] font-medium text-[#1D2D23] truncate">
                        {rec.original_filename}
                      </div>
                      <div className="text-[11px] text-[#66766B] font-mono">
                        {formatDuration(rec.duration_seconds)} ·{" "}
                        {rec.detected_languages.length > 0 ? rec.detected_languages.join(", ") : "Pending"}
                      </div>
                    </div>
                    <StatusBadge status={rec.processing_status} />
                  </Link>
                ))}
              </div>
            ) : (
              <div className="p-6 text-center">
                <FileAudio className="w-6 h-6 text-[#4F6556] mx-auto mb-1.5" />
                <div className="text-[13px] font-semibold text-[#18291F]">No recordings uploaded</div>
                <p className="text-[12px] text-[#5B6B5E] mt-0.5">
                  Upload WAV, MP3, WebM, or M4A evidence files.
                </p>
              </div>
            )}
          </section>

          {/* Prisoner Snapshot (compact when empty) */}
          <section className="bg-white border border-[#E2DFD2] rounded-md overflow-hidden">
            <div className="px-4 py-2.5 bg-[#FAF8F1] border-b border-[#E8E4D5] flex items-center justify-between">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-[#17231B]">
                <User className="w-4 h-4 text-[#173826]" />
                <span>{selectedPrisoner ? "Prisoner Snapshot" : "Quick Actions"}</span>
              </div>
              <Link
                href={selectedPrisoner ? `/prisoners/${selectedPrisoner.id}` : "/prisoners"}
                className="text-[12px] font-medium text-[#173826] hover:underline inline-flex items-center gap-1"
              >
                {selectedPrisoner ? "Full profile" : "Registry"} <ArrowRight className="w-3.5 h-3.5" />
              </Link>
            </div>

            {selectedPrisoner ? (
              <div className="p-4 space-y-3">
                {filteredPrisoners.length > 1 && (
                  <select
                    value={selectedPrisoner.id}
                    onChange={(e) => setSelectedPrisonerId(e.target.value)}
                    aria-label="Select prisoner"
                    className="w-full px-2.5 py-1.5 text-[12px] bg-[#FAF9F5] border border-[#DCD8C8] rounded text-[#1D2D23]"
                  >
                    {filteredPrisoners.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.prisoner_code} — {p.full_name}
                      </option>
                    ))}
                  </select>
                )}
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded border border-[#D4D0C2] bg-[#EFF2EC] flex items-center justify-center text-[#184029] font-display font-bold shrink-0">
                    {selectedPrisoner.full_name
                      .split(" ")
                      .map((n) => n[0])
                      .join("")
                      .slice(0, 2)
                      .toUpperCase()}
                  </div>
                  <div className="min-w-0">
                    <div className="text-[15px] font-semibold text-[#13291D] truncate">
                      {selectedPrisoner.full_name}
                    </div>
                    <div className="text-[11.5px] font-mono text-[#5B6B5E] truncate">
                      {selectedPrisoner.prisoner_code} · {selectedPrisoner.prison_name}
                    </div>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2 pt-2 border-t border-[#EFECE2] text-[12px]">
                  <div className="text-[#5D6E62]">Ward: <span className="text-[#18291F] font-medium">{selectedPrisoner.block_ward || "—"}</span></div>
                  <div className="text-[#5D6E62]">Calls: <span className="text-[#18291F] font-medium">{selectedPrisoner.calling_allowed ? "Allowed" : "Restricted"}</span></div>
                </div>
                <div className="flex items-center gap-1.5 pt-2 border-t border-[#EFECE2] overflow-x-auto">
                  {custodySteps.map((step) => (
                    <span
                      key={step.label}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10.5px] font-medium whitespace-nowrap ${
                        step.done ? "bg-[#EAF2EC] text-[#184029]" : "bg-[#F3F2EC] text-[#69776D]"
                      }`}
                    >
                      {step.done && <Check className="w-3 h-3" />} {step.label}
                    </span>
                  ))}
                </div>
              </div>
            ) : (
              <div className="p-4 space-y-3">
                <p className="text-[12px] text-[#5B6B5E]">
                  No prisoners registered yet. Jump directly into an operational task:
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <Link
                    href="/live"
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-[12px] font-semibold bg-[#173826] hover:bg-[#10281B] text-white rounded transition-colors"
                  >
                    <Radio className="w-3.5 h-3.5" /> Live Monitor
                  </Link>
                  <Link
                    href="/prisoners"
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-[12px] font-medium bg-[#FAF8F1] hover:bg-[#EFECE2] border border-[#DCD8C8] text-[#17231B] rounded transition-colors"
                  >
                    <Plus className="w-3.5 h-3.5" /> Register Prisoner
                  </Link>
                  <Link
                    href="/visits/allot"
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-[12px] font-medium bg-[#FAF8F1] hover:bg-[#EFECE2] border border-[#DCD8C8] text-[#17231B] rounded transition-colors"
                  >
                    <UserCheck className="w-3.5 h-3.5" /> Book Visit
                  </Link>
                  <Link
                    href="/recordings"
                    className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-[12px] font-medium bg-[#FAF8F1] hover:bg-[#EFECE2] border border-[#DCD8C8] text-[#17231B] rounded transition-colors"
                  >
                    <PhoneCall className="w-3.5 h-3.5" /> Audio Archive
                  </Link>
                </div>
              </div>
            )}
          </section>
        </div>
      </div>

      {/* Bottom Row: Facility Statistics + Recent Operations */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        <section className="lg:col-span-6 bg-white border border-[#E2DFD2] rounded-md overflow-hidden">
          <div className="px-4 py-2.5 bg-[#FAF8F1] border-b border-[#E8E4D5] flex items-center justify-between">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-[#17231B]">
              <Building2 className="w-4 h-4 text-[#173826]" />
              <span>
                Facility Statistics – {selectedPrisonObj ? selectedPrisonObj.name : "All Facilities"}
              </span>
            </div>
            <Link
              href="/prisoners"
              className="text-[12px] font-medium text-[#173826] hover:underline inline-flex items-center gap-1"
            >
              Manage <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
          {prisons.length > 0 ? (
            <div className="p-4 grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
              <div className="p-3 rounded bg-[#FAF9F5] border border-[#EFECE2]">
                <div className="text-[20px] font-bold text-[#14291D] tabular-nums">
                  {selectedPrisonObj ? (selectedPrisonObj.is_active ? 1 : 0) : activeFacilities}
                </div>
                <div className="text-[11px] text-[#5B6B5E] mt-0.5">Facilities</div>
              </div>
              <div className="p-3 rounded bg-[#FAF9F5] border border-[#EFECE2]">
                <div className="text-[20px] font-bold text-[#14291D] tabular-nums">
                  {selectedPrisonObj ? selectedPrisonObj.prisoner_count : filteredPrisoners.length}
                </div>
                <div className="text-[11px] text-[#5B6B5E] mt-0.5">Prisoners</div>
              </div>
              <div className="p-3 rounded bg-[#FAF9F5] border border-[#EFECE2]">
                <div className="text-[20px] font-bold text-[#14291D] tabular-nums">
                  {selectedPrisonObj ? selectedPrisonObj.officer_count : totalOfficers}
                </div>
                <div className="text-[11px] text-[#5B6B5E] mt-0.5">Officers</div>
              </div>
              <div className="p-3 rounded bg-[#FAF9F5] border border-[#EFECE2]">
                <div className="text-[20px] font-bold text-[#14291D] tabular-nums">
                  {selectedPrisonObj ? selectedPrisonObj.source_count : totalSources}
                </div>
                <div className="text-[11px] text-[#5B6B5E] mt-0.5">Audio Sources</div>
              </div>
            </div>
          ) : (
            <div className="p-5 text-center text-[12px] text-[#5B6B5E]">
              Create a facility in Prisoner Management to track officers and authorised audio feeds.
            </div>
          )}
        </section>

        <section className="lg:col-span-6 bg-white border border-[#E2DFD2] rounded-md overflow-hidden">
          <div className="px-4 py-2.5 bg-[#FAF8F1] border-b border-[#E8E4D5] flex items-center justify-between">
            <div className="flex items-center gap-2 text-[13px] font-semibold text-[#17231B]">
              <Clock className="w-4 h-4 text-[#173826]" />
              <span>Recent Operations</span>
            </div>
            <Link
              href="/audit-logs"
              className="text-[12px] font-medium text-[#173826] hover:underline inline-flex items-center gap-1"
            >
              View logs <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
          {recentAuditLogs.length > 0 ? (
            <div className="divide-y divide-[#EFECE2]">
              {recentAuditLogs.slice(0, 4).map((log) => (
                <div
                  key={log.id}
                  className="px-4 py-2.5 grid grid-cols-12 gap-2 items-center text-[12.5px] hover:bg-[#FAF9F5]"
                >
                  <div className="col-span-5 font-medium text-[#18291F] truncate">
                    {log.action.replace(/_/g, " ")}
                  </div>
                  <div className="col-span-3 font-mono text-[11px] text-[#4C5D52] truncate">
                    {log.resource_type}
                  </div>
                  <div className="col-span-4 text-right text-[11px] text-[#66766B] tabular-nums whitespace-nowrap">
                    {formatDateTime(log.created_at)}
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="p-5 text-center text-[12px] text-[#5B6B5E]">
              Every registration, upload, alert review, and case update is recorded here automatically.
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
