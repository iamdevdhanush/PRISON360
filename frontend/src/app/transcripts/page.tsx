"use client";

import React, { useEffect, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, Search, X } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { TranscriptLine } from "@/components/TranscriptLine";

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
    <div className="space-y-5 animate-p360-enter">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2">
        <div>
          <h1 className="font-display text-[26px] font-bold tracking-[-0.03em] text-[#141619]">
            Transcript Explorer
          </h1>
          <p className="text-[13px] text-[#575B62] mt-0.5">
            Cross-script search across Kannada, Hindi, English, and code-mixed conversations.
          </p>
        </div>
        <span className="px-2.5 py-1 rounded-full bg-white border border-[#E2E2DB] text-[11.5px] font-medium text-[#575B62] tabular-nums w-fit">
          {rows.length} match{rows.length !== 1 ? "es" : ""}
        </span>
      </div>

      {/* Calm Filter Bar */}
      <div className="p360-card p-3.5 flex flex-wrap items-center gap-2.5">
        <div className="relative flex-1 min-w-[220px]">
          <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[#8A8F98]" />
          <input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search spoken words (e.g. jail, ಜೈಲ್, wall, ಗೋಡೆ)…"
            className="w-full pl-8 pr-7 py-2 bg-[#FAFAF8] border border-[#E2E2DB] rounded-md text-[13px] focus:bg-white focus:outline-none focus:border-[#141619]"
          />
          {q && (
            <button
              type="button"
              onClick={() => setQ("")}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[#8A8F98] hover:text-[#141619]"
              aria-label="Clear search"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <select
          value={language}
          onChange={(e) => setLanguage(e.target.value)}
          className="h-9 px-3 bg-[#FAFAF8] border border-[#E2E2DB] rounded-md text-[12.5px] text-[#3C4047]"
        >
          <option value="">All languages</option>
          <option value="en">English</option>
          <option value="kn">Kannada</option>
          <option value="hi">Hindi</option>
          <option value="kn-en">Kannada–English</option>
          <option value="hi-en">Hindi–English</option>
        </select>

        <select
          value={category}
          onChange={(e) => setCategory(e.target.value)}
          className="h-9 px-3 bg-[#FAFAF8] border border-[#E2E2DB] rounded-md text-[12.5px] text-[#3C4047]"
        >
          <option value="">All categories</option>
          <option value="THREAT">Threatening</option>
          <option value="VIOLENCE">Violence</option>
          <option value="ESCAPE">Escape</option>
          <option value="EMERGENCY_DISTRESS">Emergency / Distress</option>
          <option value="INTIMIDATION">Intimidation</option>
          <option value="PROHIBITED_ACTIVITY">Prohibited Activity</option>
          <option value="ABUSE">Abusive</option>
        </select>

        <button
          type="button"
          onClick={() => setFlaggedOnly((v) => !v)}
          className={`h-9 px-3 rounded-md text-[12.5px] font-medium border transition cursor-pointer ${
            flaggedOnly
              ? "bg-[#B42318] border-[#B42318] text-white"
              : "bg-[#FAFAF8] border-[#E2E2DB] text-[#575B62] hover:text-[#141619]"
          }`}
        >
          Flagged only
        </button>
      </div>

      {/* Unified Clean Transcript Stream */}
      <div className="p360-card overflow-hidden">
        {rows.length === 0 ? (
          <div className="p-12 text-center text-[13px] text-[#7C8088]">
            No transcript lines match your filters.
          </div>
        ) : (
          <div className="divide-y divide-[#F1F1EC]">
            {rows.map((r) => (
              <TranscriptLine
                key={r.id}
                speakerLabel={r.speaker_label}
                text={r.text}
                startSec={r.start_time_sec}
                endSec={r.end_time_sec}
                languageLabel={r.language_label}
                isFlagged={r.is_flagged && r.detection_category !== "ROUTINE"}
                priority={r.detection_priority}
                categoryName={r.detection_category_name}
                contextLabel={r.context_classification}
                textMode={r.text_mode}
                rightSlot={
                  r.recording_id ? (
                    <Link
                      href={`/recordings?id=${r.recording_id}&t=${r.start_time_sec}`}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#F4F4F0] hover:bg-[#141619] hover:text-white text-[11px] font-medium text-[#3C4047] transition"
                    >
                      {r.recording_ref || "Audio"}
                      <ArrowUpRight className="w-3 h-3" />
                    </Link>
                  ) : null
                }
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
