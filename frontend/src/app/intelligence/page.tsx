"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Check, Edit3, Play, ShieldCheck, Sparkles, X } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { formatDuration } from "@/lib/format";
import { ContextBadge, PriorityBadge } from "@/components/Badges";

interface PatternVisitCtx {
  source_type: string;
  source_id: string;
  reference_code: string;
  title: string;
  prisoner_code?: string | null;
  prisoner_name?: string | null;
  visitor_name?: string | null;
  category_code: string;
  priority: string;
  context_classification: string;
  timestamp_sec: number;
  excerpt: string;
  surrounding_context: string;
  replay_url?: string | null;
}

interface CrossVisitPatterns {
  shared_visitors: Array<{
    visitor_name: string;
    visitor_code: string;
    visit_count: number;
    distinct_prisoners: number;
    prisoners: string[];
  }>;
  repeat_prisoner_patterns: Array<{
    prisoner_id: string;
    prisoner_code: string;
    prisoner_name: string;
    category_code: string;
    category_name: string;
    count: number;
    highest_priority: string;
    matching_visits: PatternVisitCtx[];
  }>;
  repeated_phrase_patterns: Array<{
    phrase: string;
    occurrence_count: number;
    distinct_conversations: number;
    categories: string[];
    matching_visits: PatternVisitCtx[];
  }>;
  interpretation_note?: string;
}

interface StandardizedResult {
  conversation_id: string;
  segment_id: string;
  original_text: string;
  translated_text?: string | null;
  language: string;
  start_timestamp: number;
  end_timestamp: number;
  category: string;
  category_code: string;
  review_priority: string;
  confidence: number | null;
  explanation: string;
  review_status: string;
  context_classification: string;
  model_name: string;
  evidence_strength: string;
}

interface RawDetection {
  id: string;
  recording_id?: string | null;
  live_session_id?: string | null;
  segment_id?: string | null;
  category_code: string;
  category_name: string;
  priority: string;
  context_classification: string;
  transcript_excerpt: string;
  surrounding_context?: string;
  start_time_sec: number;
  end_time_sec: number;
  language_code: string;
  confidence: number | null;
  explanation: string;
  review_status: string;
}

const MODULE3_CATEGORIES = [
  "Threatening language",
  "Abusive language",
  "Intimidation",
  "Possible violence-related communication",
  "Security-sensitive communication",
  "Normal conversation",
];

interface EvalResponse {
  input_text: string;
  language: { code: string; label: string; confidence: number; script_breakdown: Record<string, number> };
  classification: {
    category_code: string;
    category_name: string;
    priority: string;
    context_classification: string;
    confidence: number | null;
    explanation: string;
    matched_signals: string[];
    should_alert: boolean;
    should_create_incident: boolean;
    model_name: string;
    config_version: number;
  };
}

export default function IntelligencePage() {
  const [status, setStatus] = useState<{
    asr: Record<string, unknown>;
    diarization?: { provider: string; neural_diarization_available: boolean; note: string };
    training_readiness?: {
      human_reviewed_detections: number;
      annotation_studio_items: number;
      annotation_workspace_url: string;
      honest_disclosure: string;
    };
    classifier: {
      provider: string;
      model_name: string;
      auxiliary_ml_model?: { model_id: string; available: boolean; scope: string; format: string };
      capabilities: string[];
      note: string;
    };
  } | null>(null);
  const [text, setText] = useState("");
  const [result, setResult] = useState<EvalResponse | null>(null);
  const [stdJson, setStdJson] = useState<StandardizedResult | null>(null);
  const [evalError, setEvalError] = useState("");
  const [loading, setLoading] = useState(false);

  const [detections, setDetections] = useState<RawDetection[]>([]);
  const [patterns, setPatterns] = useState<CrossVisitPatterns | null>(null);
  const [reviewMsg, setReviewMsg] = useState("");
  const [correctTarget, setCorrectTarget] = useState<RawDetection | null>(null);
  const [corrCat, setCorrCat] = useState("Security-sensitive communication");
  const [corrPrio, setCorrPrio] = useState("MEDIUM");
  const [corrNotes, setCorrNotes] = useState("");

  const loadDetections = useCallback(async () => {
    try {
      const list = await apiFetch<RawDetection[]>("/detections");
      setDetections(list);
    } catch {
      setDetections([]);
    }
  }, []);

  useEffect(() => {
    apiFetch<typeof status>("/intelligence/status").then(setStatus).catch(() => {});
    apiFetch<CrossVisitPatterns>("/intelligence/patterns").then(setPatterns).catch(() => null);
    loadDetections();
  }, [loadDetections]);

  async function evaluate(inputText?: string) {
    const t = (inputText ?? text).trim();
    if (!t) return;
    setLoading(true);
    setEvalError("");
    setResult(null);
    setStdJson(null);
    try {
      const [res, std] = await Promise.all([
        apiFetch<EvalResponse>("/intelligence/evaluate-text", {
          method: "POST",
          body: JSON.stringify({ text: t }),
        }),
        apiFetch<StandardizedResult>("/intelligence/analyze-segment", {
          method: "POST",
          body: JSON.stringify({
            conversation_id: "sandbox",
            segment: { original_text: t, start_timestamp: 0, end_timestamp: 5 },
          }),
        }),
      ]);
      setResult(res);
      setStdJson(std);
    } catch (err) {
      setEvalError(err instanceof Error ? err.message : "AI model is currently unavailable.");
    } finally {
      setLoading(false);
    }
  }

  async function submitReview(
    detId: string,
    action: "CONFIRM" | "DISMISS" | "CORRECT",
    extra?: { corrected_category?: string; corrected_priority?: string; officer_remarks?: string }
  ) {
    setReviewMsg("");
    try {
      await apiFetch(`/detections/${detId}/review`, {
        method: "POST",
        body: JSON.stringify({ action, ...extra }),
      });
      setReviewMsg(`Detection marked as ${action === "CONFIRM" ? "CONFIRMED" : action === "DISMISS" ? "DISMISSED" : "CORRECTED"}.`);
      setCorrectTarget(null);
      setCorrNotes("");
      await loadDetections();
    } catch (err) {
      setReviewMsg(err instanceof Error ? err.message : "Could not save review decision.");
    }
  }

  return (
    <div className="space-y-6">
      <div className="border-b border-canvas-border pb-4">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">
          Conversation Intelligence
        </h1>
      </div>

      {/* Engine Status Cards */}
      <div className="grid md:grid-cols-3 gap-5">
        <div className="bg-white border border-canvas-border rounded-lg p-5">
          <div className="text-[11px] uppercase tracking-wider font-semibold text-ink-secondary">
            Speech Recognition Adapter (ASR)
          </div>
          <div className="text-lg font-semibold text-ink mt-1">
            {String(status?.asr?.provider || "Loading…")} ({String(status?.asr?.model_size || "auto")})
          </div>
          {status?.asr?.is_cloud_api ? (
            <div className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] font-medium px-2 py-0.5 rounded-lg bg-[#F1F5F9] border border-[#D49A45]/40 text-[#0F172A]">
              Cloud API · Key {status.asr.api_key_configured ? "configured" : "missing"}
              {status.asr.fallback_provider ? ` · Fallback: ${String(status.asr.fallback_provider)}` : ""}
            </div>
          ) : null}
          <p className="text-[12.5px] text-ink-secondary mt-2 leading-relaxed">
            {String(status?.asr?.note || "")}
          </p>
          {Boolean(status?.asr?.privacy_notice) && (
            <p className="text-[11px] text-[#7A5218] bg-[#FDF6E9] border border-[#D49A45]/35 rounded-lg p-2 mt-2">
              {String(status?.asr?.privacy_notice)}
            </p>
          )}
          {Boolean(status?.asr?.multilingual_strategy) && (
            <p className="text-[11.5px] text-[#0F172A] bg-[#F1F5F9] border border-canvas-border rounded-lg p-2 mt-2">
              {String(status?.asr?.multilingual_strategy)}
            </p>
          )}
        </div>
        <div className="bg-white border border-canvas-border rounded-lg p-5">
          <div className="text-[11px] uppercase tracking-wider font-semibold text-ink-secondary">
            Contextual Classification Engine
          </div>
          <div className="text-lg font-semibold text-ink mt-1">
            {status?.classifier?.model_name || "contextual-rules-v1"}
          </div>
          <p className="text-[12.5px] text-ink-secondary mt-2 leading-relaxed">
            {status?.classifier?.note}
          </p>
          {status?.classifier?.auxiliary_ml_model && (
            <div className="text-[11.5px] text-[#0F172A] bg-[#F1F5F9] border border-canvas-border rounded-lg p-2 mt-2">
              <strong>Aux ML:</strong> {status.classifier.auxiliary_ml_model.model_id} (
              {status.classifier.auxiliary_ml_model.available ? "Loaded" : "Unavailable"}) — {status.classifier.auxiliary_ml_model.scope}
            </div>
          )}
        </div>
        <div className="bg-white border border-canvas-border rounded-lg p-5">
          <div className="text-[11px] uppercase tracking-wider font-semibold text-ink-secondary">
            Speaker Handling / Diarization
          </div>
          <div className="text-lg font-semibold text-ink mt-1">
            {status?.diarization?.provider || "Loading…"}
          </div>
          <p className="text-[12.5px] text-ink-secondary mt-2 leading-relaxed">
            {status?.diarization?.note || "Neural diarization (pyannote.audio) is not installed."}
          </p>
        </div>
      </div>

      {/* Interactive Contextual Evaluation Sandbox */}
      <section className="bg-white border border-canvas-border rounded-lg p-6">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-amberx" />
          <h2 className="text-[15px] font-semibold text-ink">
            Test Statement Analysis
          </h2>
        </div>
        <p className="text-[12.5px] text-ink-secondary mt-1">
          Test English, ಕನ್ನಡ, हिन्दी, or mixed text.
        </p>

        <div className="mt-4 flex flex-col sm:flex-row gap-3">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={2}
            className="flex-1 px-3.5 py-2.5 bg-canvas border border-canvas-border rounded-lg text-sm focus:outline-none focus:border-obsidian"
            placeholder="Enter a statement in English, ಕನ್ನಡ, हिन्दी, or mixed language…"
          />
          <button
            type="button"
            disabled={loading}
            onClick={() => evaluate()}
            className="px-5 py-2.5 bg-obsidian hover:bg-obsidian-soft text-white text-sm font-medium rounded-lg shrink-0"
          >
            {loading ? "Analysing…" : "Evaluate Context"}
          </button>
        </div>

        {evalError && (
          <div className="mt-3 p-3 bg-critical-soft border border-critical/35 rounded-lg text-[12.5px] text-critical-dark">
            {evalError}
          </div>
        )}

        {result && (
          <div className="mt-5 p-4 bg-canvas border border-canvas-border rounded-lg grid md:grid-cols-12 gap-4">
            <div className="md:col-span-4 space-y-2 border-b md:border-b-0 md:border-r border-canvas-border pb-3 md:pb-0 md:pr-4">
              <div className="text-[11px] uppercase tracking-wider text-ink-secondary font-semibold">
                Detected Language
              </div>
              <div className="text-[15px] font-semibold text-ink">{result.language.label}</div>
              <div className="text-[11.5px] text-ink-secondary font-mono">
                code: {result.language.code} · confidence: {Math.round(result.language.confidence * 100)}%
              </div>
            </div>
            <div className="md:col-span-8 space-y-2">
              <div className="flex items-center gap-2 flex-wrap">
                <PriorityBadge priority={result.classification.priority} />
                <ContextBadge context={result.classification.context_classification} />
                <span className="text-[12px] font-mono text-ink-secondary">
                  v{result.classification.config_version} · {result.classification.model_name}
                </span>
              </div>
              <div className="text-[15px] font-semibold text-ink">
                {result.classification.category_name}
              </div>
              <p className="text-[13px] text-ink-secondary leading-relaxed">
                {result.classification.explanation}
              </p>
              <div className="pt-1 flex flex-wrap gap-3 text-[12px]">
                <span className={result.classification.should_alert ? "text-critical-dark font-semibold" : "text-success-dark font-medium"}>
                  Alert Trigger: {result.classification.should_alert ? "YES (Preliminary)" : "Suppressed"}
                </span>
                <span className="text-ink-secondary">
                  Auto-Incident: {result.classification.should_create_incident ? "YES (Pending Review)" : "NO"}
                </span>
                {result.classification.confidence != null && (
                  <span className="text-ink-secondary">
                    Model Score: {Math.round(result.classification.confidence * 100)}%
                  </span>
                )}
              </div>
            </div>
          </div>
        )}

        {stdJson && (
          <details className="mt-3 text-[12px]">
            <summary className="cursor-pointer font-medium text-ink-secondary hover:text-ink">
              View standardized Module 3 JSON output
            </summary>
            <pre className="mt-2 p-3 bg-[#15241B] text-[#E6ECE7] rounded-lg overflow-x-auto text-[11px] font-mono">
              {JSON.stringify(stdJson, null, 2)}
            </pre>
          </details>
        )}
      </section>

      {/* Officer Human Review Queue (Confirm / Dismiss / Correct) */}
      <section className="bg-white border border-canvas-border rounded-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-canvas-border flex items-center justify-between gap-2">
          <div>
            <h2 className="text-[14.5px] font-semibold text-ink">
              Flagged Statements — Officer Review ({detections.length})
            </h2>
            <p className="text-[12px] text-ink-secondary">
              Confirm, dismiss, or correct preliminary AI flags from both recorded audio and live calls.
            </p>
          </div>
        </div>

        {reviewMsg && (
          <div className="px-5 py-2 bg-[#FAF6E6] border-b border-[#E2DCC5] text-[12px] text-[#36462E] font-medium">
            {reviewMsg}
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-[12.5px]">
            <thead className="bg-[#FAF6E6] border-b border-canvas-border">
              <tr>
                <th className="p-3">Transcript Excerpt</th>
                <th className="p-3">Category &amp; Context</th>
                <th className="p-3">Priority</th>
                <th className="p-3">Review Status</th>
                <th className="p-3 text-right">Officer Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-canvas-border">
              {detections.length === 0 ? (
                <tr>
                  <td colSpan={5} className="p-8 text-center text-ink-tertiary">
                    No flagged statements waiting for review yet.
                  </td>
                </tr>
              ) : (
                detections.slice(0, 25).map((d) => (
                  <tr key={d.id} className="hover:bg-[#FAF6E6]/40">
                    <td className="p-3 max-w-md">
                      <div className="text-ink font-medium line-clamp-2">{d.transcript_excerpt}</div>
                      {d.surrounding_context && (
                        <div className="text-[11px] text-ink-secondary italic line-clamp-1 mt-0.5">
                          Context: “{d.surrounding_context}”
                        </div>
                      )}
                      <div className="text-[11px] text-ink-secondary line-clamp-2 mt-0.5">{d.explanation}</div>
                      <div className="text-[11px] font-mono text-ink-tertiary mt-0.5">
                        {(d.recording_id || d.live_session_id || "standalone").slice(0, 12)} · {d.language_code} · {d.start_time_sec}s–{d.end_time_sec}s
                        {d.confidence != null ? ` · ${Math.round(d.confidence * 100)}%` : ""}
                      </div>
                    </td>
                    <td className="p-3 space-y-1">
                      <div className="font-medium text-ink">{d.category_name}</div>
                      <ContextBadge context={d.context_classification} />
                    </td>
                    <td className="p-3">
                      <PriorityBadge priority={d.priority} />
                    </td>
                    <td className="p-3 font-mono text-[11.5px] font-semibold text-ink-secondary">
                      {d.review_status}
                    </td>
                    <td className="p-3 text-right whitespace-nowrap space-x-1.5">
                      <button
                        type="button"
                        onClick={() => submitReview(d.id, "CONFIRM")}
                        className="px-2 py-1 rounded-lg bg-[#EAF3ED] text-[#254C33] hover:bg-[#D5E9DC] text-[11.5px] font-semibold inline-flex items-center gap-1"
                      >
                        <Check className="w-3 h-3" /> Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => submitReview(d.id, "DISMISS")}
                        className="px-2 py-1 rounded-lg bg-[#FCECEC] text-[#8A2424] hover:bg-[#F7D7D7] text-[11.5px] font-semibold inline-flex items-center gap-1"
                      >
                        <X className="w-3 h-3" /> Dismiss
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setCorrectTarget(d);
                          setCorrPrio(d.priority || "MEDIUM");
                          setCorrNotes("");
                        }}
                        className="px-2 py-1 rounded-lg bg-[#FAF6E6] border border-[#E2DCC5] text-[#36462E] text-[11.5px] font-semibold inline-flex items-center gap-1"
                      >
                        <Edit3 className="w-3 h-3" /> Correct
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>

      {correctTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="bg-white border border-canvas-border rounded-lg shadow-xl w-full max-w-md p-5 space-y-3 text-[13px]">
            <div className="flex items-center justify-between font-semibold text-ink">
              <span>Correct Flagged Classification</span>
              <button type="button" onClick={() => setCorrectTarget(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <p className="text-[12px] text-ink-secondary line-clamp-2">“{correctTarget.transcript_excerpt}”</p>
            <div>
              <label className="block text-[11.5px] font-semibold mb-1">Category</label>
              <select
                value={corrCat}
                onChange={(e) => setCorrCat(e.target.value)}
                className="w-full px-2.5 py-2 border border-canvas-border rounded-lg bg-canvas"
              >
                {MODULE3_CATEGORIES.map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11.5px] font-semibold mb-1">Review Priority</label>
              <select
                value={corrPrio}
                onChange={(e) => setCorrPrio(e.target.value)}
                className="w-full px-2.5 py-2 border border-canvas-border rounded-lg bg-canvas"
              >
                <option value="LOW">Low</option>
                <option value="MEDIUM">Medium</option>
                <option value="HIGH">High</option>
                <option value="CRITICAL">Critical</option>
              </select>
            </div>
            <div>
              <label className="block text-[11.5px] font-semibold mb-1">Officer Remarks</label>
              <textarea
                rows={2}
                value={corrNotes}
                onChange={(e) => setCorrNotes(e.target.value)}
                placeholder="Reason for correction…"
                className="w-full px-2.5 py-2 border border-canvas-border rounded-lg bg-canvas"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setCorrectTarget(null)} className="px-3 py-1.5 border rounded-lg">Cancel</button>
              <button
                type="button"
                onClick={() =>
                  submitReview(correctTarget.id, "CORRECT", {
                    corrected_category: corrCat,
                    corrected_priority: corrPrio,
                    officer_remarks: corrNotes,
                  })
                }
                className="px-4 py-1.5 bg-obsidian text-white font-semibold rounded-lg"
              >
                Save Correction
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cross-Visit Patterns (with Context & Replay) */}
      <section className="bg-white border border-canvas-border rounded-sm p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2 border-b border-canvas-border pb-3">
          <div>
            <h2 className="text-[14.5px] font-semibold text-ink">Cross-Visit Pattern Review</h2>
            <p className="text-[12px] text-ink-secondary mt-0.5">
              {patterns?.interpretation_note ||
                "A repeated phrase or shared visit pattern is a reason to review surrounding context — never standalone proof of wrongdoing."}
            </p>
          </div>
        </div>

        {!patterns ||
        (patterns.repeated_phrase_patterns.length === 0 &&
          patterns.repeat_prisoner_patterns.length === 0 &&
          patterns.shared_visitors.length === 0) ? (
          <p className="text-[12.5px] text-ink-secondary">No repeated phrases or shared visit patterns recorded yet.</p>
        ) : (
          <div className="space-y-4">
            {patterns.repeated_phrase_patterns.map((rp) => (
              <div key={rp.phrase} className="border border-canvas-border rounded-sm p-3.5 bg-canvas/40 space-y-2.5">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono text-[12px] font-semibold px-2 py-0.5 bg-white border border-canvas-border rounded-sm">
                      “{rp.phrase}”
                    </span>
                    <span className="text-[12px] font-medium text-ink">
                      {rp.occurrence_count} matches across {rp.distinct_conversations} conversation(s)
                    </span>
                  </div>
                  <span className="text-[11px] font-mono text-ink-secondary">{rp.categories.join(", ")}</span>
                </div>
                <div className="grid gap-2">
                  {rp.matching_visits.map((mv, idx) => (
                    <div key={`${mv.source_id}-${idx}`} className="bg-white border border-canvas-border rounded-sm p-2.5 text-[12px] space-y-1">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono font-semibold text-ink">{mv.reference_code}</span>
                          {mv.prisoner_code && <span className="text-ink-secondary">{mv.prisoner_name} ({mv.prisoner_code})</span>}
                          {mv.visitor_name && <span className="text-ink-secondary">· Visitor: {mv.visitor_name}</span>}
                          <ContextBadge context={mv.context_classification} />
                        </div>
                        {mv.replay_url && (
                          <Link
                            href={mv.replay_url}
                            className="inline-flex items-center gap-1 px-2 py-0.5 bg-obsidian text-white rounded-sm text-[11px] font-medium"
                          >
                            <Play className="w-2.5 h-2.5 fill-current" /> Replay ({formatDuration(mv.timestamp_sec)})
                          </Link>
                        )}
                      </div>
                      <p className="text-ink">“{mv.excerpt}”</p>
                      {mv.surrounding_context && (
                        <p className="text-[11px] text-ink-secondary italic">Context: {mv.surrounding_context}</p>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}

            {patterns.repeat_prisoner_patterns.map((rpp) => (
              <div key={`${rpp.prisoner_id}-${rpp.category_code}`} className="border border-canvas-border rounded-sm p-3.5 bg-canvas/40 space-y-2">
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <PriorityBadge priority={rpp.highest_priority} />
                    <span className="font-semibold text-[13px] text-ink">
                      {rpp.prisoner_name} ({rpp.prisoner_code}) — {rpp.category_name}
                    </span>
                  </div>
                  <span className="text-[12px] font-mono text-ink-secondary">{rpp.count} occurrences</span>
                </div>
                <div className="grid gap-1.5">
                  {rpp.matching_visits.slice(0, 4).map((mv, idx) => (
                    <div key={`${mv.source_id}-${idx}`} className="bg-white border border-canvas-border rounded-sm px-3 py-2 text-[12px] flex items-center justify-between gap-2 flex-wrap">
                      <div className="min-w-0 flex-1">
                        <span className="font-mono text-[11px] mr-2 text-ink-secondary">{mv.reference_code}</span>
                        <span className="text-ink">“{mv.excerpt}”</span>
                        {mv.surrounding_context && (
                          <span className="ml-2 text-[11px] text-ink-secondary italic">({mv.surrounding_context.slice(0, 120)})</span>
                        )}
                      </div>
                      {mv.replay_url && (
                        <Link href={mv.replay_url} className="text-[11px] font-semibold text-obsidian hover:underline shrink-0">
                          Replay {formatDuration(mv.timestamp_sec)}
                        </Link>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Ethical Guardrails & ML Training Readiness */}
      <div className="bg-[#F1F5F9] text-[#1D2418] p-5 rounded-lg border border-[#E5E5E0] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <ShieldCheck className="w-5 h-5 text-[#0F172A] shrink-0 mt-0.5" />
          <div className="text-[12.5px] leading-relaxed">
            <div className="font-semibold text-[#0F172A]">Training Readiness</div>
            {status?.training_readiness && (
              <div className="mt-0.5 font-mono text-[11px] text-[#525E49]">
                Reviewed Detections: {status.training_readiness.human_reviewed_detections} · Annotation Studio Items:{" "}
                {status.training_readiness.annotation_studio_items}
              </div>
            )}
          </div>
        </div>
        <a
          href="/annotations"
          className="px-3.5 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[12px] font-semibold rounded-lg shrink-0 text-center transition-colors"
        >
          Open Annotation Studio →
        </a>
      </div>
    </div>
  );
}

