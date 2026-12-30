"use client";

import React from "react";
import { useParams, useSearchParams } from "next/navigation";
import { BoothCallTerminal } from "@/components/BoothCallTerminal";

export default function MobileVisitCallPage() {
  const params = useParams<{ assignmentId: string }>();
  const searchParams = useSearchParams();
  const assignmentId = params?.assignmentId || "";
  const roleParam = (searchParams.get("role") || "prisoner").toLowerCase() === "visitor" ? "visitor" : "prisoner";
  const token = searchParams.get("token") || "";

  return <BoothCallTerminal assignmentId={assignmentId} role={roleParam} token={token} />;
}
