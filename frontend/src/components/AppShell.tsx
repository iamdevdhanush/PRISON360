"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Activity,
  BarChart3,
  Bell,
  BookOpenText,
  CalendarCheck,
  CheckCheck,
  ClipboardCheck,
  FileAudio,
  History,
  LayoutDashboard,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  Radio,
  Settings,
  Shield,
  ShieldAlert,
  UserCheck,
  Users,
  Video,
  X,
} from "lucide-react";
import { apiFetch, WS_BASE } from "@/lib/api";
import { useAuth } from "@/lib/auth";

type NavGroup = "Operations" | "Review" | "Administration";

interface NavItem {
  href: string;
  label: string;
  icon: React.ElementType;
  group: NavGroup;
  roles?: string[];
  permission?: string;
  isSubItem?: boolean;
}

interface NotificationItem {
  id: string;
  user_id: string;
  assignment_id?: string | null;
  title: string;
  message: string;
  is_read: boolean;
  created_at: string;
}

const GROUP_ORDER: NavGroup[] = ["Operations", "Review", "Administration"];

const NAV_ITEMS: NavItem[] = [
  // Operations
  { href: "/", label: "Overview", icon: LayoutDashboard, group: "Operations", roles: ["SUPER_ADMIN", "ADMIN", "PRISON_ADMIN", "RECORDS_OFFICER", "MONITORING_OFFICER", "CASE_OFFICER", "SUPERVISOR", "OFFICER", "AUDITOR"] },
  { href: "/live", label: "Live Audio", icon: Radio, group: "Operations", permission: "live:monitor" },
  { href: "/cctv", label: "CCTV Monitor", icon: Video, group: "Operations", permission: "live:monitor" },
  { href: "/recordings", label: "Recorded Audio", icon: FileAudio, group: "Operations", permission: "recordings:view" },
  { href: "/recordings/visitor-history", label: "Visitor History", icon: History, group: "Operations", permission: "recordings:view", isSubItem: true },
  { href: "/visits", label: "Visits & Duty", icon: CalendarCheck, group: "Operations", roles: ["SUPER_ADMIN", "ADMIN"] },
  { href: "/constable", label: "My Assignments", icon: UserCheck, group: "Operations", roles: ["CONSTABLE"] },

  // Review
  { href: "/alerts", label: "AI Alerts", icon: Bell, group: "Review", permission: "alerts:view" },
  { href: "/incidents", label: "Case Management", icon: ShieldAlert, group: "Review", permission: "incidents:view" },
  { href: "/codewords", label: "Code-Word Intelligence", icon: BookOpenText, group: "Review", permission: "alerts:view" },
  { href: "/annotations", label: "Annotation Studio", icon: ClipboardCheck, group: "Review", roles: ["ANNOTATOR"] },

  // Administration
  { href: "/prisoners", label: "Prisoners", icon: Users, group: "Administration", permission: "prisoners:view" },
  { href: "/reports", label: "Reports", icon: BarChart3, group: "Administration", permission: "reports:view" },
  { href: "/admin", label: "Administration", icon: Settings, group: "Administration", permission: "*" },
];

function userInitials(name?: string): string {
  if (!name) return "U";
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function formatRoleLabel(code: string): string {
  if (!code) return "Officer";
  return code
    .toLowerCase()
    .split("_")
    .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ""))
    .join(" ");
}

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, token, loading, logout, hasPermission } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [collapsed, setCollapsed] = useState(false);
  const [pendingAlerts, setPendingAlerts] = useState<number>(0);
  const lastMetricsAtRef = useRef<number>(0);

  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      if (window.localStorage.getItem("p360_sidebar_collapsed") === "1") {
        setCollapsed(true);
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  const toggleCollapsed = useCallback(() => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem("p360_sidebar_collapsed", next ? "1" : "0");
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [notifOpen, setNotifOpen] = useState(false);
  const [toast, setToast] = useState<NotificationItem | null>(null);
  const [pushPerm, setPushPerm] = useState<string>("unsupported");
  const swRegRef = useRef<ServiceWorkerRegistration | null>(null);
  const reconnectAttemptRef = useRef(0);
  const seenIdsRef = useRef<Set<string>>(new Set());
  const initialLoadedRef = useRef(false);

  const triggerPopup = useCallback((incoming: NotificationItem) => {
    setToast(incoming);
    if (typeof navigator !== "undefined" && "vibrate" in navigator) {
      try {
        navigator.vibrate([250, 100, 250]);
      } catch {
        // ignore
      }
    }
    if (typeof window !== "undefined") {
      try {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (AudioCtx) {
          const ctx = new AudioCtx();
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = "sine";
          osc.frequency.setValueAtTime(880, ctx.currentTime);
          osc.frequency.setValueAtTime(1174.66, ctx.currentTime + 0.12);
          gain.gain.setValueAtTime(0.08, ctx.currentTime);
          gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.35);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start();
          osc.stop(ctx.currentTime + 0.36);
        }
      } catch {
        // ignore autoplay restrictions before user gesture
      }
    }
    if (typeof window !== "undefined" && "Notification" in window && Notification.permission === "granted") {
      if (swRegRef.current) {
        swRegRef.current
          .showNotification(incoming.title, {
            body: incoming.message,
            icon: "/icons/icon-192.png",
            badge: "/icons/icon-192.png",
          })
          .catch(() => {});
      } else {
        new Notification(incoming.title, { body: incoming.message, icon: "/icons/icon-192.png" });
      }
    }
    setTimeout(() => {
      setToast((curr) => (curr?.id === incoming.id ? null : curr));
    }, 10000);
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if ("Notification" in window) {
      setPushPerm(Notification.permission);
    }
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker
        .register("/sw.js")
        .then((reg) => {
          swRegRef.current = reg;
        })
        .catch(() => {});
    }
  }, []);

  async function enableBrowserPush() {
    if (typeof window === "undefined" || !("Notification" in window)) return;
    const perm = await Notification.requestPermission();
    setPushPerm(perm);
  }

  const loadNotifications = useCallback(() => {
    if (!token) return;
    apiFetch<NotificationItem[]>("/notifications")
      .then((list) => {
        const items = Array.isArray(list) ? list : [];
        setNotifications(items);
        if (!initialLoadedRef.current) {
          initialLoadedRef.current = true;
          items.forEach((n) => seenIdsRef.current.add(n.id));
          const latestUnread = items.find((n) => !n.is_read);
          if (latestUnread) triggerPopup(latestUnread);
        } else {
          const newlyArrived = items.filter((n) => !n.is_read && !seenIdsRef.current.has(n.id));
          items.forEach((n) => seenIdsRef.current.add(n.id));
          if (newlyArrived.length > 0) triggerPopup(newlyArrived[0]);
        }
      })
      .catch(() => {});
  }, [token, triggerPopup]);

  const isPublicCall = pathname.startsWith("/call/") || pathname.startsWith("/booth/");

  useEffect(() => {
    if (isPublicCall) return;
    if (!loading && !user && pathname !== "/login") {
      router.replace("/login");
    } else if (!loading && user && pathname === "/") {
      const role = (user.role?.code || "").toUpperCase();
      if (role === "CONSTABLE") router.replace("/constable");
    }
  }, [isPublicCall, loading, user, pathname, router]);

  useEffect(() => {
    if (isPublicCall || !token || !user) return;
    loadNotifications();

    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let closedByCleanup = false;
    let wsOpen = false;

    const connect = () => {
      if (closedByCleanup) return;
      ws = new WebSocket(`${WS_BASE}/ws/notifications?token=${encodeURIComponent(token)}`);
      ws.onopen = () => {
        wsOpen = true;
        reconnectAttemptRef.current = 0;
        loadNotifications();
      };
      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data);
          if (data?.type === "notification" && data.notification) {
            const incoming: NotificationItem = data.notification;
            seenIdsRef.current.add(incoming.id);
            setNotifications((prev) => {
              if (prev.some((n) => n.id === incoming.id)) return prev;
              return [incoming, ...prev];
            });
            lastMetricsAtRef.current = 0;
            triggerPopup(incoming);
            if (typeof window !== "undefined") {
              window.dispatchEvent(new CustomEvent("p360:notification", { detail: incoming }));
            }
          }
        } catch {
          // ignore malformed messages
        }
      };
      ws.onclose = () => {
        wsOpen = false;
        if (closedByCleanup) return;
        const delay = Math.min(2000 * Math.pow(2, reconnectAttemptRef.current), 15000);
        reconnectAttemptRef.current += 1;
        reconnectTimer = setTimeout(connect, delay);
      };
    };

    connect();
    const keepalive = setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: "ping" }));
        } catch {
          // ignore
        }
      }
    }, 25000);
    const pollTimer = setInterval(() => {
      if (!wsOpen && !document.hidden) {
        loadNotifications();
      }
    }, 8000);
    const onSync = () => loadNotifications();
    const onVisibility = () => {
      if (!document.hidden) loadNotifications();
    };
    window.addEventListener("p360:notifications-updated", onSync);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      closedByCleanup = true;
      clearInterval(keepalive);
      clearInterval(pollTimer);
      window.removeEventListener("p360:notifications-updated", onSync);
      document.removeEventListener("visibilitychange", onVisibility);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) ws.close();
    };
  }, [isPublicCall, token, user, loadNotifications, triggerPopup]);

  useEffect(() => {
    if (isPublicCall || !token || !user) return;
    if (!hasPermission("alerts:view")) return;
    const now = Date.now();
    // Throttle sidebar badge refresh so switching screens never triggers redundant API waterfalls
    if (now - lastMetricsAtRef.current < 15000) return;
    lastMetricsAtRef.current = now;
    let active = true;
    apiFetch<{ pending_officer_reviews?: number }>("/dashboard/metrics")
      .then((m) => {
        if (active && typeof m?.pending_officer_reviews === "number") {
          setPendingAlerts(m.pending_officer_reviews);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isPublicCall, token, user, pathname, hasPermission]);

  if (pathname === "/login" || isPublicCall) {
    return <>{children}</>;
  }

  if (loading || !user) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center">
        <div className="flex items-center gap-2.5 text-[13px] text-[#475569] font-medium">
          <Activity className="w-4 h-4 animate-pulse text-[#0F172A]" />
          Loading workspace…
        </div>
      </div>
    );
  }

  const roleCode = (user.role?.code || "").toUpperCase();
  const visibleItems = NAV_ITEMS.filter((item) => {
    if (item.roles && !item.roles.includes(roleCode)) return false;
    if (item.permission && !hasPermission(item.permission)) return false;
    return true;
  });
  const unreadCount = notifications.filter((n) => !n.is_read).length;

  const activeNav = NAV_ITEMS.find((item) =>
    item.href === "/" ? pathname === "/" : pathname.startsWith(item.href)
  );

  async function markRead(id: string) {
    try {
      await apiFetch(`/notifications/${id}/read`, { method: "POST" });
      setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, is_read: true } : n)));
    } catch {
      // ignore
    }
  }

  async function markAllRead() {
    try {
      await apiFetch("/notifications/read-all", { method: "POST" });
      setNotifications((prev) => prev.map((n) => ({ ...n, is_read: true })));
    } catch {
      // ignore
    }
  }

  const sidebarContent = (isCompact: boolean) => (
    <div className="flex flex-col h-full bg-white text-[#0F172A] border-r border-[#E2E8F0] select-none">
      {/* Clean Enterprise Brand Header — exact h-16 aligned with top bar */}
      <div className={`h-16 shrink-0 border-b border-[#E2E8F0] flex items-center ${isCompact ? "justify-center px-2" : "px-5"}`}>
        <Link
          href={roleCode === "CONSTABLE" ? "/constable" : "/"}
          onClick={() => setMobileOpen(false)}
          title="PRISON360 — Home"
          className={`flex items-center gap-3 group min-w-0 ${isCompact ? "justify-center" : ""}`}
        >
          <span className="w-9 h-9 rounded-xl bg-[#1D4ED8] text-white flex items-center justify-center shrink-0 shadow-[0_2px_6px_rgba(29,78,216,0.28)] transition group-hover:bg-[#1E40AF]">
            <Shield className="w-[18px] h-[18px] text-white" strokeWidth={2.2} />
          </span>
          {!isCompact && (
            <div className="min-w-0 leading-none">
              <div className="font-display text-[16px] font-bold tracking-[-0.025em] text-[#0F172A]">
                PRISON<span className="text-[#1D4ED8]">360</span>
              </div>
              <div className="text-[11px] font-medium text-[#64748B] mt-1 truncate">
                Karnataka Prisons
              </div>
            </div>
          )}
        </Link>
      </div>

      {/* Navigation Menu */}
      <nav
        className={`flex-1 overflow-y-auto py-4 scroll-smooth ${isCompact ? "px-2.5" : "px-3.5"}`}
        aria-label="Primary navigation"
      >
        {GROUP_ORDER.map((group, gIdx) => {
          const items = visibleItems.filter((i) => i.group === group && (!isCompact || !i.isSubItem));
          if (items.length === 0) return null;
          return (
            <div
              key={group}
              className={gIdx > 0 ? "mt-4 pt-4 border-t border-[#F1F5F9]" : ""}
            >
              {!isCompact && (
                <div className="px-3 pb-2 text-[11px] font-bold uppercase tracking-[0.09em] text-[#64748B]">
                  {group}
                </div>
              )}
              <div className="space-y-0.5">
                {items.map((item) => {
                  const Icon = item.icon;
                  const isActive =
                    item.href === "/"
                      ? pathname === "/"
                      : item.href === "/recordings"
                      ? pathname === "/recordings" ||
                        (pathname.startsWith("/recordings/") && !pathname.startsWith("/recordings/visitor-history"))
                      : pathname.startsWith(item.href);
                  const showAlertBadge = item.href === "/alerts" && pendingAlerts > 0;

                  if (item.isSubItem && !isCompact) {
                    return (
                      <div key={item.href} className="ml-[20px] pl-3 border-l border-[#E2E8F0]">
                        <Link
                          href={item.href}
                          prefetch={true}
                          onClick={() => setMobileOpen(false)}
                          className={`flex items-center gap-2.5 min-h-[34px] px-2.5 py-1.5 rounded-lg text-[13.5px] transition-colors duration-75 ${
                            isActive
                              ? "bg-[#EFF6FF] text-[#1D4ED8] font-bold"
                              : "text-[#475569] hover:bg-[#F8FAFC] hover:text-[#0F172A] font-medium"
                          }`}
                        >
                          <Icon
                            className={`w-3.5 h-3.5 shrink-0 ${
                              isActive ? "text-[#1D4ED8]" : "text-[#94A3B8]"
                            }`}
                            strokeWidth={isActive ? 2.1 : 1.8}
                          />
                          <span className="truncate">{item.label}</span>
                        </Link>
                      </div>
                    );
                  }

                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      prefetch={true}
                      onClick={() => setMobileOpen(false)}
                      title={isCompact ? item.label : undefined}
                      className={`relative flex items-center ${isCompact ? "justify-center h-10 w-10 mx-auto px-0" : "justify-between gap-2.5 h-10 px-3"} rounded-lg text-[14.5px] transition-colors duration-75 ${
                        isActive
                          ? "bg-[#EFF6FF] text-[#1D4ED8] font-bold"
                          : "text-[#334155] hover:bg-[#F1F5F9] hover:text-[#0F172A] font-medium"
                      }`}
                    >
                      {isActive && (
                        <span
                          aria-hidden="true"
                          className={`absolute top-2 bottom-2 w-[3px] rounded-r bg-[#1D4ED8] ${isCompact ? "-left-2.5" : "left-0"}`}
                        />
                      )}
                      <span className="flex items-center gap-3 min-w-0">
                        <Icon
                          className={`w-[17px] h-[17px] shrink-0 transition-colors ${
                            isActive ? "text-[#1D4ED8]" : "text-[#64748B]"
                          }`}
                          strokeWidth={isActive ? 2.15 : 1.8}
                        />
                        {!isCompact && <span className="truncate">{item.label}</span>}
                      </span>
                      {showAlertBadge && !isCompact && (
                        <span className="px-2 py-0.5 rounded-full bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] text-[10.5px] font-semibold tabular-nums leading-none shrink-0">
                          {pendingAlerts > 99 ? "99+" : pendingAlerts}
                        </span>
                      )}
                      {showAlertBadge && isCompact && (
                        <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-[#DC2626] ring-2 ring-white" />
                      )}
                    </Link>
                  );
                })}
              </div>
            </div>
          );
        })}
      </nav>

      {/* Clean Minimal Department Footer */}
      {!isCompact ? (
        <div className="shrink-0 border-t border-[#E2E8F0] px-5 py-3.5 bg-[#F8FAFC]">
          <div className="text-[11.5px] font-semibold text-[#0F172A] tracking-tight">
            Government of Karnataka
          </div>
          <div className="text-[10.5px] text-[#64748B] mt-0.5">
            Home Department · Prisons
          </div>
        </div>
      ) : (
        <div className="shrink-0 border-t border-[#E2E8F0] py-3.5 flex justify-center bg-[#F8FAFC]" title="Government of Karnataka">
          <span className="text-[10px] font-bold tracking-widest text-[#64748B]">KA</span>
        </div>
      )}
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#F8FAFC] text-[#0F172A]">
      {/* Collapsible Enterprise White Sidebar */}
      <aside
        className={`hidden lg:block shrink-0 sticky top-0 h-screen z-30 transition-[width] duration-200 ease-out ${
          collapsed ? "w-[68px]" : "w-[252px]"
        }`}
      >
        {sidebarContent(collapsed)}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-[260px] h-full shadow-2xl relative z-10">{sidebarContent(false)}</div>
          <div className="flex-1 bg-[#0F172A]/40 backdrop-blur-[2px]" onClick={() => setMobileOpen(false)} />
          <button
            onClick={() => setMobileOpen(false)}
            className="fixed top-4 right-4 z-20 p-2 bg-white border border-[#E2E8F0] text-[#0F172A] rounded-lg shadow-sm"
            aria-label="Close navigation"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Right Workspace Column */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Crisp Executive Top Bar — exact h-16 */}
        <header className="h-16 sticky top-0 z-20 px-4 sm:px-7 bg-white/[0.94] backdrop-blur-md border-b border-[#E2E8F0] flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setMobileOpen(true)}
              className="lg:hidden p-2 text-[#475569] hover:text-[#0F172A] bg-white border border-[#E2E8F0] rounded-lg"
              aria-label="Open navigation"
            >
              <Menu className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={toggleCollapsed}
              className="hidden lg:inline-flex p-1.5 text-[#64748B] hover:text-[#1D4ED8] hover:bg-[#EFF6FF] rounded-lg transition cursor-pointer"
              title={collapsed ? "Expand sidebar" : "Collapse sidebar"}
              aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
            >
              {collapsed ? (
                <PanelLeftOpen className="w-[18px] h-[18px]" />
              ) : (
                <PanelLeftClose className="w-[18px] h-[18px]" />
              )}
            </button>
            <div className="h-5 w-px bg-[#E2E8F0] hidden lg:block" />
            <div className="flex items-center gap-2 text-[13px] min-w-0">
              <span className="text-[#64748B] font-medium hidden sm:inline">
                {activeNav?.group || "Workspace"}
              </span>
              <span className="text-[#CBD5E1] hidden sm:inline">/</span>
              <span className="font-semibold text-[#0F172A] truncate">
                {activeNav?.label || "PRISON360"}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {/* Notification Bell */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setNotifOpen((o) => !o)}
                className="relative p-2 text-[#475569] hover:text-[#0F172A] hover:bg-white border border-transparent hover:border-[#E2E8F0] rounded-md transition-colors cursor-pointer"
                title="Notifications"
                aria-label="Notifications"
              >
                <Bell className="w-4 h-4" />
                {unreadCount > 0 && (
                  <span className="absolute top-1 right-1 min-w-[15px] h-[15px] px-1 text-[9.5px] font-bold bg-[#DC2626] text-white rounded-full flex items-center justify-center leading-none tabular-nums">
                    {unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className="absolute right-0 mt-2 w-80 sm:w-96 bg-white text-[#0F172A] border border-[#E2E8F0] rounded-xl shadow-[0_12px_32px_-8px_rgba(17,19,21,0.16)] z-50 overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-[#E2E8F0] flex items-center justify-between gap-2 bg-[#F8FAFC]">
                    <span className="text-[12.5px] font-semibold">Notifications ({unreadCount})</span>
                    <div className="flex items-center gap-2">
                      {pushPerm === "default" && (
                        <button
                          type="button"
                          onClick={enableBrowserPush}
                          className="px-2 py-0.5 text-[10.5px] font-semibold bg-[#0F172A] text-white rounded"
                        >
                          Enable Push
                        </button>
                      )}
                      {unreadCount > 0 && (
                        <button
                          type="button"
                          onClick={markAllRead}
                          className="text-[11px] font-medium text-[#475569] hover:text-[#0F172A] inline-flex items-center gap-1"
                        >
                          <CheckCheck className="w-3.5 h-3.5" /> Mark all
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="max-h-80 overflow-y-auto divide-y divide-[#F1F5F9]">
                    {notifications.length === 0 ? (
                      <div className="p-6 text-center text-[12.5px] text-[#64748B]">
                        You&apos;re all caught up.
                      </div>
                    ) : (
                      notifications.map((n) => (
                        <div
                          key={n.id}
                          className={`p-3.5 text-[12.5px] ${n.is_read ? "bg-white" : "bg-[#EFF6FF]"}`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="font-semibold text-[#0F172A]">{n.title}</div>
                            {!n.is_read && (
                              <button
                                type="button"
                                onClick={() => markRead(n.id)}
                                className="text-[11px] font-medium text-[#475569] hover:text-[#0F172A] shrink-0"
                              >
                                Read
                              </button>
                            )}
                          </div>
                          <p className="text-[#475569] mt-1 leading-snug">{n.message}</p>
                          <div className="text-[10.5px] text-[#64748B] mt-1 tabular-nums">
                            {new Date(n.created_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="h-5 w-px bg-[#E2E8F0]" />

            {/* Clean Profile Chip */}
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-full bg-[#1D4ED8] text-white text-[11px] font-semibold flex items-center justify-center shrink-0">
                {userInitials(user.full_name)}
              </div>
              <div className="hidden sm:block leading-tight">
                <div className="text-[13.5px] font-bold text-[#0F172A]">{user.full_name}</div>
                <div className="text-[11px] font-medium text-[#64748B]">{formatRoleLabel(roleCode)}</div>
              </div>
              <button
                type="button"
                onClick={() => {
                  logout();
                  router.replace("/login");
                }}
                title="Sign out"
                aria-label="Sign out"
                className="p-2 text-[#64748B] hover:text-[#DC2626] hover:bg-[#FEF3F2] rounded-lg transition-colors cursor-pointer ml-0.5"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 min-w-0 px-5 sm:px-8 py-6 max-w-[1600px] w-full mx-auto">
          {children}
        </main>
      </div>

      {/* Live Notification Toast */}
      {toast && (
        <div className="fixed left-4 right-4 sm:left-auto sm:right-5 bottom-5 z-50 sm:w-96 bg-[#0F172A] text-white border border-white/10 rounded-xl shadow-[0_18px_40px_-10px_rgba(0,0,0,0.4)] p-4 animate-p360-enter">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 text-[12.5px] font-semibold text-white">
              <span className="w-2 h-2 rounded-full bg-[#60A5FA]" />
              <span>{toast.title}</span>
            </div>
            <button type="button" onClick={() => setToast(null)} className="text-white/50 hover:text-white">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <p className="text-[12px] text-white/75 mt-1.5 leading-snug">{toast.message}</p>
        </div>
      )}
    </div>
  );
}
