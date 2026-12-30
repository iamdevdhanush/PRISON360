"use client";

import React, { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertCircle, CheckCircle2, Database, Plus, Radio, RefreshCw, Search, Table2, Trash2, Users } from "lucide-react";
import { apiFetch } from "@/lib/api";
import { formatDateTime } from "@/lib/format";
import { PriorityBadge, StatusBadge } from "@/components/Badges";
import { EmptyState } from "@/components/EmptyState";
import { useAuth } from "@/lib/auth";
import type { AudioSource, AuditLogItem, DetectionCategory, DetectionRule, RoleSummary, UserSummary } from "@/types";

interface DbColumnInfo {
  name: string;
  type: string;
  nullable: boolean;
  primary_key: boolean;
}

interface DbTableSummary {
  name: string;
  label: string;
  row_count: number;
  columns: DbColumnInfo[];
}

interface DbTablesResponse {
  dialect: string;
  database: string;
  tables: DbTableSummary[];
  selected: {
    name: string;
    label: string;
    row_count: number;
    columns: DbColumnInfo[];
    rows: Record<string, unknown>[];
  };
}

const TABS = [
  { id: "users", label: "Officers & Users" },
  { id: "database", label: "PostgreSQL Tables", adminOnly: true },
  { id: "sources", label: "Audio Sources" },
  { id: "rules", label: "Detection Rules" },
  { id: "categories", label: "Categories" },
  { id: "roles", label: "Roles" },
  { id: "audit", label: "Audit Logs" },
  { id: "settings", label: "Settings" },
];

export default function AdminPage() {
  const router = useRouter();
  const { hasPermission } = useAuth();
  const isAdmin = hasPermission("*");
  const canReviewRules = isAdmin || hasPermission("alerts:manage");
  const canProposeRules = hasPermission("alerts:view");
  const [tab, setTab] = useState("users");
  const [feedback, setFeedback] = useState<{ type: "ok" | "err"; msg: string } | null>(null);

  const [dbData, setDbData] = useState<DbTablesResponse | null>(null);
  const [dbTable, setDbTable] = useState("prisoners");
  const [dbSearch, setDbSearch] = useState("");
  const [dbLoading, setDbLoading] = useState(false);

  const [rules, setRules] = useState<DetectionRule[]>([]);
  const [categories, setCategories] = useState<DetectionCategory[]>([]);
  const [sources, setSources] = useState<AudioSource[]>([]);
  const [users, setUsers] = useState<UserSummary[]>([]);
  const [roles, setRoles] = useState<RoleSummary[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogItem[]>([]);
  const [settings, setSettings] = useState<{ key: string; value: Record<string, unknown>; description: string }[]>([]);
  const [versions, setVersions] = useState<{ version_number: number; summary: string; created_at: string }[]>([]);

  // Register user form
  const [showUserForm, setShowUserForm] = useState(false);
  const [uName, setUName] = useState("");
  const [uEmail, setUEmail] = useState("");
  const [uBadge, setUBadge] = useState("");
  const [uFacility, setUFacility] = useState("");
  const [uRole, setURole] = useState("OFFICER");
  const [uPass, setUPass] = useState("");

  // Register audio source form
  const [showSourceForm, setShowSourceForm] = useState(false);
  const [sCode, setSCode] = useState("");
  const [sName, setSName] = useState("");
  const [sZone, setSZone] = useState("");
  const [sAdapter, setSAdapter] = useState("web_media_devices");
  const [sAuthRef, setSAuthRef] = useState("");

  // Add detection rule form
  const [newPhrase, setNewPhrase] = useState("");
  const [newCat, setNewCat] = useState("THREAT");
  const [newLang, setNewLang] = useState("multi");

  const loadDbTables = useCallback(async (targetTable = dbTable, q = dbSearch) => {
    if (!isAdmin) return;
    setDbLoading(true);
    try {
      const p = new URLSearchParams();
      p.set("table", targetTable);
      if (q.trim()) p.set("search", q.trim());
      p.set("limit", "60");
      const res = await apiFetch<DbTablesResponse>(`/admin/db-tables?${p.toString()}`);
      setDbData(res);
    } catch (err) {
      setFeedback({ type: "err", msg: err instanceof Error ? err.message : "Could not load PostgreSQL tables." });
    } finally {
      setDbLoading(false);
    }
  }, [isAdmin, dbTable, dbSearch]);

  useEffect(() => {
    if (tab === "database" && isAdmin) {
      void loadDbTables(dbTable, dbSearch);
    }
  }, [tab, isAdmin, dbTable, dbSearch, loadDbTables]);

  async function refreshAll() {
    apiFetch<DetectionRule[]>("/admin/rules").then(setRules).catch(() => {});
    apiFetch<DetectionCategory[]>("/admin/categories").then(setCategories).catch(() => {});
    apiFetch<AudioSource[]>("/admin/sources").then(setSources).catch(() => {});
    apiFetch<RoleSummary[]>("/admin/roles").then(setRoles).catch(() => {});
    apiFetch<typeof settings>("/admin/settings").then(setSettings).catch(() => {});
    apiFetch<typeof versions>("/admin/config-versions").then(setVersions).catch(() => {});
    apiFetch<UserSummary[]>("/admin/users").then(setUsers).catch(() => {});
    apiFetch<AuditLogItem[]>("/admin/audit-logs?limit=80").then(setAuditLogs).catch(() => {});
  }

  useEffect(() => {
    refreshAll();
    if (typeof window !== "undefined") {
      const requestedTab = new URLSearchParams(window.location.search).get("tab");
      if (requestedTab && TABS.some((t) => t.id === requestedTab)) {
        setTab(requestedTab);
      }
    }
  }, []);

  async function registerUser(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    try {
      await apiFetch("/admin/users", {
        method: "POST",
        body: JSON.stringify({
          full_name: uName.trim(),
          email: uEmail.trim(),
          badge_number: uBadge.trim() || null,
          facility: uFacility.trim() || "Unassigned",
          role_code: uRole,
          password: uPass,
        }),
      });
      setUName(""); setUEmail(""); setUBadge(""); setUFacility(""); setUPass("");
      setShowUserForm(false);
      setFeedback({ type: "ok", msg: "Officer account registered successfully." });
      refreshAll();
    } catch (err) {
      setFeedback({ type: "err", msg: err instanceof Error ? err.message : "Could not register user." });
    }
  }

  async function toggleUserActive(u: UserSummary) {
    setFeedback(null);
    try {
      await apiFetch(`/admin/users/${u.id}`, {
        method: "PATCH",
        body: JSON.stringify({ is_active: !u.is_active }),
      });
      refreshAll();
    } catch (err) {
      setFeedback({ type: "err", msg: err instanceof Error ? err.message : "Update failed." });
    }
  }

  async function registerSource(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    try {
      await apiFetch("/admin/sources", {
        method: "POST",
        body: JSON.stringify({
          code: sCode.trim().toUpperCase(),
          name: sName.trim(),
          facility_zone: sZone.trim(),
          adapter_type: sAdapter,
          authorisation_ref: sAuthRef.trim(),
          source_type: sAdapter === "web_media_devices" ? "BROWSER_MIC_CONSENTED" : "TELEPHONY_ADAPTER",
          is_authorised: true,
        }),
      });
      setSCode(""); setSName(""); setSZone(""); setSAuthRef("");
      setShowSourceForm(false);
      setFeedback({ type: "ok", msg: "Authorised audio source registered." });
      refreshAll();
    } catch (err) {
      setFeedback({ type: "err", msg: err instanceof Error ? err.message : "Could not register audio source." });
    }
  }

  async function deleteSource(id: string) {
    if (!window.confirm("Remove this audio source?")) return;
    await apiFetch(`/admin/sources/${id}`, { method: "DELETE" });
    setFeedback({ type: "ok", msg: "Audio source removed." });
    refreshAll();
  }

  async function addRule(e: React.FormEvent) {
    e.preventDefault();
    if (!newPhrase.trim()) return;
    setFeedback(null);
    try {
      await apiFetch("/admin/rules", {
        method: "POST",
        body: JSON.stringify({
          category_code: newCat,
          language_code: newLang,
          phrase: newPhrase.trim(),
          weight: 0.72,
        }),
      });
      setNewPhrase("");
      setFeedback({ type: "ok", msg: "Detection rule added and config version bumped." });
      refreshAll();
    } catch (err) {
      setFeedback({ type: "err", msg: err instanceof Error ? err.message : "Could not add rule." });
    }
  }

  async function handleProposeRule(e: React.FormEvent) {
    e.preventDefault();
    if (!newPhrase.trim()) return;
    setFeedback(null);
    try {
      await apiFetch("/admin/rules/propose", {
        method: "POST",
        body: JSON.stringify({
          category_code: newCat,
          language_code: newLang,
          phrase: newPhrase.trim(),
          rule_type: "INDICATOR_PHRASE",
          proposal_note: "Proposed via Administration workspace",
        }),
      });
      setNewPhrase("");
      setFeedback({ type: "ok", msg: "Phrase proposed for supervisor approval." });
      refreshAll();
    } catch (err) {
      setFeedback({ type: "err", msg: err instanceof Error ? err.message : "Could not propose rule." });
    }
  }

  async function reviewProposal(ruleId: string, decision: "APPROVED" | "REJECTED") {
    setFeedback(null);
    try {
      await apiFetch(`/admin/rules/${ruleId}/review`, {
        method: "POST",
        body: JSON.stringify({ decision, review_note: `Reviewed in Admin console (${decision})` }),
      });
      setFeedback({ type: "ok", msg: `Rule proposal ${decision.toLowerCase()}.` });
      refreshAll();
    } catch (err) {
      setFeedback({ type: "err", msg: err instanceof Error ? err.message : "Could not review proposal." });
    }
  }

  async function toggleRule(rule: DetectionRule) {
    await apiFetch(`/admin/rules/${rule.id}`, {
      method: "PATCH",
      body: JSON.stringify({ is_enabled: !rule.is_enabled }),
    });
    refreshAll();
  }

  async function deleteRule(id: string) {
    if (!window.confirm("Delete this detection rule?")) return;
    await apiFetch(`/admin/rules/${id}`, { method: "DELETE" });
    setFeedback({ type: "ok", msg: "Detection rule deleted." });
    refreshAll();
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
        <div>
          <h1>Administration</h1>
          <p className="text-[13px] text-ink-secondary mt-0.5">
            Users, audio sources, and rules.
          </p>
        </div>
        <div className="flex items-center gap-2.5 flex-wrap">
          {(isAdmin || hasPermission("prisoners:view")) && (
            <Link
              href="/prisoners"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#0F172A] hover:bg-[#1E293B] text-white text-[13px] font-semibold rounded-lg shadow-sm"
            >
              <Database className="w-4 h-4 text-[#93C5FD]" /> Prison Records
            </Link>
          )}
          {versions.length > 0 && (
            <span className="font-mono text-[12px] px-2.5 py-1 bg-white border border-canvas-border rounded-lg text-ink-secondary">
              Rules v{versions[0].version_number}
            </span>
          )}
        </div>
      </div>

      {feedback && (
        <div className={`px-4 py-2.5 rounded-lg border text-[13px] flex items-center gap-2 ${
          feedback.type === "ok"
            ? "bg-success-soft border-success/30 text-success-dark"
            : "bg-critical-soft border-critical/30 text-critical-dark"
        }`}>
          {feedback.type === "ok" ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : <AlertCircle className="w-4 h-4 shrink-0" />}
          <span>{feedback.msg}</span>
        </div>
      )}

      {/* Clean Tabs */}
      <div className="flex flex-wrap gap-1 border-b border-canvas-border">
        {TABS.filter((t) => !t.adminOnly || isAdmin).map((t) => (
          <button
            key={t.id}
            onClick={() => { setTab(t.id); setFeedback(null); }}
            className={`px-3.5 py-2.5 text-[13px] font-medium border-b-2 transition-colors ${
              tab === t.id
                ? "border-amberx text-ink bg-white"
                : "border-transparent text-ink-secondary hover:text-ink"
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {/* POSTGRESQL TABLES VIEWER (SUPER ADMIN / ADMIN ONLY) */}
      {tab === "database" && isAdmin && (
        <div className="space-y-4">
          <div className="bg-white border border-canvas-border rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <Database className="w-5 h-5 text-[#1D4ED8]" />
              <div>
                <div className="text-[14px] font-bold text-[#0F172A] flex items-center gap-2">
                  Live Database Tables
                  <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-[#ECFDF5] border border-[#A7F3D0] text-[#059669] uppercase">
                    {dbData?.dialect || "postgresql"} · {dbData?.database || "prisoner"}
                  </span>
                </div>
                <p className="text-[12px] text-[#64748B]">
                  Live rows, schema columns, UUIDs, foreign keys, and timestamps directly from PostgreSQL.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <div className="relative">
                <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-[#94A3B8]" />
                <input
                  value={dbSearch}
                  onChange={(e) => setDbSearch(e.target.value)}
                  placeholder="Enter ID / code (e.g. KPR-204)…"
                  className="h-9 pl-8 pr-3 bg-[#F8FAFC] border border-[#CBD5E1] rounded-lg text-[12.5px] font-mono"
                />
              </div>
              <button
                type="button"
                onClick={() => void loadDbTables(dbTable, dbSearch)}
                className="h-9 px-3 bg-white border border-[#CBD5E1] hover:bg-[#F8FAFC] rounded-lg text-[12.5px] font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${dbLoading ? "animate-spin" : ""}`} /> Refresh
              </button>
              <Link
                href="/prisoners"
                className="h-9 px-3 bg-[#0F172A] text-white rounded-lg text-[12.5px] font-semibold inline-flex items-center gap-1.5"
              >
                Open Prison Records →
              </Link>
            </div>
          </div>

          <div className="grid lg:grid-cols-12 gap-4 items-start">
            {/* Left Table Selector */}
            <aside className="lg:col-span-3 bg-white border border-canvas-border rounded-lg overflow-hidden">
              <div className="px-3.5 py-2.5 bg-[#F8FAFC] border-b border-canvas-border text-[11px] font-bold uppercase tracking-wider text-[#64748B]">
                Tables ({dbData?.tables.length || 0})
              </div>
              <div className="divide-y divide-canvas-border max-h-[540px] overflow-y-auto">
                {(dbData?.tables || []).map((tbl) => {
                  const active = dbTable === tbl.name;
                  return (
                    <button
                      key={tbl.name}
                      type="button"
                      onClick={() => {
                        setDbTable(tbl.name);
                        setDbSearch("");
                      }}
                      className={`w-full px-3.5 py-2.5 text-left flex items-center justify-between gap-2 transition cursor-pointer ${
                        active ? "bg-[#EFF6FF] border-l-2 border-l-[#1D4ED8]" : "hover:bg-[#F8FAFC]"
                      }`}
                    >
                      <div className="min-w-0">
                        <div className={`font-mono text-[12px] truncate ${active ? "font-bold text-[#1D4ED8]" : "font-medium text-[#0F172A]"}`}>
                          {tbl.name}
                        </div>
                        <div className="text-[11px] text-[#64748B] truncate">{tbl.label}</div>
                      </div>
                      <span className="font-mono text-[11px] font-semibold px-2 py-0.5 rounded bg-[#F1F5F9] text-[#334155] tabular-nums shrink-0">
                        {tbl.row_count}
                      </span>
                    </button>
                  );
                })}
              </div>
            </aside>

            {/* Right Table Data Grid */}
            <section className="lg:col-span-9 bg-white border border-canvas-border rounded-lg overflow-hidden min-w-0">
              <div className="px-4 py-3 bg-[#F8FAFC] border-b border-canvas-border flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Table2 className="w-4 h-4 text-[#1D4ED8]" />
                  <span className="font-mono text-[13px] font-bold text-[#0F172A]">
                    {dbData?.selected.name || dbTable}
                  </span>
                  <span className="text-[12px] text-[#64748B]">
                    ({dbData?.selected.row_count ?? 0} total rows)
                  </span>
                </div>
                <span className="text-[11px] font-mono text-[#64748B]">
                  Showing up to {dbData?.selected.rows.length ?? 0} rows
                </span>
              </div>

              {/* Schema Columns Strip */}
              {dbData?.selected.columns && dbData.selected.columns.length > 0 && (
                <div className="px-4 py-2 border-b border-canvas-border bg-[#FCFCFD] flex gap-1.5 overflow-x-auto">
                  {dbData.selected.columns.map((c) => (
                    <span
                      key={c.name}
                      className="shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white border border-[#E2E8F0] font-mono text-[10.5px]"
                    >
                      <span className={c.primary_key ? "font-bold text-[#1D4ED8]" : "font-semibold text-[#0F172A]"}>
                        {c.name}
                      </span>
                      <span className="text-[#64748B]">{c.type}</span>
                    </span>
                  ))}
                </div>
              )}

              <div className="overflow-x-auto max-h-[500px]">
                {dbLoading && !dbData ? (
                  <div className="p-10 text-center text-sm text-[#64748B]">Reading PostgreSQL metadata…</div>
                ) : !dbSearch.trim() ? (
                  <div className="p-10 text-center space-y-2">
                    <Search className="w-6 h-6 text-[#1D4ED8] mx-auto" />
                    <div className="text-[13.5px] font-semibold text-[#0F172A]">
                      Search by ID or code to inspect live PostgreSQL rows
                    </div>
                    <p className="text-[12px] text-[#64748B] max-w-md mx-auto">
                      Table <span className="font-mono text-[#0F172A]">{dbData?.selected.name || dbTable}</span> holds{" "}
                      <strong>{dbData?.selected.row_count ?? 0}</strong> record(s) in PostgreSQL. Enter an ID (e.g.{" "}
                      <span className="font-mono">KPR-204</span>) above to view matching information without exposing all records openly.
                    </p>
                  </div>
                ) : !dbData || dbData.selected.rows.length === 0 ? (
                  <div className="p-10 text-center text-sm text-[#64748B]">
                    No matching rows found in <span className="font-mono">{dbTable}</span> for “{dbSearch.trim()}”.
                  </div>
                ) : (
                  <table className="w-full text-left text-[12px] border-collapse">
                    <thead className="bg-[#F8FAFC] sticky top-0 border-b border-[#E2E8F0] font-mono text-[11px] text-[#475569]">
                      <tr>
                        {dbData.selected.columns.map((col) => (
                          <th key={col.name} className="px-3 py-2 whitespace-nowrap font-semibold">
                            {col.name}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#E2E8F0] font-mono text-[11.5px]">
                      {dbData.selected.rows.map((row, idx) => {
                        const isPrisonerTbl = dbData.selected.name === "prisoners" && typeof row.id === "string";
                        return (
                          <tr
                            key={String(row.id || idx)}
                            onClick={isPrisonerTbl ? () => router.push(`/prisoners/${row.id}/360`) : undefined}
                            className={`${isPrisonerTbl ? "hover:bg-[#EFF6FF]/60 cursor-pointer" : "hover:bg-[#F8FAFC]"}`}
                          >
                            {dbData.selected.columns.map((col) => {
                              const raw = row[col.name];
                              const text =
                                raw === null || raw === undefined
                                  ? "NULL"
                                  : typeof raw === "object"
                                  ? JSON.stringify(raw)
                                  : String(raw);
                              return (
                                <td
                                  key={col.name}
                                  title={text}
                                  className={`px-3 py-2 max-w-[240px] truncate whitespace-nowrap ${
                                    raw === null || raw === undefined ? "text-[#94A3B8] italic" : "text-[#0F172A]"
                                  }`}
                                >
                                  {text}
                                </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            </section>
          </div>
        </div>
      )}

      {/* USERS TAB */}
      {tab === "users" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-[15px] text-ink">Registered Accounts ({users.length})</h2>
            {isAdmin && (
              <button
                onClick={() => setShowUserForm((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-obsidian hover:bg-obsidian-soft text-white text-[13px] font-medium rounded-lg"
              >
                <Plus className="w-4 h-4 text-amberx" /> Register Officer
              </button>
            )}
          </div>

          {showUserForm && isAdmin && (
            <form onSubmit={registerUser} className="bg-white border border-canvas-border rounded-lg p-5 grid sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
              <input required value={uName} onChange={(e) => setUName(e.target.value)} placeholder="Full name" className="px-3 py-2 bg-canvas border border-canvas-border rounded-lg text-[13px]" />
              <input required type="email" value={uEmail} onChange={(e) => setUEmail(e.target.value)} placeholder="Official email" className="px-3 py-2 bg-canvas border border-canvas-border rounded-lg text-[13px]" />
              <input required type="password" minLength={8} value={uPass} onChange={(e) => setUPass(e.target.value)} placeholder="Password (min 8 chars)" className="px-3 py-2 bg-canvas border border-canvas-border rounded-lg text-[13px]" />
              <input value={uBadge} onChange={(e) => setUBadge(e.target.value)} placeholder="Badge / Service ID" className="px-3 py-2 bg-canvas border border-canvas-border rounded-lg text-[13px]" />
              <input value={uFacility} onChange={(e) => setUFacility(e.target.value)} placeholder="Facility / Unit" className="px-3 py-2 bg-canvas border border-canvas-border rounded-lg text-[13px]" />
              <select value={uRole} onChange={(e) => setURole(e.target.value)} className="px-3 py-2 bg-canvas border border-canvas-border rounded-lg text-[13px]">
                <option value="OFFICER">Officer</option>
                <option value="SUPERVISOR">Supervisor</option>
                <option value="AUDITOR">Auditor (Read-Only)</option>
                <option value="ADMIN">Administrator</option>
              </select>
              <div className="sm:col-span-2 lg:col-span-3 flex justify-end gap-2 pt-1">
                <button type="button" onClick={() => setShowUserForm(false)} className="px-3.5 py-2 text-[13px] border border-canvas-border rounded-lg">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-obsidian text-white text-[13px] font-medium rounded-lg">Create Account</button>
              </div>
            </form>
          )}

          <div className="bg-white border border-canvas-border rounded-lg overflow-x-auto">
            {users.length === 0 ? (
              <EmptyState icon={Users} title="No users registered" description="Register officers, supervisors, and auditors to assign roles and permissions." />
            ) : (
              <table className="w-full text-left text-[13px]">
                <thead className="bg-canvas text-[11px] uppercase tracking-wider text-ink-secondary border-b border-canvas-border">
                  <tr>
                    <th className="px-5 py-3 font-medium">Officer</th>
                    <th className="px-4 py-3 font-medium">Email</th>
                    <th className="px-4 py-3 font-medium">Badge</th>
                    <th className="px-4 py-3 font-medium">Role</th>
                    <th className="px-4 py-3 font-medium">Status</th>
                    <th className="px-5 py-3 font-medium text-right">Last Login</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-canvas-border">
                  {users.map((u) => (
                    <tr key={u.id} className="hover:bg-canvas/40">
                      <td className="px-5 py-3 font-medium text-ink">{u.full_name}</td>
                      <td className="px-4 py-3 text-ink-secondary">{u.email}</td>
                      <td className="px-4 py-3 font-mono text-[12px] text-ink-secondary">{u.badge_number || "—"}</td>
                      <td className="px-4 py-3"><span className="px-2 py-0.5 text-[11px] bg-canvas-subtle border border-canvas-border rounded-lg font-medium">{u.role.code}</span></td>
                      <td className="px-4 py-3">
                        <button
                          disabled={!isAdmin}
                          onClick={() => toggleUserActive(u)}
                          className={`text-[11px] font-medium px-2 py-0.5 rounded-lg border ${
                            u.is_active ? "bg-success-soft text-success-dark border-success/30" : "bg-critical-soft text-critical-dark border-critical/30"
                          } disabled:opacity-60`}
                        >
                          {u.is_active ? "ACTIVE" : "DISABLED"}
                        </button>
                      </td>
                      <td className="px-5 py-3 text-right text-[12px] text-ink-secondary">{formatDateTime(u.last_login_at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* AUDIO SOURCES TAB */}
      {tab === "sources" && (
        <div className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-[15px] text-ink">Authorised Audio Sources ({sources.length})</h2>
            {isAdmin && (
              <button
                onClick={() => setShowSourceForm((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-obsidian hover:bg-obsidian-soft text-white text-[13px] font-medium rounded-lg"
              >
                <Plus className="w-4 h-4 text-amberx" /> Register Source
              </button>
            )}
          </div>

          {showSourceForm && isAdmin && (
            <form onSubmit={registerSource} className="bg-white border border-canvas-border rounded-lg p-5 grid sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
              <input required value={sCode} onChange={(e) => setSCode(e.target.value)} placeholder="Source code (e.g. BOOTH-A1)" className="px-3 py-2 bg-canvas border border-canvas-border rounded-lg text-[13px] font-mono" />
              <input required value={sName} onChange={(e) => setSName(e.target.value)} placeholder="Display name" className="px-3 py-2 bg-canvas border border-canvas-border rounded-lg text-[13px]" />
              <input required value={sZone} onChange={(e) => setSZone(e.target.value)} placeholder="Facility zone / wing" className="px-3 py-2 bg-canvas border border-canvas-border rounded-lg text-[13px]" />
              <select value={sAdapter} onChange={(e) => setSAdapter(e.target.value)} className="px-3 py-2 bg-canvas border border-canvas-border rounded-lg text-[13px]">
                <option value="web_media_devices">Browser Mic (Consented)</option>
                <option value="sip_authorised_trunk">Authorised SIP Trunk</option>
                <option value="voip_authorised_bridge">Authorised VoIP Bridge</option>
              </select>
              <input required value={sAuthRef} onChange={(e) => setSAuthRef(e.target.value)} placeholder="Authorisation / Order Ref" className="px-3 py-2 bg-canvas border border-canvas-border rounded-lg text-[13px]" />
              <div className="flex items-center justify-end gap-2">
                <button type="button" onClick={() => setShowSourceForm(false)} className="px-3.5 py-2 text-[13px] border border-canvas-border rounded-lg">Cancel</button>
                <button type="submit" className="px-4 py-2 bg-obsidian text-white text-[13px] font-medium rounded-lg">Save Source</button>
              </div>
            </form>
          )}

          <div className="bg-white border border-canvas-border rounded-lg divide-y divide-canvas-border">
            {sources.length === 0 ? (
              <EmptyState
                icon={Radio}
                title="No authorised audio sources registered"
                description="Register a consented browser microphone or authorised telephony booth feed to link live monitoring sessions."
                actionLabel={isAdmin ? "Register Source" : undefined}
                onAction={isAdmin ? () => setShowSourceForm(true) : undefined}
              />
            ) : (
              sources.map((s) => (
                <div key={s.id} className="p-4 flex items-center justify-between gap-4">
                  <div>
                    <div className="text-[14px] font-semibold text-ink">{s.name}</div>
                    <div className="text-[12px] font-mono text-ink-secondary mt-0.5">
                      {s.code} · {s.facility_zone} · Ref: {s.authorisation_ref}
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <StatusBadge status={s.health_status} />
                    {isAdmin && (
                      <button onClick={() => deleteSource(s.id)} className="p-1.5 text-ink-tertiary hover:text-critical-dark" title="Remove source">
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* DETECTION RULES TAB */}
      {tab === "rules" && (
        <div className="space-y-4">
          {rules.some((r) => r.approval_status === "PROPOSED") && (
            <div className="bg-[#FFFAEB] border border-[#FEDF89] rounded-lg p-4 space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <h3 className="text-[13.5px] font-semibold text-[#B54708]">
                  Pending Code-Word &amp; False-Alarm Proposals ({rules.filter((r) => r.approval_status === "PROPOSED").length})
                </h3>
                <span className="text-[11px] text-[#B54708]">
                  Inactive until approved · false-alarm feedback never globally suppresses keywords
                </span>
              </div>
              <div className="space-y-2">
                {rules
                  .filter((r) => r.approval_status === "PROPOSED")
                  .map((r) => (
                    <div
                      key={r.id}
                      className="bg-white border border-[#FEDF89] rounded-lg p-3 flex flex-wrap items-center justify-between gap-3 text-[12.5px]"
                    >
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-canvas border border-canvas-border">
                            {r.rule_type === "FALSE_ALARM_NOTE" ? "False Alarm" : "Code-Word"}
                          </span>
                          <span className="font-semibold text-ink">“{r.phrase}”</span>
                          <span className="font-mono text-[11px] text-ink-secondary">{r.category_code} · {r.language_code}</span>
                        </div>
                        {r.proposal_note && (
                          <div className="text-[11.5px] text-ink-secondary mt-1">{r.proposal_note}</div>
                        )}
                      </div>
                      {canReviewRules && (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => reviewProposal(r.id, "APPROVED")}
                            className="px-2.5 py-1 bg-success text-white text-[11.5px] font-medium rounded-lg"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            onClick={() => reviewProposal(r.id, "REJECTED")}
                            className="px-2.5 py-1 bg-critical-soft border border-critical/30 text-critical-dark text-[11.5px] font-medium rounded-lg"
                          >
                            Reject
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
              </div>
            </div>
          )}

          {(isAdmin || canProposeRules) && (
            <form onSubmit={isAdmin ? addRule : handleProposeRule} className="bg-white border border-canvas-border rounded-lg p-4 flex flex-wrap items-center gap-3">
              <select value={newCat} onChange={(e) => setNewCat(e.target.value)} className="px-3 py-2 bg-canvas border border-canvas-border rounded-lg text-[13px]">
                {categories.filter((c) => c.code !== "ROUTINE").map((c) => (
                  <option key={c.code} value={c.code}>{c.name}</option>
                ))}
              </select>
              <select value={newLang} onChange={(e) => setNewLang(e.target.value)} className="px-3 py-2 bg-canvas border border-canvas-border rounded-lg text-[13px]">
                <option value="multi">Multi</option>
                <option value="en">EN</option>
                <option value="kn">KN</option>
                <option value="hi">HI</option>
                <option value="kn-en">KN-EN</option>
                <option value="hi-en">HI-EN</option>
              </select>
              <input
                value={newPhrase}
                onChange={(e) => setNewPhrase(e.target.value)}
                placeholder={isAdmin ? "Add contextual indicator phrase…" : "Propose phrase for supervisor review…"}
                className="flex-1 min-w-[200px] px-3 py-2 bg-canvas border border-canvas-border rounded-lg text-[13px]"
              />
              <button type="submit" className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-obsidian text-white text-[13px] font-medium rounded-lg">
                <Plus className="w-4 h-4 text-amberx" /> {isAdmin ? "Add Rule" : "Propose Rule"}
              </button>
            </form>
          )}
          <div className="bg-white border border-canvas-border rounded-lg overflow-x-auto">
            <table className="w-full text-left text-[13px]">
              <thead className="bg-canvas text-[11px] uppercase tracking-wider text-ink-secondary border-b border-canvas-border">
                <tr>
                  <th className="px-4 py-2.5">Category</th>
                  <th className="px-4 py-2.5">Lang</th>
                  <th className="px-4 py-2.5">Indicator Phrase</th>
                  <th className="px-4 py-2.5">Approval</th>
                  <th className="px-4 py-2.5">Weight</th>
                  <th className="px-4 py-2.5 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-canvas-border">
                {rules.map((r) => (
                  <tr key={r.id} className="hover:bg-canvas/40">
                    <td className="px-4 py-2.5 font-mono text-[12px] text-ink-secondary">{r.category_code}</td>
                    <td className="px-4 py-2.5 font-mono text-[12px] text-ink-secondary">{r.language_code}</td>
                    <td className="px-4 py-2.5 font-medium text-ink">{r.phrase}</td>
                    <td className="px-4 py-2.5 font-mono text-[11px]">
                      <span
                        className={`px-1.5 py-0.5 rounded-sm border ${
                          r.approval_status === "PROPOSED"
                            ? "bg-[#FFFAEB] text-[#B54708] border-[#FEDF89]"
                            : r.approval_status === "REJECTED"
                            ? "bg-critical-soft text-critical-dark border-critical/30"
                            : "bg-success-soft text-success-dark border-success/30"
                        }`}
                      >
                        {r.approval_status || "APPROVED"}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 tabular-nums">{r.weight.toFixed(2)}</td>
                    <td className="px-4 py-2.5 text-right space-x-2 whitespace-nowrap">
                      <button
                        disabled={!isAdmin}
                        onClick={() => toggleRule(r)}
                        className={`px-2 py-0.5 text-[11px] font-medium rounded-lg border ${
                          r.is_enabled ? "bg-success-soft text-success-dark border-success/30" : "bg-canvas-subtle text-ink-secondary border-canvas-border"
                        } disabled:opacity-60`}
                      >
                        {r.is_enabled ? "ON" : "OFF"}
                      </button>
                      {isAdmin && (
                        <button onClick={() => deleteRule(r.id)} className="text-ink-tertiary hover:text-critical-dark align-middle" title="Delete rule">
                          <Trash2 className="w-3.5 h-3.5 inline" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === "categories" && (
        <div className="bg-white border border-canvas-border rounded-lg divide-y divide-canvas-border">
          {categories.map((c) => (
            <div key={c.id} className="p-4 flex items-center justify-between gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-ink text-[14px]">{c.name}</span>
                  <span className="font-mono text-[11px] text-ink-secondary">{c.code}</span>
                </div>
                <p className="text-[12.5px] text-ink-secondary mt-0.5">{c.description}</p>
              </div>
              <PriorityBadge priority={c.default_priority} />
            </div>
          ))}
        </div>
      )}

      {tab === "roles" && (
        <div className="grid md:grid-cols-2 gap-4">
          {roles.map((r) => (
            <div key={r.id} className="bg-white border border-canvas-border rounded-lg p-5">
              <div className="flex items-center justify-between">
                <span className="text-[14px] font-semibold text-ink">{r.name}</span>
                <span className="font-mono text-[11px] text-amberx-dark">{r.code}</span>
              </div>
              <p className="text-[12.5px] text-ink-secondary mt-1">{r.description}</p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {r.permissions.map((p) => (
                  <span key={p} className="font-mono text-[11px] px-1.5 py-0.5 bg-canvas border border-canvas-border rounded-lg">
                    {p}
                  </span>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}

      {tab === "audit" && (
        <div className="bg-white border border-canvas-border rounded-lg overflow-x-auto">
          {auditLogs.length === 0 ? (
            <EmptyState icon={Users} title="No audit events yet" description="Sensitive officer actions and configuration updates will be logged here." />
          ) : (
            <table className="w-full text-left text-[12.5px]">
              <thead className="bg-canvas text-[11px] uppercase tracking-wider text-ink-secondary border-b border-canvas-border">
                <tr>
                  <th className="px-4 py-2.5">Timestamp</th>
                  <th className="px-4 py-2.5">Action</th>
                  <th className="px-4 py-2.5">Actor</th>
                  <th className="px-4 py-2.5">Resource</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-canvas-border">
                {auditLogs.map((l) => (
                  <tr key={l.id}>
                    <td className="px-4 py-2.5 whitespace-nowrap text-ink-secondary">{formatDateTime(l.created_at)}</td>
                    <td className="px-4 py-2.5 font-mono font-medium text-ink">{l.action}</td>
                    <td className="px-4 py-2.5 text-ink-secondary">{l.actor_email} ({l.actor_role})</td>
                    <td className="px-4 py-2.5 font-mono text-[11.5px] text-ink-tertiary">{l.resource_type}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {tab === "settings" && (
        <div className="bg-white border border-canvas-border rounded-lg divide-y divide-canvas-border">
          {settings.map((s) => (
            <div key={s.key} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <div className="font-mono text-[13px] font-semibold text-ink">{s.key}</div>
                <p className="text-[12px] text-ink-secondary">{s.description}</p>
              </div>
              <pre className="text-[11.5px] font-mono bg-canvas px-3 py-2 border border-canvas-border rounded-lg">
                {JSON.stringify(s.value)}
              </pre>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
