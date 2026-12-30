"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { Download } from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { API_BASE, apiFetch, getStoredToken, tunnelHeaders } from "@/lib/api";

interface AnalyticsData {
  data_disclaimer: string;
  summary: {
    total_recordings: number;
    total_alerts: number;
    pending_alerts: number;
    resolved_alerts: number;
    false_positives: number;
    measured_false_positive_rate_pct: number | null;
    avg_acknowledgement_time_sec: number | null;
  };
  category_distribution: { category: string; count: number }[];
  incident_category_distribution?: { category: string; count: number }[];
  language_breakdown: { language: string; segments: number }[];
  review_outcomes: { status: string; count: number }[];
  model_evaluation: {
    benchmark_status: string;
    precision: number | null;
    recall: number | null;
    f1_score: number | null;
    note: string;
  };
}

export default function ReportsPage() {
  const [data, setData] = useState<AnalyticsData | null>(null);

  useEffect(() => {
    apiFetch<AnalyticsData>("/reports/analytics").then(setData).catch(() => {});
  }, []);

  async function downloadCsv() {
    const token = getStoredToken() || "";
    const res = await fetch(`${API_BASE}/reports/export.csv`, {
      headers: { Authorization: `Bearer ${token}`, ...tunnelHeaders() },
    });
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "prison360_incidents_report.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  if (!data) {
    return <div className="py-10 text-sm text-ink-secondary">Loading operational analytics…</div>;
  }

  const s = data.summary;

  return (
    <div className="space-y-6">
      <div className="border-b border-canvas-border pb-4 flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-ink">
            Reports &amp; Analytics
          </h1>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href="/admin?tab=audit"
            className="px-3 py-2 bg-white border border-canvas-border hover:border-obsidian text-[13px] font-medium rounded-sm text-ink"
          >
            Audit Logs
          </Link>
          <button
            onClick={downloadCsv}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-obsidian text-white text-[13px] font-medium rounded-sm"
          >
            <Download className="w-4 h-4 text-amberx" /> Export Incidents CSV
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-canvas-border divide-y lg:divide-y-0 lg:divide-x divide-canvas-border rounded-sm">
        {[
          { label: "Total Recordings", value: s.total_recordings, sub: "Persisted database records" },
          { label: "Pending Alerts", value: s.pending_alerts, sub: `${s.total_alerts} total alerts` },
          { label: "False Positive Rate", value: s.measured_false_positive_rate_pct != null ? `${s.measured_false_positive_rate_pct}%` : "N/A", sub: `${s.false_positives} FP / ${s.resolved_alerts + s.false_positives} reviewed` },
          { label: "Avg Ack Time", value: s.avg_acknowledgement_time_sec != null ? `${s.avg_acknowledgement_time_sec}s` : "N/A", sub: "Measured from acknowledged alerts" },
        ].map((item) => (
          <div key={item.label} className="p-5">
            <div className="text-[11px] uppercase tracking-wider text-ink-secondary">{item.label}</div>
            <div className="text-2xl font-semibold tabular-nums mt-1 text-ink">{item.value}</div>
            <div className="text-[11px] text-ink-tertiary mt-1">{item.sub}</div>
          </div>
        ))}
      </div>

      <div className="grid lg:grid-cols-2 gap-6">
        <section className="bg-white border border-canvas-border rounded-sm p-5">
          <h2 className="text-[14px] font-semibold text-ink mb-4">Category-Wise Incident Reports</h2>
          {(data.incident_category_distribution && data.incident_category_distribution.length > 0
            ? data.incident_category_distribution
            : data.category_distribution
          ).length === 0 ? (
            <div className="h-[240px] flex items-center justify-center text-sm text-ink-tertiary border border-dashed border-canvas-border rounded-sm">
              Insufficient data — no flagged categories recorded yet.
            </div>
          ) : (
            <div className="h-[240px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={
                    data.incident_category_distribution && data.incident_category_distribution.length > 0
                      ? data.incident_category_distribution
                      : data.category_distribution
                  }
                >
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E5E5E0" />
                  <XAxis dataKey="category" tick={{ fontSize: 10, fill: "#525E49" }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "#525E49" }} />
                  <Tooltip contentStyle={{ background: "#FFFFFF", border: "1px solid #E5E5E0", color: "#1D2418", fontSize: "12px" }} />
                  <Bar dataKey="count" fill="#B42318" radius={[2, 2, 0, 0]} barSize={28} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>

        <section className="bg-white border border-canvas-border rounded-sm p-5">
          <h2 className="text-[14px] font-semibold text-ink mb-4">Language-Wise Transcript Segments</h2>
          {data.language_breakdown.length === 0 ? (
            <div className="h-[240px] flex items-center justify-center text-sm text-ink-tertiary border border-dashed border-canvas-border rounded-sm">
              Insufficient data — no transcript segments recorded yet.
            </div>
          ) : (
            <div className="h-[240px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.language_breakdown}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E5E5E0" />
                  <XAxis dataKey="language" tick={{ fontSize: 11, fill: "#525E49" }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "#525E49" }} />
                  <Tooltip contentStyle={{ background: "#FFFFFF", border: "1px solid #E5E5E0", color: "#1D2418", fontSize: "12px" }} />
                  <Bar dataKey="segments" fill="#0A0A0A" radius={[2, 2, 0, 0]} barSize={32} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>

        <section className="bg-white border border-canvas-border rounded-sm p-5">
          <h2 className="text-[14px] font-semibold text-ink mb-4">Alert Review Outcomes</h2>
          {data.review_outcomes.length === 0 ? (
            <div className="h-[240px] flex items-center justify-center text-sm text-ink-tertiary border border-dashed border-canvas-border rounded-sm">
              Insufficient data — no alerts reviewed yet.
            </div>
          ) : (
            <div className="h-[240px]">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data.review_outcomes}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} stroke="#E5E5E0" />
                  <XAxis dataKey="status" tick={{ fontSize: 11, fill: "#525E49" }} />
                  <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "#525E49" }} />
                  <Tooltip contentStyle={{ background: "#FFFFFF", border: "1px solid #E5E5E0", color: "#1D2418", fontSize: "12px" }} />
                  <Bar dataKey="count" fill="#7C8D5B" radius={[2, 2, 0, 0]} barSize={32} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </section>
      </div>

      <section className="bg-white border border-canvas-border rounded-sm p-5">
        <div className="flex items-center justify-between flex-wrap gap-2">
          <h2 className="text-[14px] font-semibold text-ink">Model Evaluation Metrics</h2>
          <span className="font-mono text-[11px] px-2 py-0.5 bg-canvas-subtle border border-canvas-border rounded-sm">
            {data.model_evaluation.benchmark_status}
          </span>
        </div>
        <p className="text-[13px] text-ink-secondary mt-2">{data.model_evaluation.note}</p>
      </section>
    </div>
  );
}

