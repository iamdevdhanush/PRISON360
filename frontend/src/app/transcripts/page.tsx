"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { Search } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { formatDuration } from "@/lib/format";
import { ContextBadge, PriorityBadge } from "@/components/Badges";

interface SearchRow {
  id: string;
  recording_id?: string | null;
  recording_ref?: string | null;
  recording_title?: string | null;
  start_time_sec: number;
  end_time_sec: number;
  speaker_label: string;
  speaker_uncertainty?: boolean;
  language_code: string;
  language_label: string;
  text_mode?: string;
  text: string;
  is_flagged: boolean;
  detection_category: string;
  detection_category_name: string;
  detection_priority: string;
  context_classification: string;
}

export default function TranscriptsPage() {
  const [rows, setRows] = useState<SearchRow[]>([]);
  const [q, setQ] = useState("");
  const [language, setLanguage] = useState("");
  const [category, setCategory] = useState("");
  const [flaggedOnly, setFlaggedOnly] = useState(false);

  useEffect(() => {
    const p = new URLSearchParams();
    if (q) p.set("q", q);
    if (language) p.set("language", language);
    if (category) p.set("category", category);
    if (flaggedOnly) p.set("flagged_only", "true");
    apiFetch<SearchRow[]>(`/transcripts/search?${p.toString()}`).then(setRows).catch(() => {});
  }, [q, language, category, flaggedOnly]);

  return (
    <div className="space-y-6">
      <div className="border-b border-canvas-border pb-4">
        <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-secondary">
          Searchable Multilingual Conversation Archive
        </div>
        <h1 className="text-2xl font-semibold tracking-tight text-ink mt-1">
          Transcript Explorer
        </h1>
      </div>

      <div className="bg-white border border-canvas-border rounded-sm p-4 flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 absolute left-3 top-2.5 text-ink-tertiary" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search across Kannada, English, and Hindi transcripts…"
            className="w-full pl-9 pr-3 py-2 bg-canvas border border-canvas-border rounded-sm text-sm focus:outline-none focus:border-obsidian"
          />
        </div>
        <select value={language} onChange={(e) => setLanguage(e.target.value)} className="px-3 py-2 bg-canvas border border-canvas-border rounded-sm text-[13px]">
          <option value="">All Languages</option>
          <option value="en">English</option>
          <option value="kn">Kannada</option>
          <option value="hi">Hindi</option>
          <option value="kn-en">Mixed Kannada–English</option>
          <option value="hi-en">Mixed Hindi–English</option>
        </select>
        <select value={category} onChange={(e) => setCategory(e.target.value)} className="px-3 py-2 bg-canvas border border-canvas-border rounded-sm text-[13px]">
          <option value="">All Categories</option>
          <option value="THREAT">Threatening</option>
          <option value="VIOLENCE">Violence</option>
          <option value="ESCAPE">Escape</option>
          <option value="EMERGENCY_DISTRESS">Emergency / Distress</option>
          <option value="INTIMIDATION">Intimidation</option>
          <option value="PROHIBITED_ACTIVITY">Prohibited Activity</option>
          <option value="ABUSE">Abusive</option>
        </select>
        <label className="inline-flex items-center gap-1.5 text-[13px] text-ink-secondary cursor-pointer">
          <input type="checkbox" checked={flaggedOnly} onChange={(e) => setFlaggedOnly(e.target.checked)} />
          Flagged only
        </label>
      </div>

      <div className="bg-white border border-canvas-border rounded-sm divide-y divide-canvas-border">
        {rows.length === 0 ? (
          <div className="p-10 text-center text-sm text-ink-tertiary">No transcript segments match your filters.</div>
        ) : (
          rows.map((r) => (
            <div key={r.id} className={`p-4 ${r.is_flagged ? "bg-critical-soft/30 border-l-2 border-l-critical" : ""}`}>
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-mono text-[11.5px] px-1.5 py-0.5 bg-canvas border border-canvas-border rounded-sm">
                    {formatDuration(r.start_time_sec)}–{formatDuration(r.end_time_sec)}
                  </span>
                  <span className="text-[11.5px] px-1.5 py-0.5 bg-canvas-subtle rounded-sm text-ink-secondary">{r.language_label}</span>
                  {r.text_mode === "ENGLISH_TRANSLATION" && (
                    <span className="text-[10.5px] px-1.5 py-0.5 bg-amberx-soft border border-canvas-border rounded-sm text-[#0A0A0A] font-medium">
                      English Translation
                    </span>
                  )}
                  {r.recording_ref && <span className="font-mono text-[11.5px] text-ink-secondary">{r.recording_ref}</span>}
                </div>
                <div className="flex items-center gap-2">
                  <ContextBadge context={r.context_classification} />
                  {r.detection_category !== "ROUTINE" && <PriorityBadge priority={r.detection_priority} />}
                  {r.recording_id && (
                    <Link href={`/recordings?id=${r.recording_id}&t=${r.start_time_sec}`} className="text-[12px] text-[#0A0A0A] font-medium hover:underline">
                      Open Audio
                    </Link>
                  )}
                </div>
              </div>
              <p className="mt-2 text-[13.5px] text-ink leading-relaxed">{r.text}</p>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

