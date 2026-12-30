import React from "react";
import { AlertTriangle, CheckCircle2, Info, ShieldAlert } from "lucide-react";

export function PriorityBadge({ priority }: { priority: string }) {
  const p = (priority || "INFO").toUpperCase();
  const styles: Record<string, { cls: string; icon: React.ReactNode }> = {
    CRITICAL: {
      cls: "bg-[#FEF3F2] text-[#C83E2B] border-[#FECDCA]",
      icon: <ShieldAlert className="w-3 h-3 shrink-0" />,
    },
    HIGH: {
      cls: "bg-[#FFFAEB] text-[#B54708] border-[#FEDF89]",
      icon: <AlertTriangle className="w-3 h-3 shrink-0" />,
    },
    MEDIUM: {
      cls: "bg-[#FFFFFF] text-[#3F434A] border-[#D6D3CB]",
      icon: <Info className="w-3 h-3 shrink-0" />,
    },
    LOW: {
      cls: "bg-[#F8F8F6] text-[#4A4742] border-[#D6D3CB]",
      icon: <Info className="w-3 h-3 shrink-0" />,
    },
    INFO: {
      cls: "bg-[#ECFDF3] text-[#067647] border-[#ABEFC6]",
      icon: <CheckCircle2 className="w-3 h-3 shrink-0" />,
    },
  };
  const info = styles[p] || styles.MEDIUM;
  return (
    <span
      className={`inline-flex items-center gap-1 px-2 py-0.5 text-[10.5px] font-semibold tracking-wide uppercase border rounded-full whitespace-nowrap ${info.cls}`}
      aria-label={`Severity: ${p}`}
    >
      {info.icon}
      {p}
    </span>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const s = (status || "UNKNOWN").toUpperCase();
  let cls = "bg-[#FFFFFF] text-[#4A4742] border-[#D6D3CB]";
  let dot = "bg-[#757068]";
  if (["NEW", "INTERRUPTED", "FAILED", "OFFLINE", "DISCONNECTED", "SUSPENDED", "REVOKED"].includes(s)) {
    cls = "bg-[#FEF3F2] text-[#C83E2B] border-[#FECDCA]";
    dot = "bg-[#C83E2B]";
  } else if (
    [
      "ACKNOWLEDGED",
      "UNDER_REVIEW",
      "UNDER_INVESTIGATION",
      "PENDING_REVIEW",
      "PENDING",
      "TRANSCRIPTION_PENDING",
      "QUEUED",
      "PROCESSING",
      "DEGRADED",
      "CONNECTING",
      "ESCALATED",
      "RESTRICTED",
    ].includes(s)
  ) {
    cls = "bg-[#FFFAEB] text-[#B54708] border-[#FEDF89]";
    dot = "bg-[#D97706]";
  } else if (
    [
      "COMPLETED",
      "RESOLVED",
      "READY",
      "ACTIVE",
      "RECEIVING",
      "APPROVED",
      "ALLOWED",
      "CONNECTED",
      "CLOSED_ACTION_TAKEN",
      "CLOSED_NO_ISSUE",
      "OK",
    ].includes(s)
  ) {
    cls = "bg-[#ECFDF3] text-[#067647] border-[#ABEFC6]";
    dot = "bg-[#067647]";
  }
  return (
    <span
      className={`inline-flex items-center gap-1.5 px-2 py-0.5 text-[10.5px] font-medium border rounded-full whitespace-nowrap ${cls}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dot}`} aria-hidden="true" />
      {s.replace(/_/g, " ")}
    </span>
  );
}

export function ContextBadge({ context }: { context: string }) {
  const c = (context || "").toUpperCase();
  const map: Record<string, { label: string; cls: string }> = {
    DIRECT_INDICATOR: {
      label: "Direct Indicator",
      cls: "border-[#FECDCA] bg-[#FEF3F2] text-[#C83E2B]",
    },
    REPORTED_SPEECH: {
      label: "Reported Speech",
      cls: "border-[#FEDF89] bg-[#FFFAEB] text-[#B54708]",
    },
    HYPOTHETICAL: {
      label: "Hypothetical / Negated",
      cls: "border-[#D6D3CB] bg-[#FFFFFF] text-[#4A4742]",
    },
    ROUTINE_CONTEXT: {
      label: "Routine Context",
      cls: "border-[#ABEFC6] bg-[#ECFDF3] text-[#067647]",
    },
  };
  const info = map[c] || {
    label: c.replace(/_/g, " "),
    cls: "border-[#D6D3CB] bg-[#FFFFFF] text-[#4A4742]",
  };
  return (
    <span className={`inline-flex items-center px-2 py-0.5 text-[10.5px] font-medium border rounded-full ${info.cls}`}>
      {info.label}
    </span>
  );
}
