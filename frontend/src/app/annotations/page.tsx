"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardCheck,
  EyeOff,
  Keyboard,
  Lock,
  Save,
  Scale,
  ShieldCheck,
} from "lucide-react";
import { apiFetch } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { EmptyState } from "@/components/EmptyState";
import { PageHeader } from "@/components/ui/Primitives";

interface TaxonomyLabel {
  code: string;
  label: string;
  priority: string;
}

interface AnnotationEntryView {
  id: string;
  annotator_anon_id: string;
  pass_number: number;
  primary_label: string;
  secondary_labels: string[];
  context_type: string;
  confidence: number | null;
  evidence_span: string | null;
  status: string;
  updated_at?: string | null;
  submitted_at?: string | null;
}

interface AnnotationSampleView {
  id: string;
  sample_id: string;
  conversation_id: string;
  segment_id: string;
  language: string;
  original_text: string;
  translated_text?: string | null;
  context_before: string;
  context_after: string;
  source_type: string;
  consent_status: string;
  license?: string | null;
  provenance_ref?: string | null;
  dataset_version: string;
  is_synthetic: boolean;
  adjudication_status: string;
  final_primary_label?: string | null;
  final_context_type?: string | null;
  adjudicator_anon_id?: string | null;
  adjudication_note: string;
  submitted_pass_count: number;
  peer_labels_revealed: boolean;
  my_annotation: AnnotationEntryView | null;
  peer_annotations: AnnotationEntryView[];
}

interface QualityOverview {
  total_samples: number;
  real_samples: number;
  synthetic_samples: number;
  status_counts: { open: number; agreed: number; disagreement: number; adjudicated: number };
  paired_independent_count: number;
  primary_percent_agreement: number | null;
  primary_cohens_kappa: number | null;
  context_type_percent_agreement: number | null;
  context_type_cohens_kappa: number | null;
  by_language: Record<string, number>;
  by_consent_status: Record<string, number>;
  real_final_labels: Record<string, number>;
  honest_note: string;
}

type TabKey = "review" | "disagreements" | "quality";
type SaveState = "IDLE" | "DIRTY" | "SAVING" | "SAVED" | "ERROR";

const LANG_NAMES: Record<string, string> = {
  kn: "Kannada (ಕನ್ನಡ)",
  hi: "Hindi (हिन्दी)",
  en: "English",
  "kn-en": "Kannada–English",
  "hi-en": "Hindi–English",
  unknown: "Unknown",
};

export default function AnnotationsPage() {
  const { hasPermission } = useAuth();
  const canAnnotate = hasPermission("annotations:annotate");
  const canAdjudicate = hasPermission("annotations:adjudicate");
  const canImport = hasPermission("annotations:import");

  const [tab, setTab] = useState<TabKey>("review");
  const [labels, setLabels] = useState<TaxonomyLabel[]>([]);
  const [contextTypes, setContextTypes] = useState<string[]>([]);
  const [samples, setSamples] = useState<AnnotationSampleView[]>([]);
  const [quality, setQuality] = useState<QualityOverview | null>(null);
  const [langFilter, setLangFilter] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [showShortcuts, setShowShortcuts] = useState(false);

  // Editor state
  const [primaryLabel, setPrimaryLabel] = useState("");
  const [secondaryLabels, setSecondaryLabels] = useState<string[]>([]);
  const [contextType, setContextType] = useState("ORDINARY");
  const [confidence, setConfidence] = useState(0.8);
  const [evidenceSpan, setEvidenceSpan] = useState("");
  const [saveState, setSaveState] = useState<SaveState>("IDLE");
  const [saveMessage, setSaveMessage] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Adjudication state
  const [adjLabel, setAdjLabel] = useState("");
  const [adjContext, setAdjContext] = useState("AMBIGUOUS");
  const [adjNote, setAdjNote] = useState("");
  const [adjBusy, setAdjBusy] = useState(false);

  const autosaveTimerRef = useRef<NodeJS.Timeout | null>(null);
  const hydratedIdRef = useRef<string | null>(null);

  const refreshAll = useCallback(async () => {
    setError("");
    try {
      const qParam = langFilter ? `?language=${encodeURIComponent(langFilter)}` : "";
      const [tax, list, qual] = await Promise.all([
        apiFetch<{ primary_labels: TaxonomyLabel[]; context_types: string[] }>("/annotations/taxonomy"),
        apiFetch<AnnotationSampleView[]>(`/annotations/samples${qParam}`),
        apiFetch<QualityOverview>("/annotations/quality"),
      ]);
      setLabels(tax.primary_labels);
      setContextTypes(tax.context_types);
      setSamples(list);
      setQuality(qual);
      setActiveIndex((prev) => (list.length === 0 ? 0 : Math.min(prev, list.length - 1)));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to load annotation workspace.");
    } finally {
      setLoading(false);
    }
  }, [langFilter]);

  useEffect(() => {
    refreshAll();
  }, [refreshAll]);

  const current = samples[activeIndex] || null;
  const isLocked = current?.my_annotation?.status === "SUBMITTED";

  // Hydrate editor whenever active sample changes
  useEffect(() => {
    if (!current) return;
    if (hydratedIdRef.current === current.id) return;
    hydratedIdRef.current = current.id;
    const mine = current.my_annotation;
    if (mine) {
      setPrimaryLabel(mine.primary_label);
      setSecondaryLabels(mine.secondary_labels || []);
      setContextType(mine.context_type);
      setConfidence(mine.confidence ?? 0.8);
      setEvidenceSpan(mine.evidence_span || "");
      setSaveState(mine.status === "SUBMITTED" ? "SAVED" : "IDLE");
      setSaveMessage(mine.status === "SUBMITTED" ? "Submitted (locked)" : "Loaded draft");
    } else {
      setPrimaryLabel("");
      setSecondaryLabels([]);
      setContextType("ORDINARY");
      setConfidence(0.8);
      setEvidenceSpan("");
      setSaveState("IDLE");
      setSaveMessage("");
    }
    setAdjLabel(current.final_primary_label || "");
    setAdjContext(current.final_context_type || "AMBIGUOUS");
    setAdjNote(current.adjudication_note || "");
  }, [current]);

  const persistAnnotation = useCallback(
    async (submit: boolean) => {
      if (!current || !canAnnotate || !primaryLabel || (isLocked && !submit)) return;
      if (submit) setSubmitting(true);
      else setSaveState("SAVING");
      setSaveMessage(submit ? "Submitting…" : "Saving draft…");
      try {
        const updated = await apiFetch<AnnotationSampleView>(`/annotations/samples/${current.id}/my-annotation`, {
          method: "PUT",
          body: JSON.stringify({
            primary_label: primaryLabel,
            secondary_labels: secondaryLabels,
            context_type: contextType,
            confidence,
            evidence_span: evidenceSpan.trim() || null,
            pass_number: current.submitted_pass_count >= 1 ? 2 : 1,
            submit,
          }),
        });
        setSamples((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
        setSaveState("SAVED");
        setSaveMessage(submit ? "Submitted & locked" : `Autosaved ${new Date().toLocaleTimeString()}`);
        if (submit) {
          apiFetch<QualityOverview>("/annotations/quality").then(setQuality).catch(() => {});
        }
      } catch (err) {
        setSaveState("ERROR");
        setSaveMessage(err instanceof Error ? err.message : "Save failed");
      } finally {
        if (submit) setSubmitting(false);
      }
    },
    [current, canAnnotate, primaryLabel, secondaryLabels, contextType, confidence, evidenceSpan, isLocked]
  );

  // Debounced autosave (800ms) for drafts
  useEffect(() => {
    if (!current || !canAnnotate || isLocked || !primaryLabel || saveState !== "DIRTY") return;
    if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    autosaveTimerRef.current = setTimeout(() => {
      persistAnnotation(false);
    }, 800);
    return () => {
      if (autosaveTimerRef.current) clearTimeout(autosaveTimerRef.current);
    };
  }, [current, canAnnotate, isLocked, primaryLabel, saveState, persistAnnotation]);

  const markDirty = () => {
    if (canAnnotate && !isLocked) {
      setSaveState("DIRTY");
      setSaveMessage("Unsaved changes…");
    }
  };

  // Keyboard shortcuts (1-9, 0 = primary label; j/k = next/prev; Ctrl+Enter = submit; Alt+E = capture selection)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = target && ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);

      if (e.ctrlKey && e.key === "Enter" && tab === "review" && current && canAnnotate && !isLocked && primaryLabel) {
        e.preventDefault();
        persistAnnotation(true);
        return;
      }
      if (e.altKey && e.key.toLowerCase() === "e" && tab === "review") {
        e.preventDefault();
        const sel = window.getSelection()?.toString().trim();
        if (sel) {
          setEvidenceSpan(sel);
          markDirty();
        }
        return;
      }
      if (typing || tab !== "review" || !current) return;

      if (e.key.toLowerCase() === "j") {
        setActiveIndex((i) => Math.min(samples.length - 1, i + 1));
      } else if (e.key.toLowerCase() === "k") {
        setActiveIndex((i) => Math.max(0, i - 1));
      } else if (canAnnotate && !isLocked && /^[0-9]$/.test(e.key)) {
        const idx = e.key === "0" ? 9 : Number(e.key) - 1;
        if (labels[idx]) {
          setPrimaryLabel(labels[idx].code);
          markDirty();
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const captureSelection = () => {
    const sel = window.getSelection()?.toString().trim();
    if (!sel) {
      setSaveMessage("Highlight text in Original or Translated text first.");
      return;
    }
    setEvidenceSpan(sel);
    markDirty();
  };

  const disagreements = useMemo(
    () => samples.filter((s) => s.adjudication_status === "DISAGREEMENT"),
    [samples]
  );

  async function submitAdjudication(sample: AnnotationSampleView) {
    if (!adjLabel || !adjNote.trim()) return;
    setAdjBusy(true);
    setError("");
    try {
      const updated = await apiFetch<AnnotationSampleView>(`/annotations/samples/${sample.id}/adjudicate`, {
        method: "POST",
        body: JSON.stringify({
          final_primary_label: adjLabel,
          final_context_type: adjContext,
          adjudication_note: adjNote.trim(),
        }),
      });
      setSamples((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      const qual = await apiFetch<QualityOverview>("/annotations/quality");
      setQuality(qual);
      setAdjNote("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Adjudication failed.");
    } finally {
      setAdjBusy(false);
    }
  }

  async function loadSyntheticFixtures() {
    setError("");
    try {
      await apiFetch("/annotations/import-synthetic-dev", { method: "POST" });
      await refreshAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load synthetic fixtures.");
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Annotation Studio"
        description="Human contextual review with blind independent Pass 2, disagreement adjudication, and strict provenance tracking."
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            <select
              value={langFilter}
              onChange={(e) => {
                setLangFilter(e.target.value);
                setActiveIndex(0);
                hydratedIdRef.current = null;
              }}
              aria-label="Filter by language"
              className="px-2.5 py-1.5 bg-canvas-subtle border border-canvas-border rounded-sm text-[12.5px]"
            >
              <option value="">All Languages</option>
              <option value="kn">Kannada (ಕನ್ನಡ)</option>
              <option value="en">English</option>
              <option value="kn-en">Kannada–English</option>
              <option value="hi">Hindi (हिन्दी)</option>
            </select>
            <button
              onClick={() => setShowShortcuts((v) => !v)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-[12px] border border-canvas-border bg-white hover:bg-canvas-subtle rounded-sm text-ink-secondary"
            >
              <Keyboard className="w-3.5 h-3.5" /> Shortcuts
            </button>
          </div>
        }
      />

      {showShortcuts && (
        <div className="p-3 bg-canvas-subtle border border-canvas-border rounded-sm text-[12px] text-ink-secondary flex flex-wrap gap-x-6 gap-y-1">
          <span><kbd className="font-mono px-1.5 py-0.5 bg-white border border-canvas-border rounded-sm">1–9, 0</kbd> Primary label</span>
          <span><kbd className="font-mono px-1.5 py-0.5 bg-white border border-canvas-border rounded-sm">J / K</kbd> Next / Prev sample</span>
          <span><kbd className="font-mono px-1.5 py-0.5 bg-white border border-canvas-border rounded-sm">Alt+E</kbd> Use selection as evidence</span>
          <span><kbd className="font-mono px-1.5 py-0.5 bg-white border border-canvas-border rounded-sm">Ctrl+Enter</kbd> Submit &amp; lock pass</span>
        </div>
      )}

      {error && (
        <div className="p-3 bg-critical-soft border border-critical/35 rounded-sm text-[13px] text-critical-dark flex items-center gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" /> {error}
        </div>
      )}

      {/* Workspace Tabs */}
      <div className="border-b border-canvas-border flex items-center gap-1 overflow-x-auto">
        {[
          { key: "review" as TabKey, label: `Review Queue (${samples.length})`, icon: ClipboardCheck },
          { key: "disagreements" as TabKey, label: `Disagreements (${disagreements.length})`, icon: Scale },
          { key: "quality" as TabKey, label: "Quality Overview", icon: ShieldCheck },
        ].map((t) => {
          const Icon = t.icon;
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              onClick={() => setTab(t.key)}
              className={`inline-flex items-center gap-2 px-4 py-2.5 text-[13px] border-b-2 whitespace-nowrap transition-colors ${
                active
                  ? "border-[#0A0A0A] text-[#0A0A0A] font-semibold bg-canvas-subtle/60"
                  : "border-transparent text-ink-secondary hover:text-ink"
              }`}
            >
              <Icon className="w-4 h-4" /> {t.label}
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className="py-12 text-center text-sm text-ink-secondary">Loading annotation workspace…</div>
      ) : tab === "review" ? (
        samples.length === 0 ? (
          <div className="bg-white border border-canvas-border rounded-sm pb-8">
            <EmptyState
              icon={ClipboardCheck}
              title="No annotation samples queued"
              description="Authorised, consented conversation segments will appear here. Real-world data is never fabricated."
            />
            {canImport && (
              <div className="flex justify-center">
                <button
                  onClick={loadSyntheticFixtures}
                  className="px-4 py-2 bg-[#0A0A0A] hover:bg-[#0A0A0A] text-white text-[13px] font-medium rounded-sm"
                >
                  Load 30 Marked SYNTHETIC Dev Examples
                </button>
              </div>
            )}
          </div>
        ) : (
          current && (
            <div className="grid lg:grid-cols-12 gap-6 items-start">
              {/* LEFT: Single Conversation View */}
              <div className="lg:col-span-7 bg-white border border-canvas-border rounded-sm divide-y divide-canvas-border">
                {/* Queue nav bar */}
                <div className="px-5 py-3 flex items-center justify-between gap-3 flex-wrap bg-canvas-subtle/50">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono text-[12px] font-semibold text-[#0A0A0A]">
                      {current.sample_id}
                    </span>
                    <span className="font-mono text-[11px] text-ink-tertiary">
                      {current.conversation_id} / {current.segment_id}
                    </span>
                    <span className="text-[11px] px-2 py-0.5 bg-white border border-canvas-border rounded-sm text-ink-secondary">
                      {LANG_NAMES[current.language] || current.language}
                    </span>
                    {current.is_synthetic && (
                      <span className="text-[10.5px] font-bold tracking-wider px-2 py-0.5 bg-[#FAF3D6] border border-[#C9A227]/60 text-[#5C4600] rounded-sm">
                        SYNTHETIC
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      disabled={activeIndex === 0}
                      onClick={() => setActiveIndex((i) => Math.max(0, i - 1))}
                      className="p-1.5 border border-canvas-border bg-white rounded-sm disabled:opacity-40 hover:bg-canvas-subtle"
                      aria-label="Previous sample"
                    >
                      <ChevronLeft className="w-4 h-4" />
                    </button>
                    <span className="text-[12px] font-mono text-ink-secondary px-2 tabular-nums">
                      {activeIndex + 1} / {samples.length}
                    </span>
                    <button
                      disabled={activeIndex >= samples.length - 1}
                      onClick={() => setActiveIndex((i) => Math.min(samples.length - 1, i + 1))}
                      className="p-1.5 border border-canvas-border bg-white rounded-sm disabled:opacity-40 hover:bg-canvas-subtle"
                      aria-label="Next sample"
                    >
                      <ChevronRight className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {/* Provenance & blind status */}
                <div className="px-5 py-2.5 flex items-center justify-between gap-3 flex-wrap text-[11.5px] text-ink-secondary">
                  <div className="flex items-center gap-3 flex-wrap">
                    <span>Source: <strong className="text-ink">{current.source_type}</strong></span>
                    <span>Consent: <strong className="text-ink">{current.consent_status}</strong></span>
                    <span className="font-mono">v{current.dataset_version}</span>
                  </div>
                  <span className="inline-flex items-center gap-1 font-medium text-[#0A0A0A]">
                    {current.peer_labels_revealed ? (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5 text-success" />
                        {current.adjudication_status}
                      </>
                    ) : (
                      <>
                        <EyeOff className="w-3.5 h-3.5 text-[#0A0A0A]" />
                        Blind Review ({current.submitted_pass_count >= 1 ? "Pass 2" : "Pass 1"})
                      </>
                    )}
                  </span>
                </div>

                {/* Surrounding Context & Verbatim Source */}
                <div className="p-6 space-y-5">
                  {current.context_before && (
                    <div className="text-[12.5px] text-ink-tertiary border-l-2 border-canvas-border pl-3">
                      <span className="text-[10px] uppercase tracking-wider block mb-0.5">Context Before</span>
                      {current.context_before}
                    </div>
                  )}

                  <div>
                    <div className="flex items-center justify-between gap-2 mb-1.5">
                      <span className="text-[10.5px] uppercase tracking-wider font-semibold text-ink-secondary">
                        Original Transcription (Preserved Verbatim)
                      </span>
                      <button
                        type="button"
                        onClick={captureSelection}
                        disabled={!canAnnotate || isLocked}
                        className="text-[11px] font-medium text-[#0A0A0A] hover:underline disabled:opacity-40"
                      >
                        Use Highlight as Evidence Span (Alt+E)
                      </button>
                    </div>
                    <p className="text-[18px] leading-relaxed text-ink font-medium bg-canvas-subtle/60 border border-canvas-border rounded-sm p-4 select-text">
                      {current.original_text}
                    </p>
                  </div>

                  {current.translated_text && (
                    <div>
                      <span className="text-[10.5px] uppercase tracking-wider font-semibold text-ink-secondary block mb-1.5">
                        English Translation (Separate Reference)
                      </span>
                      <p className="text-[14.5px] leading-relaxed text-ink-secondary bg-white border border-canvas-border rounded-sm p-3.5 select-text">
                        {current.translated_text}
                      </p>
                    </div>
                  )}

                  {current.context_after && (
                    <div className="text-[12.5px] text-ink-tertiary border-l-2 border-canvas-border pl-3">
                      <span className="text-[10px] uppercase tracking-wider block mb-0.5">Context After</span>
                      {current.context_after}
                    </div>
                  )}

                  {!current.peer_labels_revealed && (
                    <div className="p-3 bg-canvas-subtle border border-canvas-border rounded-sm text-[12px] text-ink-secondary flex items-center gap-2">
                      <EyeOff className="w-4 h-4 text-[#0A0A0A] shrink-0" />
                      Peer annotator labels are hidden server-side until both independent passes are submitted.
                    </div>
                  )}
                </div>
              </div>

              {/* RIGHT: Structured Annotation Form */}
              <div className="lg:col-span-5 bg-white border border-canvas-border rounded-sm p-5 space-y-5">
                <div className="flex items-center justify-between gap-2 border-b border-canvas-border pb-3">
                  <div className="text-[12px] font-semibold uppercase tracking-wider text-ink-secondary">
                    {isLocked ? "Submitted Annotation (Locked)" : canAnnotate ? "Contextual Annotation" : "Read-Only View"}
                  </div>
                  <div className="text-[11.5px] font-mono flex items-center gap-1.5">
                    {saveState === "SAVING" && <span className="text-ink-secondary">Saving…</span>}
                    {saveState === "DIRTY" && <span className="text-[#8A6D14]">Unsaved</span>}
                    {saveState === "SAVED" && <span className="text-success-dark inline-flex items-center gap-1"><Save className="w-3 h-3" /> {saveMessage || "Saved"}</span>}
                    {saveState === "ERROR" && <span className="text-critical-dark">{saveMessage}</span>}
                  </div>
                </div>

                {/* Primary Label */}
                <div>
                  <label className="block text-[11px] uppercase tracking-wider font-semibold text-ink-secondary mb-2">
                    Primary Content Category
                  </label>
                  <div className="space-y-1">
                    {labels.map((lb, idx) => {
                      const active = primaryLabel === lb.code;
                      const shortcut = idx === 9 ? "0" : String(idx + 1);
                      return (
                        <button
                          key={lb.code}
                          type="button"
                          disabled={!canAnnotate || isLocked}
                          onClick={() => {
                            setPrimaryLabel(lb.code);
                            markDirty();
                          }}
                          className={`w-full text-left px-3 py-2 text-[12.5px] rounded-sm border flex items-center justify-between gap-2 transition-colors disabled:opacity-65 ${
                            active
                              ? "bg-[#F5F5F3] border-[#0A0A0A] text-[#0A0A0A] font-semibold"
                              : "bg-white border-canvas-border text-ink hover:bg-canvas-subtle/60"
                          }`}
                        >
                          <span className="truncate">{lb.label}</span>
                          <span className="font-mono text-[10.5px] text-ink-tertiary shrink-0">{shortcut}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Context Type */}
                <div>
                  <label htmlFor="ctx-type" className="block text-[11px] uppercase tracking-wider font-semibold text-ink-secondary mb-1.5">
                    Context Type
                  </label>
                  <select
                    id="ctx-type"
                    value={contextType}
                    disabled={!canAnnotate || isLocked}
                    onChange={(e) => {
                      setContextType(e.target.value);
                      markDirty();
                    }}
                    className="w-full px-3 py-2 bg-canvas-subtle border border-canvas-border rounded-sm text-[13px]"
                  >
                    {contextTypes.map((ct) => (
                      <option key={ct} value={ct}>{ct.replace(/_/g, " ")}</option>
                    ))}
                  </select>
                </div>

                {/* Secondary Labels */}
                <div>
                  <span className="block text-[11px] uppercase tracking-wider font-semibold text-ink-secondary mb-1.5">
                    Secondary Labels (Optional)
                  </span>
                  <div className="flex flex-wrap gap-1.5">
                    {labels
                      .filter((lb) => lb.code !== primaryLabel)
                      .map((lb) => {
                        const checked = secondaryLabels.includes(lb.code);
                        return (
                          <button
                            key={lb.code}
                            type="button"
                            disabled={!canAnnotate || isLocked}
                            onClick={() => {
                              setSecondaryLabels((prev) =>
                                prev.includes(lb.code) ? prev.filter((x) => x !== lb.code) : [...prev, lb.code]
                              );
                              markDirty();
                            }}
                            className={`text-[11px] px-2 py-1 rounded-sm border transition-colors ${
                              checked
                                ? "bg-[#0A0A0A] text-white border-[#0A0A0A]"
                                : "bg-white text-ink-secondary border-canvas-border hover:border-[#0A0A0A]"
                            }`}
                          >
                            {lb.label}
                          </button>
                        );
                      })}
                  </div>
                </div>

                {/* Evidence Span */}
                <div>
                  <label htmlFor="ev-span" className="block text-[11px] uppercase tracking-wider font-semibold text-ink-secondary mb-1.5">
                    Evidence Span (Exact phrase from text)
                  </label>
                  <input
                    id="ev-span"
                    value={evidenceSpan}
                    disabled={!canAnnotate || isLocked}
                    onChange={(e) => {
                      setEvidenceSpan(e.target.value);
                      markDirty();
                    }}
                    placeholder="Highlight text on the left or type exact phrase…"
                    className="w-full px-3 py-2 bg-canvas-subtle border border-canvas-border rounded-sm text-[13px]"
                  />
                </div>

                {/* Confidence */}
                <div>
                  <div className="flex items-center justify-between text-[11px] uppercase tracking-wider font-semibold text-ink-secondary mb-1">
                    <label htmlFor="conf-slider">Annotator Certainty</label>
                    <span className="font-mono text-ink">{Math.round(confidence * 100)}%</span>
                  </div>
                  <input
                    id="conf-slider"
                    type="range"
                    min="0.1"
                    max="1"
                    step="0.05"
                    value={confidence}
                    disabled={!canAnnotate || isLocked}
                    onChange={(e) => {
                      setConfidence(Number(e.target.value));
                      markDirty();
                    }}
                    className="w-full accent-[#0A0A0A]"
                  />
                </div>

                {/* Action buttons */}
                <div className="pt-3 border-t border-canvas-border flex items-center justify-between gap-2">
                  {isLocked ? (
                    <span className="inline-flex items-center gap-1.5 text-[12.5px] font-medium text-success-dark">
                      <Lock className="w-3.5 h-3.5" /> Submitted ({current.my_annotation?.annotator_anon_id})
                    </span>
                  ) : (
                    <>
                      <button
                        type="button"
                        disabled={!canAnnotate || !primaryLabel || saveState === "SAVING"}
                        onClick={() => persistAnnotation(false)}
                        className="px-3.5 py-2 text-[12.5px] font-medium border border-canvas-border bg-white hover:bg-canvas-subtle rounded-sm disabled:opacity-50"
                      >
                        Save Draft
                      </button>
                      <button
                        type="button"
                        disabled={!canAnnotate || !primaryLabel || submitting}
                        onClick={() => persistAnnotation(true)}
                        className="px-4 py-2 text-[12.5px] font-semibold bg-[#0A0A0A] hover:bg-[#0A0A0A] text-white rounded-sm disabled:opacity-50"
                      >
                        {submitting ? "Submitting…" : "Submit Pass"}
                      </button>
                    </>
                  )}
                </div>

                <p className="text-[11px] text-ink-tertiary leading-relaxed">
                  Labels describe conversation content only — never intent, guilt, identity, or dangerousness. All changes are audited.
                </p>
              </div>
            </div>
          )
        )
      ) : tab === "disagreements" ? (
        disagreements.length === 0 ? (
          <div className="bg-white border border-canvas-border rounded-sm">
            <EmptyState
              icon={Scale}
              title="No active disagreements"
              description="Disagreements appear automatically when two independent annotators submit differing primary labels or context types."
            />
          </div>
        ) : (
          <div className="space-y-4">
            {disagreements.map((s) => (
              <div key={s.id} className="bg-white border border-canvas-border rounded-sm p-5 space-y-4">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-[12px] font-semibold text-[#0A0A0A]">{s.sample_id}</span>
                    <span className="text-[11px] text-ink-secondary">{LANG_NAMES[s.language] || s.language}</span>
                    {s.is_synthetic && (
                      <span className="text-[10px] font-bold px-1.5 py-0.5 bg-[#FAF3D6] border border-[#C9A227]/60 text-[#5C4600] rounded-sm">SYNTHETIC</span>
                    )}
                  </div>
                  <span className="text-[11px] font-semibold text-critical-dark bg-critical-soft px-2 py-0.5 border border-critical/30 rounded-sm">
                    DISAGREEMENT
                  </span>
                </div>

                <p className="text-[15px] text-ink font-medium">{s.original_text}</p>
                {s.translated_text && <p className="text-[13px] text-ink-secondary">EN: {s.translated_text}</p>}

                <div className="grid sm:grid-cols-2 gap-3">
                  {s.peer_annotations.map((pa) => (
                    <div key={pa.id} className="p-3 bg-canvas-subtle border border-canvas-border rounded-sm text-[12.5px] space-y-1">
                      <div className="font-mono text-[11px] text-ink-tertiary">
                        Pass {pa.pass_number} · {pa.annotator_anon_id}
                      </div>
                      <div className="font-semibold text-ink">{pa.primary_label}</div>
                      <div className="text-ink-secondary">Context: {pa.context_type}</div>
                      {pa.evidence_span && <div className="text-[11.5px] italic text-ink-tertiary">“{pa.evidence_span}”</div>}
                    </div>
                  ))}
                </div>

                {canAdjudicate ? (
                  <div className="pt-3 border-t border-canvas-border grid sm:grid-cols-12 gap-2.5 items-end">
                    <div className="sm:col-span-4">
                      <label className="block text-[10.5px] uppercase tracking-wider text-ink-secondary mb-1">Final Label</label>
                      <select
                        value={adjLabel}
                        onChange={(e) => setAdjLabel(e.target.value)}
                        className="w-full px-2.5 py-2 bg-canvas-subtle border border-canvas-border rounded-sm text-[12.5px]"
                      >
                        <option value="">Select final label…</option>
                        {labels.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
                      </select>
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block text-[10.5px] uppercase tracking-wider text-ink-secondary mb-1">Context Type</label>
                      <select
                        value={adjContext}
                        onChange={(e) => setAdjContext(e.target.value)}
                        className="w-full px-2.5 py-2 bg-canvas-subtle border border-canvas-border rounded-sm text-[12.5px]"
                      >
                        {contextTypes.map((ct) => <option key={ct} value={ct}>{ct}</option>)}
                      </select>
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block text-[10.5px] uppercase tracking-wider text-ink-secondary mb-1">Adjudication Note</label>
                      <input
                        value={adjNote}
                        onChange={(e) => setAdjNote(e.target.value)}
                        placeholder="Justification…"
                        className="w-full px-2.5 py-2 bg-canvas-subtle border border-canvas-border rounded-sm text-[12.5px]"
                      />
                    </div>
                    <button
                      disabled={adjBusy || !adjLabel || adjNote.trim().length < 3}
                      onClick={() => submitAdjudication(s)}
                      className="sm:col-span-2 px-3 py-2 bg-[#0A0A0A] text-white text-[12.5px] font-semibold rounded-sm disabled:opacity-50"
                    >
                      Adjudicate
                    </button>
                  </div>
                ) : (
                  <p className="text-[12px] text-ink-tertiary">Requires independent adjudicator permission (`annotations:adjudicate`).</p>
                )}
              </div>
            ))}
          </div>
        )
      ) : (
        quality && (
          <div className="space-y-6">
            <div className="grid grid-cols-2 lg:grid-cols-4 bg-white border border-canvas-border divide-y lg:divide-y-0 lg:divide-x divide-canvas-border rounded-sm">
              <div className="p-5">
                <div className="text-[11px] uppercase tracking-wider text-ink-secondary">Real Samples</div>
                <div className="text-2xl font-semibold tabular-nums mt-1 text-ink">{quality.real_samples}</div>
                <div className="text-[11px] text-ink-tertiary mt-1">{quality.synthetic_samples} synthetic excluded</div>
              </div>
              <div className="p-5">
                <div className="text-[11px] uppercase tracking-wider text-ink-secondary">Paired Independent</div>
                <div className="text-2xl font-semibold tabular-nums mt-1 text-ink">{quality.paired_independent_count}</div>
                <div className="text-[11px] text-ink-tertiary mt-1">{quality.status_counts.disagreement} disagreements</div>
              </div>
              <div className="p-5">
                <div className="text-[11px] uppercase tracking-wider text-ink-secondary">Primary Agreement</div>
                <div className="text-2xl font-semibold tabular-nums mt-1 text-ink">
                  {quality.primary_percent_agreement != null ? `${Math.round(quality.primary_percent_agreement * 100)}%` : "N/A"}
                </div>
                <div className="text-[11px] text-ink-tertiary mt-1">
                  κ = {quality.primary_cohens_kappa != null ? quality.primary_cohens_kappa : "N/A"}
                </div>
              </div>
              <div className="p-5">
                <div className="text-[11px] uppercase tracking-wider text-ink-secondary">Context Agreement</div>
                <div className="text-2xl font-semibold tabular-nums mt-1 text-ink">
                  {quality.context_type_percent_agreement != null ? `${Math.round(quality.context_type_percent_agreement * 100)}%` : "N/A"}
                </div>
                <div className="text-[11px] text-ink-tertiary mt-1">
                  κ = {quality.context_type_cohens_kappa != null ? quality.context_type_cohens_kappa : "N/A"}
                </div>
              </div>
            </div>

            <div className="grid md:grid-cols-2 gap-6">
              <section className="bg-white border border-canvas-border rounded-sm p-5">
                <h2 className="text-[14px] font-semibold text-ink mb-3">Samples by Language</h2>
                {Object.keys(quality.by_language).length === 0 ? (
                  <p className="text-sm text-ink-tertiary">No samples imported yet.</p>
                ) : (
                  <div className="space-y-2 text-[13px]">
                    {Object.entries(quality.by_language).map(([lg, cnt]) => (
                      <div key={lg} className="flex items-center justify-between border-b border-canvas-border/60 pb-1.5 last:border-0">
                        <span>{LANG_NAMES[lg] || lg}</span>
                        <span className="font-mono font-semibold tabular-nums">{cnt}</span>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="bg-white border border-canvas-border rounded-sm p-5">
                <h2 className="text-[14px] font-semibold text-ink mb-3">Consent &amp; Adjudication Status</h2>
                <div className="space-y-2 text-[13px]">
                  <div className="flex justify-between"><span>Open</span><span className="font-mono">{quality.status_counts.open}</span></div>
                  <div className="flex justify-between"><span>Agreed</span><span className="font-mono">{quality.status_counts.agreed}</span></div>
                  <div className="flex justify-between"><span>Disagreement</span><span className="font-mono text-critical-dark">{quality.status_counts.disagreement}</span></div>
                  <div className="flex justify-between"><span>Adjudicated</span><span className="font-mono text-success-dark">{quality.status_counts.adjudicated}</span></div>
                </div>
              </section>
            </div>

            <div className="p-4 bg-canvas-subtle border border-canvas-border rounded-sm text-[12.5px] text-ink-secondary">
              {quality.honest_note}
            </div>
          </div>
        )
      )}
    </div>
  );
}
