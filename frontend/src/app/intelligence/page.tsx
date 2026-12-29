"use client";

import React, { useCallback, useEffect, useState } from "react";
import { Check, Edit3, ShieldCheck, Sparkles, X } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { ContextBadge, PriorityBadge } from "@/components/Badges";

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
        <div className="text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-secondary">
          Module 3 · Multilingual Speech &amp; Contextual Detection
        </div>
        <h1 className="text-2xl font-semibold tracking-tight text-ink mt-1">
          AI Conversation Intelligence
        </h1>
      </div>

      {/* Engine Status Cards */}
      <div className="grid md:grid-cols-3 gap-5">
        <div className="bg-white border border-canvas-border rounded-sm p-5">
          <div className="text-[11px] uppercase tracking-wider font-semibold text-ink-secondary">
            Speech Recognition Adapter (ASR)
          </div>
          <div className="text-lg font-semibold text-ink mt-1">
            {String(status?.asr?.provider || "Loading…")} ({String(status?.asr?.model_size || "auto")})
          </div>
          {status?.asr?.is_cloud_api ? (
            <div className="mt-1.5 inline-flex items-center gap-1.5 text-[11px] font-medium px-2 py-0.5 rounded-sm bg-[#F5F5F3] border border-[#D49A45]/40 text-[#0A0A0A]">
              Cloud API · Key {status.asr.api_key_configured ? "configured" : "missing"}
              {status.asr.fallback_provider ? ` · Fallback: ${String(status.asr.fallback_provider)}` : ""}
            </div>
          ) : null}
          <p className="text-[12.5px] text-ink-secondary mt-2 leading-relaxed">
            {String(status?.asr?.note || "")}
          </p>
          {Boolean(status?.asr?.privacy_notice) && (
            <p className="text-[11px] text-[#7A5218] bg-[#FDF6E9] border border-[#D49A45]/35 rounded-sm p-2 mt-2">
              {String(status?.asr?.privacy_notice)}
            </p>
          )}
          {Boolean(status?.asr?.multilingual_strategy) && (
            <p className="text-[11.5px] text-[#0A0A0A] bg-[#F5F5F3] border border-canvas-border rounded-sm p-2 mt-2">
              {String(status?.asr?.multilingual_strategy)}
            </p>
          )}
        </div>
        <div className="bg-white border border-canvas-border rounded-sm p-5">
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
            <div className="text-[11.5px] text-[#0A0A0A] bg-[#F5F5F3] border border-canvas-border rounded-sm p-2 mt-2">
              <strong>Aux ML:</strong> {status.classifier.auxiliary_ml_model.model_id} (
              {status.classifier.auxiliary_ml_model.available ? "Loaded" : "Unavailable"}) — {status.classifier.auxiliary_ml_model.scope}
            </div>
          )}
        </div>
        <div className="bg-white border border-canvas-border rounded-sm p-5">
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
      <section className="bg-white border border-canvas-border rounded-sm p-6">
        <div className="flex items-center gap-2">
          <Sparkles className="w-4 h-4 text-amberx" />
          <h2 className="text-[15px] font-semibold text-ink">
            Contextual Analysis Sandbox (Non-Persistent)
          </h2>
        </div>
        <p className="text-[12.5px] text-ink-secondary mt-1">
          Enter any text statement in English, ಕನ್ನಡ, हिन्दी, or mixed language to evaluate how the active contextual classifier responds. Results are not persisted.
        </p>

        <div className="mt-4 flex flex-col sm:flex-row gap-3">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={2}
            className="flex-1 px-3.5 py-2.5 bg-canvas border border-canvas-border rounded-sm text-sm focus:outline-none focus:border-obsidian"
            placeholder="Enter a statement in English, ಕನ್ನಡ, हिन्दी, or mixed language…"
          />
          <button
            type="button"
            disabled={loading}
            onClick={() => evaluate()}
            className="px-5 py-2.5 bg-obsidian hover:bg-obsidian-soft text-white text-sm font-medium rounded-sm shrink-0"
          >
            {loading ? "Analysing…" : "Evaluate Context"}
          </button>
        </div>

        {evalError && (
          <div className="mt-3 p-3 bg-critical-soft border border-critical/35 rounded-sm text-[12.5px] text-critical-dark">
            {evalError}
          </div>
        )}

        {result && (
          <div className="mt-5 p-4 bg-canvas border border-canvas-border rounded-sm grid md:grid-cols-12 gap-4">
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
            <pre className="mt-2 p-3 bg-[#15241B] text-[#E6ECE7] rounded-sm overflow-x-auto text-[11px] font-mono">
              {JSON.stringify(stdJson, null, 2)}
            </pre>
          </details>
        )}
      </section>

      {/* Officer Human Review Queue (Confirm / Dismiss / Correct) */}
      <section className="bg-white border border-canvas-border rounded-sm overflow-hidden">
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
                        className="px-2 py-1 rounded-sm bg-[#EAF3ED] text-[#254C33] hover:bg-[#D5E9DC] text-[11.5px] font-semibold inline-flex items-center gap-1"
                      >
                        <Check className="w-3 h-3" /> Confirm
                      </button>
                      <button
                        type="button"
                        onClick={() => submitReview(d.id, "DISMISS")}
                        className="px-2 py-1 rounded-sm bg-[#FCECEC] text-[#8A2424] hover:bg-[#F7D7D7] text-[11.5px] font-semibold inline-flex items-center gap-1"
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
                        className="px-2 py-1 rounded-sm bg-[#FAF6E6] border border-[#E2DCC5] text-[#36462E] text-[11.5px] font-semibold inline-flex items-center gap-1"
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
          <div className="bg-white border border-canvas-border rounded-sm shadow-xl w-full max-w-md p-5 space-y-3 text-[13px]">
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
                className="w-full px-2.5 py-2 border border-canvas-border rounded-sm bg-canvas"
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
                className="w-full px-2.5 py-2 border border-canvas-border rounded-sm bg-canvas"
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
                className="w-full px-2.5 py-2 border border-canvas-border rounded-sm bg-canvas"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setCorrectTarget(null)} className="px-3 py-1.5 border rounded-sm">Cancel</button>
              <button
                type="button"
                onClick={() =>
                  submitReview(correctTarget.id, "CORRECT", {
                    corrected_category: corrCat,
                    corrected_priority: corrPrio,
                    officer_remarks: corrNotes,
                  })
                }
                className="px-4 py-1.5 bg-obsidian text-white font-semibold rounded-sm"
              >
                Save Correction
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Ethical Guardrails & ML Training Readiness */}
      <div className="bg-[#F5F5F3] text-[#1D2418] p-5 rounded-sm border border-[#E5E5E0] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <ShieldCheck className="w-5 h-5 text-[#0A0A0A] shrink-0 mt-0.5" />
          <div className="text-[12.5px] leading-relaxed">
            <div className="font-semibold text-[#0A0A0A]">Responsible AI Guardrails &amp; Training Readiness</div>
            {status?.training_readiness?.honest_disclosure ||
              "PRISON360 never infers guilt, dangerousness, emotional state, or identity from voice acoustics. Voice characteristics are not treated as proof of identity. Every alert is a preliminary indicator that requires verification by an authorised officer."}
            {status?.training_readiness && (
              <div className="mt-1 font-mono text-[11px] text-[#525E49]">
                Reviewed Detections: {status.training_readiness.human_reviewed_detections} · Annotation Studio Items:{" "}
                {status.training_readiness.annotation_studio_items}
              </div>
            )}
          </div>
        </div>
        <a
          href="/annotations"
          className="px-3.5 py-2 bg-[#153523] hover:bg-[#0F2619] text-white text-[12px] font-semibold rounded-sm shrink-0 text-center"
        >
          Open Annotation Studio →
        </a>
      </div>
    </div>
  );
}

