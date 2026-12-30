import React from "react";
import { AlertTriangle, CheckCircle2, Info, ShieldAlert } from "lucide-react";

export function PriorityBadge({ priority }: { priority: string }) {
  const p = (priority || "INFO").toUpperCase();
  const styles: Record<string, { cls: string; icon: React.ReactNode }> = {
    CRITICAL: {
      cls: "bg-[#FEF2F2] text-[#DC2626] border-[#FECACA]",
      icon: <ShieldAlert className="w-3 h-3 shrink-0" />,
    },
    HIGH: {
      cls: "bg-[#FFFBEB] text-[#B45309] border-[#FDE68A]",
      icon: <AlertTriangle className="w-3 h-3 shrink-0" />,
    },
    MEDIUM: {
      cls: "bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE]",
      icon: <Info className="w-3 h-3 shrink-0" />,
    },
    LOW: {
      cls: "bg-[#F8FAFC] text-[#475569] border-[#E2E8F0]",
      icon: <Info className="w-3 h-3 shrink-0" />,
    },
    INFO: {
      cls: "bg-[#ECFDF5] text-[#047857] border-[#A7F3D0]",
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
  let cls = "bg-[#F8FAFC] text-[#475569] border-[#E2E8F0]";
  let dot = "bg-[#64748B]";
  if (["NEW", "INTERRUPTED", "FAILED", "OFFLINE", "DISCONNECTED", "SUSPENDED", "REVOKED"].includes(s)) {
    cls = "bg-[#FEF2F2] text-[#DC2626] border-[#FECACA]";
    dot = "bg-[#DC2626]";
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
    cls = "bg-[#FFFBEB] text-[#B45309] border-[#FDE68A]";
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
    cls = "bg-[#ECFDF5] text-[#047857] border-[#A7F3D0]";
    dot = "bg-[#059669]";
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
      cls: "border-[#FECACA] bg-[#FEF2F2] text-[#DC2626]",
    },
    REPORTED_SPEECH: {
      label: "Reported Speech",
      cls: "border-[#FDE68A] bg-[#FFFBEB] text-[#B45309]",
    },
    HYPOTHETICAL: {
      label: "Hypothetical / Negated",
      cls: "border-[#E2E8F0] bg-[#F8FAFC] text-[#475569]",
    },
    ROUTINE_CONTEXT: {
      label: "Routine Context",
      cls: "border-[#A7F3D0] bg-[#ECFDF5] text-[#047857]",
    },
  };
  const info = map[c] || {
    label: c.replace(/_/g, " "),
    cls: "border-[#E2E8F0] bg-[#F8FAFC] text-[#475569]",
  };
  return (
    <span className={`inline-flex items-center px-2 py-0.5 text-[10.5px] font-medium border rounded-full ${info.cls}`}>
      {info.label}
    </span>
  );
}
