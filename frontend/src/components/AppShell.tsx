"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Activity,
  BarChart3,
  Bell,
  CalendarCheck,
  CheckCheck,
  ClipboardCheck,
  FileAudio,
  History,
  LayoutDashboard,
  LogOut,
  Menu,
  Radio,
  Settings,
  Shield,
  ShieldAlert,
  UserCheck,
  Users,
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
  { href: "/live", label: "Live Monitoring", icon: Radio, group: "Operations", permission: "live:monitor" },
  { href: "/recordings", label: "Recorded Audio", icon: FileAudio, group: "Operations", permission: "recordings:view" },
  { href: "/recordings/visitor-history", label: "Visitor History", icon: History, group: "Operations", permission: "recordings:view", isSubItem: true },
  { href: "/visits", label: "Visits & Duty", icon: CalendarCheck, group: "Operations", roles: ["SUPER_ADMIN", "ADMIN"] },
  { href: "/constable", label: "My Assignments", icon: UserCheck, group: "Operations", roles: ["CONSTABLE"] },

  // Review
  { href: "/alerts", label: "AI Alerts", icon: Bell, group: "Review", permission: "alerts:view" },
  { href: "/incidents", label: "Case Management", icon: ShieldAlert, group: "Review", permission: "incidents:view" },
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

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, token, loading, logout, hasPermission } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);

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

  if (pathname === "/login" || isPublicCall) {
    return <>{children}</>;
  }

  if (loading || !user) {
    return (
      <div className="min-h-screen bg-[#F6F6F3] flex items-center justify-center">
        <div className="flex items-center gap-2.5 text-[13px] text-[#575B62] font-medium">
          <Activity className="w-4 h-4 animate-pulse text-[#141619]" />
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

  const sidebarContent = () => (
    <div className="flex flex-col h-full bg-[#ECECE7] border-r border-[#DEDED7] select-none">
      {/* Unified Brand Header inside Sidebar (eliminates jarring L-frame seam) */}
      <div className="h-14 px-4 flex items-center shrink-0 border-b border-[#DEDED7]/80">
        <Link
          href={roleCode === "CONSTABLE" ? "/constable" : "/"}
          onClick={() => setMobileOpen(false)}
          className="inline-flex items-center gap-2.5 group"
        >
          <span className="w-7 h-7 rounded-md bg-[#141619] text-[#E5E5DF] flex items-center justify-center shrink-0 shadow-[0_1px_2px_rgba(0,0,0,0.18)]">
            <Shield className="w-3.5 h-3.5 text-[#D4A843]" strokeWidth={2.2} />
          </span>
          <span className="font-display text-[15px] font-bold tracking-[-0.025em] leading-none text-[#141619]">
            PRISON<span className="text-[#9A7424]">360</span>
          </span>
        </Link>
      </div>

      {/* Navigation Links */}
      <nav className="flex-1 overflow-y-auto px-2.5 py-4 space-y-5" aria-label="Primary navigation">
        {GROUP_ORDER.map((group) => {
          const items = visibleItems.filter((i) => i.group === group);
          if (items.length === 0) return null;
          return (
            <div key={group} className="space-y-0.5">
              <div className="px-2.5 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.09em] text-[#7C8088]">
                {group}
              </div>
              {items.map((item) => {
                const Icon = item.icon;
                const isActive =
                  item.href === "/" || item.href === "/recordings"
                    ? pathname === item.href
                    : pathname.startsWith(item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => setMobileOpen(false)}
                    className={`flex items-center gap-2.5 ${item.isSubItem ? "pl-7 pr-2.5 py-[6px] text-[12px]" : "px-2.5 py-[7px] text-[13px]"} rounded-md transition-all ${
                      isActive
                        ? "bg-white text-[#141619] font-semibold shadow-[0_1px_2px_rgba(17,19,21,0.06)] border border-[#DFDFD8]"
                        : "text-[#4D5158] hover:bg-[#E2E2DC]/75 hover:text-[#141619] border border-transparent font-medium"
                    }`}
                  >
                    <Icon
                      className={`w-[15px] h-[15px] shrink-0 ${
                        isActive ? "text-[#141619]" : "text-[#7C8088]"
                      }`}
                      strokeWidth={isActive ? 2.1 : 1.8}
                    />
                    <span className="truncate">{item.label}</span>
                  </Link>
                );
              })}
            </div>
          );
        })}
      </nav>

      <div className="shrink-0 border-t border-[#DEDED7] px-4 py-3.5">
        <div className="text-[11px] font-semibold text-[#3C4047] tracking-tight">
          PRISON360
        </div>
        <div className="text-[10.5px] text-[#7C8088] mt-0.5 leading-snug">
          Officer verified oversight
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#F6F6F3] text-[#141619]">
      {/* Full-Height Unified Left Sidebar */}
      <aside className="hidden lg:block w-[232px] shrink-0 sticky top-0 h-screen z-30">
        {sidebarContent()}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-[244px] h-full shadow-2xl relative z-10">{sidebarContent()}</div>
          <div className="flex-1 bg-black/35 backdrop-blur-[1px]" onClick={() => setMobileOpen(false)} />
          <button
            onClick={() => setMobileOpen(false)}
            className="fixed top-3 right-3 z-20 p-2 bg-white border border-[#E2E2DB] text-[#141619] rounded-md shadow-sm"
            aria-label="Close navigation"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Right Workspace Column */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Minimal Frosted Top Utility Bar */}
        <header className="h-14 sticky top-0 z-20 px-4 sm:px-7 bg-[#F6F6F3]/85 backdrop-blur-md border-b border-[#E4E4DD] flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setMobileOpen(true)}
              className="lg:hidden p-1.5 text-[#4D5158] hover:text-[#141619] bg-white border border-[#E2E2DB] rounded-md"
              aria-label="Open navigation"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-2 text-[12.5px] min-w-0">
              <span className="text-[#7C8088] hidden sm:inline">{activeNav?.group || "Workspace"}</span>
              <span className="text-[#C8C8C0] hidden sm:inline">/</span>
              <span className="font-semibold text-[#141619] truncate">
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
                className="relative p-2 text-[#575B62] hover:text-[#141619] hover:bg-white border border-transparent hover:border-[#E2E2DB] rounded-md transition-colors cursor-pointer"
                title="Notifications"
                aria-label="Notifications"
              >
                <Bell className="w-4 h-4" />
                {unreadCount > 0 && (
                  <span className="absolute top-1 right-1 min-w-[15px] h-[15px] px-1 text-[9.5px] font-bold bg-[#B42318] text-white rounded-full flex items-center justify-center leading-none tabular-nums">
                    {unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className="absolute right-0 mt-2 w-80 sm:w-96 bg-white text-[#141619] border border-[#E2E2DB] rounded-xl shadow-[0_12px_32px_-8px_rgba(17,19,21,0.16)] z-50 overflow-hidden">
                  <div className="px-4 py-2.5 border-b border-[#ECECE7] flex items-center justify-between gap-2 bg-[#FAFAF8]">
                    <span className="text-[12.5px] font-semibold">Notifications ({unreadCount})</span>
                    <div className="flex items-center gap-2">
                      {pushPerm === "default" && (
                        <button
                          type="button"
                          onClick={enableBrowserPush}
                          className="px-2 py-0.5 text-[10.5px] font-semibold bg-[#141619] text-white rounded"
                        >
                          Enable Push
                        </button>
                      )}
                      {unreadCount > 0 && (
                        <button
                          type="button"
                          onClick={markAllRead}
                          className="text-[11px] font-medium text-[#575B62] hover:text-[#141619] inline-flex items-center gap-1"
                        >
                          <CheckCheck className="w-3.5 h-3.5" /> Mark all
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="max-h-80 overflow-y-auto divide-y divide-[#F0F0EC]">
                    {notifications.length === 0 ? (
                      <div className="p-6 text-center text-[12.5px] text-[#7C8088]">
                        You&apos;re all caught up.
                      </div>
                    ) : (
                      notifications.map((n) => (
                        <div
                          key={n.id}
                          className={`p-3.5 text-[12.5px] ${n.is_read ? "bg-white" : "bg-[#FAFAF6]"}`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="font-semibold text-[#141619]">{n.title}</div>
                            {!n.is_read && (
                              <button
                                type="button"
                                onClick={() => markRead(n.id)}
                                className="text-[11px] font-medium text-[#575B62] hover:text-[#141619] shrink-0"
                              >
                                Read
                              </button>
                            )}
                          </div>
                          <p className="text-[#575B62] mt-1 leading-snug">{n.message}</p>
                          <div className="text-[10.5px] text-[#8A8F98] mt-1 tabular-nums">
                            {new Date(n.created_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="h-5 w-px bg-[#DEDED7]" />

            {/* Clean Profile Chip */}
            <div className="flex items-center gap-2.5">
              <div className="w-7 h-7 rounded-full bg-[#141619] text-[#F4F4F1] text-[10.5px] font-semibold flex items-center justify-center shrink-0">
                {userInitials(user.full_name)}
              </div>
              <div className="hidden sm:block leading-tight">
                <div className="text-[12.5px] font-semibold text-[#141619]">{user.full_name}</div>
                <div className="text-[10px] font-medium text-[#7C8088] tracking-wide">{roleCode}</div>
              </div>
              <button
                type="button"
                onClick={() => {
                  logout();
                  router.replace("/login");
                }}
                title="Sign out"
                aria-label="Sign out"
                className="p-1.5 text-[#7C8088] hover:text-[#B42318] hover:bg-[#FEF3F2] rounded-md transition-colors cursor-pointer ml-0.5"
              >
                <LogOut className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        </header>

        <main className="flex-1 min-w-0 px-4 sm:px-7 py-6 max-w-[1440px] w-full mx-auto">
          {children}
        </main>
      </div>

      {/* Live Notification Toast */}
      {toast && (
        <div className="fixed left-4 right-4 sm:left-auto sm:right-5 bottom-5 z-50 sm:w-96 bg-[#141619] text-white border border-[#D4A843]/70 rounded-xl shadow-[0_18px_40px_-10px_rgba(0,0,0,0.45)] p-4 animate-p360-enter">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 text-[12.5px] font-semibold text-white">
              <span className="w-2 h-2 rounded-full bg-[#D4A843]" />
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
