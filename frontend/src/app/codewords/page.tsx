"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertCircle,
  BookOpenText,
  CheckCircle2,
  Edit3,
  FileAudio,
  History,
  Info,
  MessageSquareText,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import { API_BASE, apiFetch, getStoredToken, tunnelHeaders } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { formatDateTime } from "@/lib/format";
import { EmptyState } from "@/components/EmptyState";

const ALLOWED_AUDIO_EXTS = [".wav", ".mp3", ".m4a", ".ogg", ".webm", ".flac"];

interface CodeWordOverview {
  total_analyses: number;
  potential_expression_matches: number;
  pending_officer_reviews: number;
  confirmed_dictionary_matches: number;
  active_lexicon_entries: number;
  dismissed_analyses: number;
  gemini_enabled: boolean;
  gemini_configured: boolean;
  gemini_model: string;
  asr_provider: string;
  external_transmission_notice: string;
}

interface CodeWordEntry {
  id: string;
  expression: string;
  normalized_expression: string;
  language: string;
  alternative_spellings: string[];
  contextual_definition: string;
  category: string;
  provenance: string;
  confidence: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

interface CodeWordMatch {
  entry_id?: string | null;
  expression: string;
  matched_text: string;
  language: string;
  category: string;
  provenance: string;
  lexicon_definition: string;
  excerpt: string;
  status: string;
  possible_interpretation: string;
  ordinary_literal_interpretation: string;
  uncertainty_explanation: string;
  additional_context_needed: string;
  context_cues: string[];
  occurrence_count: number;
  dictionary_confidence?: number | null;
  source: string;
}

interface CodeWordReview {
  id: string;
  analysis_id: string;
  officer_id?: string | null;
  decision: string;
  comments: string;
  reviewed_at: string;
}

interface CodeWordAnalysis {
  id: string;
  analysis_source: string;
  transcript_text: string;
  language: string;
  language_label: string;
  overall_status: string;
  lexicon_match_status: string;
  gemini_status: string;
  gemini_summary?: string | null;
  asr_engine?: string | null;
  asr_status?: string | null;
  asr_note?: string | null;
  matches: CodeWordMatch[];
  uncertainty_notice: string;
  review_status: string;
  latest_review?: CodeWordReview | null;
  reviews: CodeWordReview[];
  created_at: string;
}

function NeutralStatusBadge({ status }: { status: string }) {
  const map: Record<string, string> = {
    "Potential Match": "bg-[#FFFAEB] text-[#D97706] border-[#FEDF89]",
    Ambiguous: "bg-[#F4F4F1] text-[#334155] border-[#CBD5E1]",
    "Insufficient Context": "bg-[#F4F4F1] text-[#475569] border-[#E2E8F0]",
    "Human Confirmed": "bg-[#ECFDF5] text-[#059669] border-[#A7F3D0]",
    Dismissed: "bg-[#F8FAFC] text-[#64748B] border-[#E2E8F0]",
    "Needs More Context": "bg-[#FFFAEB] text-[#D97706] border-[#FEDF89]",
    "No Match": "bg-[#F8FAFC] text-[#475569] border-[#E2E8F0]",
    "Pending Review": "bg-[#FFFAEB] text-[#93370D] border-[#FEDF89]",
  };
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-full border text-[10.5px] font-semibold whitespace-nowrap ${
        map[status] || "bg-[#F4F4F1] text-[#475569] border-[#E2E8F0]"
      }`}
    >
      {status}
    </span>
  );
}

function highlightTerm(excerpt: string, term: string): React.ReactNode {
  if (!term || !excerpt) return excerpt;
  const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const parts = excerpt.split(new RegExp(`(${escaped})`, "gi"));
  if (parts.length <= 1) return excerpt;
  return parts.map((p, i) =>
    p.toLowerCase() === term.toLowerCase() ? (
      <mark key={i} className="bg-[#FFFAEB] text-[#93370D] border border-[#FEDF89] px-1 rounded font-semibold not-italic">
        {p}
      </mark>
    ) : (
      <React.Fragment key={i}>{p}</React.Fragment>
    )
  );
}

function AnalysisResultPanel({
  analysis,
  canManage,
  onReview,
}: {
  analysis: CodeWordAnalysis;
  canManage: boolean;
  onReview: (analysisId: string, decision: "CONFIRM" | "DISMISS" | "NEEDS_MORE_CONTEXT", comments: string) => Promise<void>;
}) {
  const [comments, setComments] = useState("");
  const [saving, setSaving] = useState(false);

  async function submitDecision(decision: "CONFIRM" | "DISMISS" | "NEEDS_MORE_CONTEXT") {
    setSaving(true);
    try {
      await onReview(analysis.id, decision, comments);
      setComments("");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="p360-card overflow-hidden animate-p360-enter">
      <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-2 bg-[#F8FAFC]">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-mono text-[11px] text-[#64748B]">{analysis.id.slice(0, 8)}</span>
          <span className="px-2 py-0.5 rounded bg-white border border-[#E2E8F0] text-[10.5px] font-medium text-[#334155]">
            {analysis.analysis_source}
          </span>
          <span className="px-2 py-0.5 rounded bg-[#F1F5F9] text-[10.5px] font-medium text-[#475569]">
            {analysis.language_label}
          </span>
          <NeutralStatusBadge status={analysis.overall_status} />
        </div>
        <div className="flex items-center gap-2 text-[11px] text-[#64748B] font-mono">
          <span>Lexicon: {analysis.lexicon_match_status}</span>
          <span>·</span>
          <span>Engine: Sarvam Base + Local Rules</span>
        </div>
      </div>

      <div className="p-5 space-y-4">
        {/* Transcript Preview */}
        <div className="p-3.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
          <div className="text-[10.5px] uppercase tracking-wider font-semibold text-[#64748B] mb-1">
            {analysis.analysis_source === "AUDIO" ? `Transcribed Audio (${analysis.asr_engine || "ASR"})` : "Input Transcript"}
          </div>
          <p className="text-[14px] leading-relaxed text-[#0F172A]">{analysis.transcript_text}</p>
        </div>

        {/* Guardrail Note */}
        <div className="px-3.5 py-2 rounded-md bg-[#FAFAF6] border border-[#E2E8F0] text-[11.5px] text-[#475569] flex items-center gap-2">
          <Info className="w-3.5 h-3.5 text-[#0F172A] shrink-0" />
          <span>{analysis.uncertainty_notice}</span>
        </div>

        {analysis.gemini_summary && (
          <div className="text-[12px] text-[#475569] flex items-start gap-2">
            <Sparkles className="w-3.5 h-3.5 text-[#0F172A] shrink-0 mt-0.5" />
            <span>{analysis.gemini_summary}</span>
          </div>
        )}

        {/* Matches */}
        {analysis.matches.length === 0 ? (
          <div className="py-6 text-center text-[13px] text-[#64748B] border border-dashed border-[#E2E8F0] rounded-lg">
            No active dictionary expressions matched this transcript.
          </div>
        ) : (
          <div className="space-y-3">
            {analysis.matches.map((m, idx) => (
              <div key={`${m.expression}-${idx}`} className="p-4 rounded-lg border border-[#E2E8F0] bg-white space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-[14px] font-semibold text-[#0F172A]">{m.expression}</span>
                    <span className="px-1.5 py-0.5 rounded bg-[#F1F5F9] text-[10.5px] font-medium text-[#475569]">
                      {m.language.toUpperCase()}
                    </span>
                    <span className="px-1.5 py-0.5 rounded bg-[#F1F5F9] text-[10.5px] font-mono text-[#475569]">
                      {m.category}
                    </span>
                    <span className="text-[11px] text-[#64748B]">{m.source}</span>
                  </div>
                  <NeutralStatusBadge status={m.status} />
                </div>

                <p className="text-[13.5px] leading-relaxed text-[#1E293B] pl-3 border-l-2 border-[#3B82F6]">
                  “{highlightTerm(m.excerpt, m.matched_text)}”
                </p>

                <div className="grid sm:grid-cols-2 gap-3 text-[12px]">
                  <div className="p-3 rounded-md bg-[#F8FAFC] border border-[#E2E8F0]">
                    <div className="font-semibold text-[#0F172A] mb-0.5">Possible Contextual Interpretation</div>
                    <p className="text-[#475569] leading-snug">{m.possible_interpretation}</p>
                    <div className="text-[10.5px] text-[#64748B] mt-1">Provenance: {m.provenance}</div>
                  </div>
                  <div className="p-3 rounded-md bg-[#F8FAFC] border border-[#E2E8F0]">
                    <div className="font-semibold text-[#0F172A] mb-0.5">Ordinary Literal Interpretation</div>
                    <p className="text-[#475569] leading-snug">{m.ordinary_literal_interpretation}</p>
                  </div>
                </div>

                <div className="text-[11.5px] text-[#475569] space-y-1">
                  <div>
                    <strong className="text-[#334155]">Uncertainty:</strong> {m.uncertainty_explanation}
                  </div>
                  <div>
                    <strong className="text-[#334155]">Additional context helpful:</strong> {m.additional_context_needed}
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Officer Verification Panel */}
        {canManage && (
          <div className="pt-3 border-t border-[#E2E8F0] space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12px] font-semibold text-[#0F172A]">Officer Verification</span>
              <NeutralStatusBadge status={analysis.review_status} />
            </div>
            <input
              value={comments}
              onChange={(e) => setComments(e.target.value)}
              placeholder="Optional verification notes (stored separately from AI output)…"
              className="w-full px-3 py-2 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md text-[12.5px] focus:bg-white focus:outline-none focus:border-[#0F172A]"
            />
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={saving}
                onClick={() => submitDecision("CONFIRM")}
                className="px-3 py-1.5 rounded-md bg-[#059669] hover:bg-[#05603A] text-white text-[12px] font-semibold disabled:opacity-50 cursor-pointer"
              >
                Confirm Match
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => submitDecision("NEEDS_MORE_CONTEXT")}
                className="px-3 py-1.5 rounded-md bg-[#FFFAEB] border border-[#FEDF89] text-[#D97706] text-[12px] font-semibold disabled:opacity-50 cursor-pointer"
              >
                Needs More Context
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => submitDecision("DISMISS")}
                className="px-3 py-1.5 rounded-md bg-white border border-[#E2E8F0] text-[#475569] hover:text-[#0F172A] text-[12px] font-medium disabled:opacity-50 cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

type TabKey = "text" | "audio" | "lexicon" | "history";

export default function CodeWordsPage() {
  const { hasPermission } = useAuth();
  const canManage = hasPermission("alerts:manage");

  const [tab, setTab] = useState<TabKey>("text");
  const [overview, setOverview] = useState<CodeWordOverview | null>(null);
  const [notice, setNotice] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  // Text Analysis state
  const [textInput, setTextInput] = useState("");
  const [contextWindow, setContextWindow] = useState("");
  const [textLang, setTextLang] = useState("auto");
  const [textBusy, setTextBusy] = useState(false);
  const [latestAnalysis, setLatestAnalysis] = useState<CodeWordAnalysis | null>(null);

  // Audio Analysis state
  const [audioLang, setAudioLang] = useState("auto");
  const [audioBusy, setAudioBusy] = useState(false);
  const [audioProgress, setAudioProgress] = useState(0);
  const [audioError, setAudioError] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);

  // Dictionary state
  const [entries, setEntries] = useState<CodeWordEntry[]>([]);
  const [lexSearch, setLexSearch] = useState("");
  const [lexLang, setLexLang] = useState("all");
  const [entryModalOpen, setEntryModalOpen] = useState(false);
  const [editingEntry, setEditingEntry] = useState<CodeWordEntry | null>(null);
  const [eExpr, setEExpr] = useState("");
  const [eLang, setELang] = useState("en");
  const [eAlts, setEAlts] = useState("");
  const [eDef, setEDef] = useState("");
  const [eCat, setECat] = useState("CUSTOM_EXPRESSION");
  const [eProv, setEProv] = useState("Officer Curated");
  const [eConf, setEConf] = useState("0.5");

  // History state
  const [history, setHistory] = useState<CodeWordAnalysis[]>([]);
  const [selectedHistory, setSelectedHistory] = useState<CodeWordAnalysis | null>(null);

  const loadOverview = useCallback(async () => {
    const ov = await apiFetch<CodeWordOverview>("/codewords/overview");
    setOverview(ov);
  }, []);

  const loadLexicon = useCallback(async () => {
    const p = new URLSearchParams();
    if (lexSearch.trim()) p.set("search", lexSearch.trim());
    if (lexLang && lexLang !== "all") p.set("language", lexLang);
    const list = await apiFetch<CodeWordEntry[]>(`/codewords/lexicon?${p.toString()}`);
    setEntries(list);
  }, [lexSearch, lexLang]);

  const loadHistory = useCallback(async () => {
    const list = await apiFetch<CodeWordAnalysis[]>("/codewords/history?limit=50");
    setHistory(list);
  }, []);

  useEffect(() => {
    loadOverview().catch(() => {});
    loadLexicon().catch(() => {});
    loadHistory().catch(() => {});
  }, [loadOverview, loadLexicon, loadHistory]);

  async function handleTextAnalyze(e: React.FormEvent) {
    e.preventDefault();
    if (!textInput.trim()) return;
    setTextBusy(true);
    setNotice(null);
    try {
      const res = await apiFetch<CodeWordAnalysis>("/codewords/analyze-text", {
        method: "POST",
        body: JSON.stringify({
          transcript_text: textInput.trim(),
          language: textLang,
          context_window: contextWindow.trim() || undefined,
        }),
      });
      setLatestAnalysis(res);
      await Promise.all([loadOverview(), loadHistory()]);
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Text analysis failed." });
    } finally {
      setTextBusy(false);
    }
  }

  async function handleAudioUpload(file: File) {
    setAudioError("");
    const lower = file.name.toLowerCase();
    if (!ALLOWED_AUDIO_EXTS.some((ext) => lower.endsWith(ext))) {
      setAudioError(`Unsupported audio format. Allowed: ${ALLOWED_AUDIO_EXTS.join(", ")}`);
      return;
    }
    if (file.size > 100 * 1024 * 1024) {
      setAudioError("File exceeds 100 MB limit.");
      return;
    }
    setAudioBusy(true);
    setAudioProgress(0);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("language", audioLang);
      const token = getStoredToken() || "";
      const res = await new Promise<CodeWordAnalysis>((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", `${API_BASE}/codewords/analyze-audio`);
        if (token) xhr.setRequestHeader("Authorization", `Bearer ${token}`);
        for (const [k, v] of Object.entries(tunnelHeaders())) xhr.setRequestHeader(k, v);
        xhr.upload.onprogress = (ev) => {
          if (ev.lengthComputable) setAudioProgress(Math.round((ev.loaded / ev.total) * 100));
        };
        xhr.onload = () => {
          if (xhr.status >= 200 && xhr.status < 300) {
            resolve(JSON.parse(xhr.responseText));
          } else {
            try {
              reject(new Error(JSON.parse(xhr.responseText).detail || "Audio analysis failed."));
            } catch {
              reject(new Error("Audio analysis failed."));
            }
          }
        };
        xhr.onerror = () => reject(new Error("Network error during upload."));
        xhr.send(fd);
      });
      setLatestAnalysis(res);
      setNotice({ kind: "ok", text: `Audio transcribed (${res.asr_engine || "ASR"}) and analyzed independently.` });
      await Promise.all([loadOverview(), loadHistory()]);
    } catch (err) {
      setAudioError(err instanceof Error ? err.message : "Audio analysis failed.");
    } finally {
      setAudioBusy(false);
    }
  }

  function openNewEntry() {
    setEditingEntry(null);
    setEExpr("");
    setELang("en");
    setEAlts("");
    setEDef("");
    setECat("CUSTOM_EXPRESSION");
    setEProv("Officer Curated");
    setEConf("0.5");
    setEntryModalOpen(true);
  }

  function openEditEntry(entry: CodeWordEntry) {
    setEditingEntry(entry);
    setEExpr(entry.expression);
    setELang(entry.language);
    setEAlts((entry.alternative_spellings || []).join(", "));
    setEDef(entry.contextual_definition);
    setECat(entry.category);
    setEProv(entry.provenance);
    setEConf(String(entry.confidence));
    setEntryModalOpen(true);
  }

  async function saveEntry(e: React.FormEvent) {
    e.preventDefault();
    const payload = {
      expression: eExpr.trim(),
      language: eLang,
      alternative_spellings: eAlts.split(",").map((s) => s.trim()).filter(Boolean),
      contextual_definition: eDef.trim(),
      category: eCat.trim(),
      provenance: eProv.trim(),
      confidence: Math.max(0, Math.min(1, Number(eConf) || 0.5)),
    };
    try {
      if (editingEntry) {
        await apiFetch(`/codewords/lexicon/${editingEntry.id}`, { method: "PUT", body: JSON.stringify(payload) });
        setNotice({ kind: "ok", text: "Dictionary entry updated." });
      } else {
        await apiFetch("/codewords/lexicon", { method: "POST", body: JSON.stringify(payload) });
        setNotice({ kind: "ok", text: "Dictionary entry added." });
      }
      setEntryModalOpen(false);
      await Promise.all([loadLexicon(), loadOverview()]);
    } catch (err) {
      setNotice({ kind: "error", text: err instanceof Error ? err.message : "Failed to save entry." });
    }
  }

  async function toggleEntryActive(entry: CodeWordEntry) {
    await apiFetch(`/codewords/lexicon/${entry.id}`, {
      method: "PUT",
      body: JSON.stringify({ is_active: !entry.is_active }),
    });
    await Promise.all([loadLexicon(), loadOverview()]);
  }

  async function deleteEntry(entry: CodeWordEntry) {
    if (!window.confirm(`Delete dictionary entry "${entry.expression}"?`)) return;
    await apiFetch(`/codewords/lexicon/${entry.id}`, { method: "DELETE" });
    setNotice({ kind: "ok", text: "Dictionary entry deleted." });
    await Promise.all([loadLexicon(), loadOverview()]);
  }

  async function handleReview(
    analysisId: string,
    decision: "CONFIRM" | "DISMISS" | "NEEDS_MORE_CONTEXT",
    comments: string
  ) {
    const updated = await apiFetch<CodeWordAnalysis>(`/codewords/history/${analysisId}/review`, {
      method: "POST",
      body: JSON.stringify({ decision, comments }),
    });
    if (latestAnalysis?.id === analysisId) setLatestAnalysis(updated);
    if (selectedHistory?.id === analysisId) setSelectedHistory(updated);
    setNotice({ kind: "ok", text: `Review saved: ${updated.review_status}.` });
    await Promise.all([loadOverview(), loadHistory()]);
  }

  return (
    <div className="space-y-6 animate-p360-enter">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-[26px] font-bold tracking-[-0.03em] text-[#0F172A]">
            Code-Word Intelligence
          </h1>
          <p className="text-[13px] text-[#475569] mt-0.5">
            Multilingual coded-language analysis and contextual verification.
          </p>
        </div>
        <div className="flex items-center gap-2 text-[11px] font-mono">
          <span className="px-2.5 py-1 rounded-full border bg-[#ECFDF5] border-[#A7F3D0] text-[#059669]">
            Base AI: {overview?.asr_provider || "sarvam"} · Local Lexicon
          </span>
        </div>
      </div>

      {/* Section 1: Overview KPI Bar */}
      <section className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-[#E2E8F0]">
        {[
          { label: "Total Analyses", value: overview?.total_analyses ?? "—", sub: "Isolated from core alerts" },
          { label: "Potential Matches", value: overview?.potential_expression_matches ?? "—", sub: "Unverified candidates" },
          { label: "Pending Reviews", value: overview?.pending_officer_reviews ?? "—", sub: "Awaiting officer check" },
          { label: "Confirmed Matches", value: overview?.confirmed_dictionary_matches ?? "—", sub: "Human verified only" },
        ].map((k) => (
          <div key={k.label} className="px-5 py-4">
            <div className="text-[11px] font-medium uppercase tracking-[0.06em] text-[#64748B]">{k.label}</div>
            <div className="font-display text-[28px] font-semibold tabular-nums leading-none mt-2 text-[#0F172A]">
              {k.value}
            </div>
            <div className="text-[11.5px] text-[#64748B] mt-1.5">{k.sub}</div>
          </div>
        ))}
      </section>

      {overview?.external_transmission_notice && (
        <div className="px-4 py-2.5 rounded-lg bg-[#FAFAF6] border border-[#E2E8F0] text-[12px] text-[#475569] flex items-center gap-2">
          <Info className="w-3.5 h-3.5 text-[#0F172A] shrink-0" />
          <span>{overview.external_transmission_notice}</span>
        </div>
      )}

      {notice && (
        <div
          className={`px-4 py-2.5 rounded-lg border text-[12.5px] flex items-center justify-between gap-2 ${
            notice.kind === "ok"
              ? "bg-[#ECFDF5] border-[#A7F3D0] text-[#059669]"
              : "bg-[#FEF2F2] border-[#FECACA] text-[#DC2626]"
          }`}
        >
          <span className="flex items-center gap-2">
            {notice.kind === "ok" ? <CheckCircle2 className="w-4 h-4" /> : <AlertCircle className="w-4 h-4" />}
            {notice.text}
          </span>
          <button type="button" onClick={() => setNotice(null)} className="opacity-60 hover:opacity-100">
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="inline-flex items-center gap-1 bg-[#E2E8F0] p-1 rounded-lg border border-[#E2E8F0] flex-wrap">
        {[
          { key: "text" as TabKey, label: "Text Analysis", icon: MessageSquareText },
          { key: "audio" as TabKey, label: "Audio Analysis", icon: FileAudio },
          { key: "lexicon" as TabKey, label: `Dictionary (${entries.length})`, icon: BookOpenText },
          { key: "history" as TabKey, label: `History (${history.length})`, icon: History },
        ].map((t) => {
          const Icon = t.icon;
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-[12.5px] font-medium transition cursor-pointer ${
                active ? "bg-white text-[#0F172A] shadow-sm" : "text-[#475569] hover:text-[#0F172A]"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* Section 2: Text Analysis */}
      {tab === "text" && (
        <div className="space-y-5">
          <form onSubmit={handleTextAnalyze} className="p360-card p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-[14.5px] font-semibold text-[#0F172A]">Analyze Transcript Text</h2>
              <select
                value={textLang}
                onChange={(e) => setTextLang(e.target.value)}
                className="h-8 px-2.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md text-[12px] text-[#334155]"
              >
                <option value="auto">Auto-detect (KN / HI / TA / EN)</option>
                <option value="en">English</option>
                <option value="kn">Kannada (ಕನ್ನಡ)</option>
                <option value="te">Telugu (తెలుగు)</option>
                <option value="ml">Malayalam (മലയാളം)</option>
                <option value="ta">Tamil (தமிழ்)</option>
                <option value="hi">Hindi (हिन्दी)</option>
                <option value="kn-en">Kannada–English</option>
                <option value="te-en">Telugu–English</option>
                <option value="ml-en">Malayalam–English</option>
                <option value="ta-en">Tamil–English</option>
                <option value="hi-en">Hindi–English</option>
              </select>
            </div>

            <textarea
              required
              rows={4}
              value={textInput}
              onChange={(e) => setTextInput(e.target.value)}
              placeholder="Paste or type conversation text to screen against your curated code-word dictionary…"
              className="w-full px-3.5 py-2.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg text-[13.5px] focus:bg-white focus:outline-none focus:border-[#0F172A]"
            />

            <input
              value={contextWindow}
              onChange={(e) => setContextWindow(e.target.value)}
              placeholder="Optional surrounding context (e.g., speaker relationship or prior turn)…"
              className="w-full px-3.5 py-2 bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg text-[12.5px] focus:bg-white focus:outline-none focus:border-[#0F172A]"
            />

            <div className="flex items-center justify-end">
              <button
                type="submit"
                disabled={textBusy || !textInput.trim()}
                className="px-4 py-2 bg-[#0F172A] hover:bg-[#252930] disabled:opacity-50 text-white text-[12.5px] font-semibold rounded-md inline-flex items-center gap-2 cursor-pointer"
              >
                {textBusy && <RefreshCw className="w-3.5 h-3.5 animate-spin" />}
                {textBusy ? "Analyzing…" : "Run Code-Word Analysis"}
              </button>
            </div>
          </form>

          {latestAnalysis && (
            <AnalysisResultPanel analysis={latestAnalysis} canManage={canManage} onReview={handleReview} />
          )}
        </div>
      )}

      {/* Section 3: Audio Analysis */}
      {tab === "audio" && (
        <div className="space-y-5">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              const f = e.dataTransfer.files?.[0];
              if (f) handleAudioUpload(f);
            }}
            className={`p360-card p-6 space-y-4 ${isDragging ? "ring-2 ring-[#0F172A]/20 border-[#0F172A]" : ""}`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-[14.5px] font-semibold text-[#0F172A]">Analyze Audio Recording</h2>
                <p className="text-[12px] text-[#64748B] mt-0.5">
                  Transcribed via {overview?.asr_provider || "Sarvam AI"} without saving to core recordings or triggering alerts.
                </p>
              </div>
              <select
                value={audioLang}
                onChange={(e) => setAudioLang(e.target.value)}
                className="h-8 px-2.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md text-[12px] text-[#334155]"
              >
                <option value="auto">Auto-detect</option>
                <option value="kn">Kannada</option>
                <option value="te">Telugu</option>
                <option value="ml">Malayalam</option>
                <option value="ta">Tamil</option>
                <option value="hi">Hindi</option>
                <option value="en">English</option>
              </select>
            </div>

            <input
              ref={fileRef}
              type="file"
              accept=".wav,.mp3,.m4a,.ogg,.webm,.flac,audio/*"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleAudioUpload(f);
                e.target.value = "";
              }}
            />

            <button
              type="button"
              disabled={audioBusy}
              onClick={() => fileRef.current?.click()}
              className="w-full py-8 border border-dashed border-[#C8C8C0] hover:border-[#0F172A] bg-[#F8FAFC] hover:bg-[#F8FAFC] rounded-lg flex flex-col items-center gap-2 transition disabled:opacity-50 cursor-pointer"
            >
              <Upload className="w-5 h-5 text-[#64748B]" />
              <span className="text-[13px] font-medium text-[#0F172A]">
                {audioBusy ? "Transcribing & Analyzing…" : "Click or drag audio file here"}
              </span>
              <span className="text-[11px] text-[#64748B]">
                WAV · MP3 · M4A · FLAC · OGG · WebM (max 100 MB)
              </span>
            </button>

            {audioBusy && (
              <div className="space-y-1">
                <div className="h-1.5 bg-[#E2E8F0] rounded-full overflow-hidden">
                  <div className="h-full bg-[#0F172A] transition-all" style={{ width: `${audioProgress}%` }} />
                </div>
                <div className="text-[11px] font-mono text-right text-[#64748B]">{audioProgress}%</div>
              </div>
            )}

            {audioError && (
              <div className="p-3 bg-[#FEF2F2] border border-[#FECACA] rounded-lg text-[12.5px] text-[#DC2626] flex items-center gap-2">
                <AlertCircle className="w-4 h-4 shrink-0" /> {audioError}
              </div>
            )}
          </div>

          {latestAnalysis && (
            <AnalysisResultPanel analysis={latestAnalysis} canManage={canManage} onReview={handleReview} />
          )}
        </div>
      )}

      {/* Section 4: Dictionary Management */}
      {tab === "lexicon" && (
        <div className="space-y-4">
          <div className="p360-card p-3.5 flex flex-wrap items-center gap-2.5">
            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[#64748B]" />
              <input
                value={lexSearch}
                onChange={(e) => setLexSearch(e.target.value)}
                placeholder="Search expressions or definitions…"
                className="w-full pl-8 pr-3 py-2 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md text-[12.5px] focus:bg-white focus:outline-none focus:border-[#0F172A]"
              />
            </div>
            <select
              value={lexLang}
              onChange={(e) => setLexLang(e.target.value)}
              className="h-9 px-3 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md text-[12.5px]"
            >
              <option value="all">All languages</option>
              <option value="en">English</option>
              <option value="kn">Kannada</option>
              <option value="te">Telugu</option>
              <option value="ml">Malayalam</option>
              <option value="ta">Tamil</option>
              <option value="hi">Hindi</option>
            </select>
            {canManage && (
              <button
                type="button"
                onClick={openNewEntry}
                className="h-9 px-3.5 bg-[#0F172A] hover:bg-[#252930] text-white text-[12.5px] font-semibold rounded-md inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Add Expression
              </button>
            )}
          </div>

          <div className="p360-card overflow-hidden">
            {entries.length === 0 ? (
              <EmptyState
                icon={BookOpenText}
                title="Dictionary is empty"
                description="No invented meanings are preloaded. Add locally verified or fictional test expressions to begin matching."
              />
            ) : (
              <div className="divide-y divide-[#F1F5F9]">
                {entries.map((entry) => (
                  <div key={entry.id} className="p-4 flex items-start justify-between gap-4 hover:bg-[#F8FAFC]">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-[14px] font-semibold text-[#0F172A]">{entry.expression}</span>
                        <span className="px-1.5 py-0.5 rounded bg-[#F1F5F9] text-[10px] font-semibold uppercase text-[#475569]">
                          {entry.language}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-[#F1F5F9] font-mono text-[10px] text-[#475569]">
                          {entry.category}
                        </span>
                        {!entry.is_active && (
                          <span className="px-1.5 py-0.5 rounded bg-[#F8FAFC] border border-[#E2E8F0] text-[10px] text-[#64748B]">
                            Inactive
                          </span>
                        )}
                      </div>
                      <p className="text-[12.5px] text-[#475569]">{entry.contextual_definition}</p>
                      <div className="text-[11px] text-[#64748B] flex flex-wrap gap-x-3">
                        <span>Provenance: {entry.provenance}</span>
                        {entry.alternative_spellings.length > 0 && (
                          <span>Aliases: {entry.alternative_spellings.join(", ")}</span>
                        )}
                      </div>
                    </div>

                    {canManage && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => toggleEntryActive(entry)}
                          className="px-2 py-1 text-[11px] font-medium border border-[#E2E8F0] rounded-md bg-white hover:bg-[#F8FAFC] cursor-pointer"
                        >
                          {entry.is_active ? "Disable" : "Enable"}
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditEntry(entry)}
                          className="p-1.5 border border-[#E2E8F0] rounded-md bg-white hover:bg-[#F8FAFC] text-[#475569] cursor-pointer"
                          title="Edit"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => deleteEntry(entry)}
                          className="p-1.5 border border-[#E2E8F0] rounded-md bg-white hover:bg-[#FEF2F2] hover:border-[#FECACA] text-[#64748B] hover:text-[#DC2626] cursor-pointer"
                          title="Delete"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Section 5: Analysis History */}
      {tab === "history" && (
        <div className="space-y-4">
          <div className="p360-card overflow-hidden">
            {history.length === 0 ? (
              <EmptyState
                icon={History}
                title="No analyses yet"
                description="Run a text or audio analysis to inspect results and submit officer reviews here."
              />
            ) : (
              <div className="divide-y divide-[#F1F5F9]">
                {history.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedHistory(item)}
                    className="w-full text-left px-5 py-3.5 hover:bg-[#F8FAFC] flex flex-wrap items-center justify-between gap-3 transition cursor-pointer"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-2 text-[11.5px]">
                        <span className="font-mono text-[#64748B]">{item.id.slice(0, 8)}</span>
                        <span className="px-1.5 py-[1px] rounded bg-[#F1F5F9] text-[10px] font-medium text-[#475569]">
                          {item.analysis_source}
                        </span>
                        <span className="text-[#64748B] tabular-nums">{formatDateTime(item.created_at)}</span>
                      </div>
                      <p className="text-[13px] text-[#0F172A] truncate">{item.transcript_text}</p>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="text-[11px] text-[#64748B] tabular-nums">
                        {item.matches.length} match{item.matches.length !== 1 ? "es" : ""}
                      </span>
                      <NeutralStatusBadge status={item.overall_status} />
                    </div>
                  </button>
                ))}
              </div>
            )}
          </div>

          {selectedHistory && (
            <AnalysisResultPanel analysis={selectedHistory} canManage={canManage} onReview={handleReview} />
          )}
        </div>
      )}

      {/* Add / Edit Lexicon Entry Modal */}
      {entryModalOpen && (
        <div className="fixed inset-0 !m-0 z-50 flex items-center justify-center bg-black/45 backdrop-blur-[2px] p-4">
          <form
            onSubmit={saveEntry}
            className="w-full max-w-lg bg-white border border-[#E2E8F0] rounded-xl shadow-2xl overflow-hidden animate-p360-enter"
          >
            <div className="px-6 py-4 border-b border-[#E2E8F0] flex items-center justify-between bg-[#F8FAFC]">
              <h2 className="text-[15px] font-semibold text-[#0F172A]">
                {editingEntry ? "Edit Dictionary Entry" : "Add Dictionary Entry"}
              </h2>
              <button type="button" onClick={() => setEntryModalOpen(false)} className="text-[#64748B] hover:text-[#0F172A]">
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-6 space-y-3.5 text-[13px]">
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11.5px] font-medium text-[#475569] mb-1">Expression *</label>
                  <input required value={eExpr} onChange={(e) => setEExpr(e.target.value)} className="w-full px-3 py-2 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md" />
                </div>
                <div>
                  <label className="block text-[11.5px] font-medium text-[#475569] mb-1">Language</label>
                  <select value={eLang} onChange={(e) => setELang(e.target.value)} className="w-full px-3 py-2 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md">
                    <option value="en">English</option>
                    <option value="kn">Kannada</option>
                    <option value="te">Telugu</option>
                    <option value="ml">Malayalam</option>
                    <option value="ta">Tamil</option>
                    <option value="hi">Hindi</option>
                    <option value="kn-en">Kannada–English</option>
                    <option value="te-en">Telugu–English</option>
                    <option value="ml-en">Malayalam–English</option>
                    <option value="ta-en">Tamil–English</option>
                    <option value="hi-en">Hindi–English</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-[11.5px] font-medium text-[#475569] mb-1">Alternative spellings (comma-separated)</label>
                <input value={eAlts} onChange={(e) => setEAlts(e.target.value)} placeholder="e.g. variant1, variant2" className="w-full px-3 py-2 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md" />
              </div>
              <div>
                <label className="block text-[11.5px] font-medium text-[#475569] mb-1">Verified contextual definition *</label>
                <textarea required rows={2} value={eDef} onChange={(e) => setEDef(e.target.value)} placeholder="Clearly state source or mark as FICTIONAL_TEST_DATA…" className="w-full px-3 py-2 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md" />
              </div>
              <div className="grid sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11.5px] font-medium text-[#475569] mb-1">Category</label>
                  <input value={eCat} onChange={(e) => setECat(e.target.value)} className="w-full px-3 py-2 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md" />
                </div>
                <div>
                  <label className="block text-[11.5px] font-medium text-[#475569] mb-1">Provenance</label>
                  <input value={eProv} onChange={(e) => setEProv(e.target.value)} className="w-full px-3 py-2 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md" />
                </div>
                <div>
                  <label className="block text-[11.5px] font-medium text-[#475569] mb-1">Entry Confidence</label>
                  <input type="number" step="0.1" min="0" max="1" value={eConf} onChange={(e) => setEConf(e.target.value)} className="w-full px-3 py-2 bg-[#F8FAFC] border border-[#E2E8F0] rounded-md" />
                </div>
              </div>
              <div className="pt-2 flex justify-end gap-2">
                <button type="button" onClick={() => setEntryModalOpen(false)} className="px-3.5 py-2 border border-[#E2E8F0] rounded-md text-[12.5px]">
                  Cancel
                </button>
                <button type="submit" className="px-4 py-2 bg-[#0F172A] text-white rounded-md text-[12.5px] font-semibold cursor-pointer">
                  Save Entry
                </button>
              </div>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

