"use client";

import React, { useState } from "react";
import { ChevronDown, ChevronUp, Play, ShieldAlert } from "lucide-react";
import { formatDuration } from "@/lib/format";
import { PriorityBadge } from "@/components/Badges";

interface TranscriptLineProps {
  speakerLabel: string;
  text: string;
  startSec: number;
  endSec?: number;
  languageLabel?: string;
  isFlagged?: boolean;
  priority?: string;
  categoryName?: string;
  contextLabel?: string;
  explanation?: string;
  matchedSignals?: string[];
  asrConfidence?: number | null;
  riskConfidence?: number | null;
  engine?: string;
  textMode?: string;
  onSeek?: () => void;
  rightSlot?: React.ReactNode;
  compact?: boolean;
}

function shortSpeaker(raw: string): { display: string; initials: string; isPrisoner: boolean; isVisitor: boolean } {
  const low = (raw || "").toLowerCase();
  if (low.includes("prisoner")) return { display: "Prisoner", initials: "P", isPrisoner: true, isVisitor: false };
  if (low.includes("visitor")) return { display: "Visitor", initials: "V", isPrisoner: false, isVisitor: true };
  const m = raw.match(/\d+/);
  return {
    display: raw || "Speaker",
    initials: m ? `S${m[0]}` : (raw || "S").slice(0, 2).toUpperCase(),
    isPrisoner: false,
    isVisitor: false,
  };
}

function highlightSignals(text: string, signals?: string[]): React.ReactNode {
  const terms = Array.from(
    new Set(
      (signals || [])
        .flatMap((s) => s.split("+"))
        .map((s) => s.trim())
        .filter((s) => s.length >= 2)
    )
  ).sort((a, b) => b.length - a.length);
  if (!terms.length || !text) return text;
  const escaped = terms.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  const parts = text.split(new RegExp(`(${escaped.join("|")})`, "gi"));
  if (parts.length <= 1) return text;
  const set = new Set(terms.map((t) => t.toLowerCase()));
  return parts.map((p, i) =>
    set.has(p.toLowerCase()) ? (
      <mark key={i} className="bg-[#FEF2F2] text-[#DC2626] border border-[#FECACA] px-1 rounded font-semibold not-italic">
        {p}
      </mark>
    ) : (
      <React.Fragment key={i}>{p}</React.Fragment>
    )
  );
}

/**
 * Clean, human-readable transcript row used across Live Call, Live Monitor, and Transcript Explorer.
 * Keeps routine dialogue effortless to scan and hides developer metadata behind an optional Details toggle.
 */
export function TranscriptLine({
  speakerLabel,
  text,
  startSec,
  endSec,
  languageLabel,
  isFlagged = false,
  priority,
  categoryName,
  contextLabel,
  explanation,
  matchedSignals,
  asrConfidence,
  riskConfidence,
  engine,
  textMode,
  onSeek,
  rightSlot,
  compact = false,
}: TranscriptLineProps) {
  const [open, setOpen] = useState(false);
  const sp = shortSpeaker(speakerLabel);
  const hasDetails = Boolean(
    isFlagged || explanation || matchedSignals?.length || typeof asrConfidence === "number" || typeof riskConfidence === "number" || engine
  );

  const shortLang = (languageLabel || "")
    .replace(/\s*\(.*?\)\s*/g, "")
    .replace("Mixed Kannada–English", "KN·EN")
    .replace("Mixed Kannada-English", "KN·EN")
    .replace("Mixed Telugu–English", "TE·EN")
    .replace("Mixed Telugu-English", "TE·EN")
    .replace("Mixed Malayalam–English", "ML·EN")
    .replace("Mixed Malayalam-English", "ML·EN")
    .replace("Mixed Tamil–English", "TA·EN")
    .replace("Mixed Tamil-English", "TA·EN")
    .replace("Mixed Hindi–English", "HI·EN")
    .replace("Mixed Hindi-English", "HI·EN")
    .trim();

  const avatarCls = sp.isPrisoner
    ? "bg-[#0F172A] text-white"
    : sp.isVisitor
      ? "bg-[#EFF6FF] text-[#1D4ED8] border border-[#BFDBFE]"
      : "bg-[#F1F5F9] text-[#334155] border border-[#E2E8F0]";

  const asrPct = typeof asrConfidence === "number" ? Math.round(asrConfidence * 100) : null;
  const riskPct = typeof riskConfidence === "number" ? Math.round(riskConfidence * 100) : null;
  const hasTimestampRange = typeof endSec === "number" && endSec > startSec;

  return (
    <div
      className={`relative px-5 ${compact ? "py-3" : "py-3.5"} transition-colors ${
        isFlagged ? "bg-[#FEF2F2]/45 hover:bg-[#FEF2F2]/70" : "hover:bg-[#F8FAFC]"
      }`}
    >
      {isFlagged && (
        <span aria-hidden="true" className="absolute left-0 top-0 bottom-0 w-[3px] bg-[#DC2626]" />
      )}

      <div className="flex items-start gap-3">
        {/* Clean Avatar */}
        <span
          className={`mt-0.5 w-7 h-7 rounded-full text-[11px] font-semibold flex items-center justify-center shrink-0 ${avatarCls}`}
        >
          {sp.initials}
        </span>

        {/* Message Body */}
        <div className="flex-1 min-w-0">
          {/* Quiet Metadata Row */}
          <div className="flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-2 text-[12px] min-w-0">
              <span className="font-semibold text-[#0F172A]">{sp.display}</span>
              {onSeek ? (
                <button
                  type="button"
                  onClick={onSeek}
                  className="inline-flex items-center gap-1 font-mono text-[11px] text-[#1D4ED8] hover:text-[#1E40AF] tabular-nums cursor-pointer"
                >
                  <Play className="w-2.5 h-2.5 fill-current" />
                  {formatDuration(startSec)}
                </button>
              ) : (
                <span className="font-mono text-[11px] text-[#64748B] tabular-nums">
                  {formatDuration(startSec)}
                  {hasTimestampRange ? `–${formatDuration(endSec!)}` : ""}
                </span>
              )}
              {shortLang && (
                <span className="px-1.5 py-[1px] rounded bg-[#F1F5F9] text-[10px] font-medium text-[#475569]">
                  {shortLang}
                </span>
              )}
              {textMode === "ENGLISH_TRANSLATION" && (
                <span className="px-1.5 py-[1px] rounded bg-[#FFFBEB] border border-[#FDE68A] text-[10px] font-medium text-[#B45309]">
                  EN Translation
                </span>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              {isFlagged && priority && <PriorityBadge priority={priority} />}
              {rightSlot}
            </div>
          </div>

          {/* Primary Spoken Text — Front & Center */}
          <p className="mt-1 text-[14.5px] leading-[1.55] text-[#0F172A] font-normal break-words">
            {isFlagged ? highlightSignals(text, matchedSignals) : text}
          </p>

          {/* Flag Summary Strip (only for flagged lines!) */}
          {(isFlagged || (hasDetails && open)) && (
            <div className="mt-1.5 flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-1.5 text-[11.5px] flex-wrap">
                {isFlagged && (
                  <>
                    <ShieldAlert className="w-3.5 h-3.5 text-[#DC2626] shrink-0" />
                    <span className="font-medium text-[#DC2626]">
                      {categoryName || "Flagged indicator"}
                    </span>
                    {matchedSignals && matchedSignals.length > 0 && (
                      <>
                        <span className="text-[#CBD5E1]">·</span>
                        {matchedSignals.map((sig, i) => (
                          <span
                            key={i}
                            className="px-1.5 py-[1px] rounded bg-white border border-[#FECACA] text-[#DC2626] font-mono text-[10.5px]"
                          >
                            {sig}
                          </span>
                        ))}
                      </>
                    )}
                  </>
                )}
              </div>

              {hasDetails && (
                <button
                  type="button"
                  onClick={() => setOpen((v) => !v)}
                  className="inline-flex items-center gap-0.5 text-[11px] font-medium text-[#64748B] hover:text-[#0F172A] transition cursor-pointer ml-auto"
                >
                  {open ? (
                    <>
                      Hide <ChevronUp className="w-3 h-3" />
                    </>
                  ) : (
                    <>
                      Details <ChevronDown className="w-3 h-3" />
                    </>
                  )}
                </button>
              )}
            </div>
          )}

          {/* Tiny hover/inline Details link for non-flagged lines only when needed */}
          {!isFlagged && !open && asrPct !== null && asrPct < 60 && (
            <div className="mt-1 text-[10.5px] text-[#B45309]">
              Low transcription clarity ({asrPct}%)
            </div>
          )}

          {/* Expandable Technical Audit Details */}
          {open && (
            <div className="mt-2 p-2.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-[11.5px] text-[#475569] space-y-1 animate-p360-enter">
              {explanation && <p className="leading-relaxed">{explanation}</p>}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 pt-0.5 font-mono text-[10.5px] text-[#64748B]">
                {contextLabel && <span>Context: {contextLabel}</span>}
                {asrPct !== null && <span>ASR: {asrPct}%</span>}
                {riskPct !== null && <span>Rule score: {riskPct}%</span>}
                {engine && <span>Engine: {engine}</span>}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

