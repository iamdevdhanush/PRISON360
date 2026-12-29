"use client";

import React, { useEffect, useState } from "react";
import { ShieldCheck, Sparkles } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { ContextBadge, PriorityBadge } from "@/components/Badges";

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
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    apiFetch<typeof status>("/intelligence/status").then(setStatus).catch(() => {});
  }, []);

  async function evaluate(inputText?: string) {
    const t = (inputText ?? text).trim();
    if (!t) return;
    setLoading(true);
    try {
      const res = await apiFetch<EvalResponse>("/intelligence/evaluate-text", {
        method: "POST",
        body: JSON.stringify({ text: t }),
      });
      setResult(res);
    } finally {
      setLoading(false);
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
      </section>

      {/* Ethical Guardrails */}
      <div className="bg-[#F5F5F3] text-[#1D2418] p-5 rounded-sm border border-[#E5E5E0] flex items-start gap-3">
        <ShieldCheck className="w-5 h-5 text-[#0A0A0A] shrink-0 mt-0.5" />
        <div className="text-[12.5px] leading-relaxed">
          <div className="font-semibold text-[#0A0A0A]">Responsible AI Guardrails</div>
          PRISON360 never infers guilt, dangerousness, emotional state, or identity from voice acoustics. Voice characteristics are not treated as proof of identity. Every alert is a preliminary indicator that requires verification by an authorised officer.
        </div>
      </div>
    </div>
  );
}

