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
  ScrollText,
  Settings,
  Shield,
  ShieldAlert,
  Sparkles,
  User,
  UserCheck,
  Users,
  X,
} from "lucide-react";
import { apiFetch, WS_BASE } from "@/lib/api";
import { useAuth } from "@/lib/auth";
import { SidebarMotif } from "@/components/ui/AbstractPattern";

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
  { href: "/", label: "Dashboard", icon: LayoutDashboard, group: "Operations", roles: ["SUPER_ADMIN", "ADMIN", "PRISON_ADMIN", "RECORDS_OFFICER", "MONITORING_OFFICER", "CASE_OFFICER", "SUPERVISOR", "OFFICER", "AUDITOR"] },
  { href: "/recordings", label: "Recorded Audio Analysis", icon: FileAudio, group: "Operations", permission: "recordings:view" },
  { href: "/recordings/visitor-history", label: "Visitor History", icon: History, group: "Operations", permission: "recordings:view", isSubItem: true },
  { href: "/live", label: "Live Call Monitoring", icon: Radio, group: "Operations", permission: "live:monitor" },
  { href: "/intelligence", label: "Conversation Intelligence", icon: Sparkles, group: "Operations", roles: ["SUPER_ADMIN", "ADMIN", "PRISON_ADMIN", "MONITORING_OFFICER", "CASE_OFFICER", "SUPERVISOR", "OFFICER", "AUDITOR"] },
  { href: "/visits", label: "Visits & Duty", icon: CalendarCheck, group: "Operations", roles: ["SUPER_ADMIN", "ADMIN"] },
  { href: "/constable", label: "My Visit Assignments", icon: UserCheck, group: "Operations", roles: ["CONSTABLE"] },

  // Review
  { href: "/alerts", label: "Alerts", icon: Bell, group: "Review", permission: "alerts:view" },
  { href: "/incidents", label: "Case Management", icon: ShieldAlert, group: "Review", permission: "incidents:view" },
  { href: "/annotations", label: "Annotation Studio", icon: ClipboardCheck, group: "Review", roles: ["ANNOTATOR"] },

  // Administration
  { href: "/prisoners", label: "Prisoners", icon: Users, group: "Administration", permission: "prisoners:view" },
  { href: "/reports", label: "Reports", icon: BarChart3, group: "Administration", permission: "reports:view" },
  { href: "/audit-logs", label: "Audit Logs", icon: ScrollText, group: "Administration", permission: "audit:view" },
  { href: "/admin", label: "Settings", icon: Settings, group: "Administration", permission: "*" },
];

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
        navigator.vibrate([200, 100, 200]);
      } catch {
        // ignore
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
    }, 7000);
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

  const isPublicCall = pathname.startsWith("/call/");

  useEffect(() => {
    if (isPublicCall) return;
    if (!loading && !user && pathname !== "/login") {
      router.replace("/login");
    } else if (!loading && user && pathname === "/") {
      const role = (user.role?.code || "").toUpperCase();
      if (role === "CONSTABLE") router.replace("/constable");
    }
  }, [isPublicCall, loading, user, pathname, router]);

  // Initial fetch + auto-reconnecting WebSocket for live notifications
  useEffect(() => {
    if (isPublicCall || !token || !user) return;
    loadNotifications();

    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let closedByCleanup = false;

    const connect = () => {
      if (closedByCleanup) return;
      ws = new WebSocket(`${WS_BASE}/ws/notifications?token=${encodeURIComponent(token)}`);
      ws.onopen = () => {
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
          }
        } catch {
          // ignore malformed messages
        }
      };
      ws.onclose = () => {
        if (closedByCleanup) return;
        const delay = Math.min(1000 * Math.pow(2, reconnectAttemptRef.current), 10000);
        reconnectAttemptRef.current += 1;
        reconnectTimer = setTimeout(connect, delay);
      };
    };

    connect();
    const pollTimer = setInterval(loadNotifications, 5000);
    return () => {
      closedByCleanup = true;
      clearInterval(pollTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (ws) ws.close();
    };
  }, [isPublicCall, token, user, loadNotifications]);

  if (pathname === "/login" || isPublicCall) {
    return <>{children}</>;
  }

  if (loading || !user) {
    return (
      <div className="min-h-screen bg-[#F6F6F4] flex items-center justify-center">
        <div className="flex items-center gap-2.5 text-sm text-[#0A0A0A] font-medium">
          <Activity className="w-4 h-4 animate-pulse" />
          Loading PRISON360…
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
    <div className="relative flex flex-col h-full bg-[#000000] text-[#F0F0F0] border-r border-[#1C1C1C] select-none overflow-hidden">
      <SidebarMotif className="absolute bottom-8 left-0 w-full h-[260px] opacity-80" />
      <nav className="relative z-10 flex-1 overflow-y-auto px-2.5 py-3 space-y-3" aria-label="Primary navigation">
        {GROUP_ORDER.map((group) => {
          const items = visibleItems.filter((i) => i.group === group);
          if (items.length === 0) return null;
          return (
            <div key={group} className="space-y-0.5">
              <div className="px-3 pb-0.5 text-[9.5px] font-semibold uppercase tracking-[0.12em] text-[#8A8A8A]">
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
                    className={`flex items-center gap-2.5 ${item.isSubItem ? "pl-7 pr-3 py-1 text-[12px]" : "px-3 py-1.5 text-[12.5px]"} rounded transition-colors ${
                      isActive
                        ? "bg-[#171717] text-white font-semibold border-l-2 border-[#D4A843]"
                        : "text-[#D4D4D4] hover:bg-[#141414] hover:text-white border-l-2 border-transparent"
                    }`}
                  >
                    <Icon className={`w-3.5 h-3.5 shrink-0 ${isActive ? "text-[#D4A843]" : "text-[#A3A3A3]"}`} />
                    <span className="truncate">{item.label}</span>
                  </Link>
                );
              })}
            </div>
          );
        })}
      </nav>

      {/* Compact Karnataka Prisons Footer */}
      <div className="relative z-10 shrink-0 border-t border-[#1C1C1C] bg-[#000000]/90 px-4 py-3 text-center backdrop-blur-[2px]">
        <div className="font-display text-[12px] font-bold text-white tracking-tight leading-tight">
          Karnataka Prisons
        </div>
        <div className="text-[10px] text-[#A3A3A3] tracking-wide mt-0.5">
          Security · Reform · Rehabilitation
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex flex-col bg-canvas-editorial text-ink">
      {/* Top Karnataka Prisons Header */}
      <header className="h-16 bg-[#000000] text-white border-b border-[#1F1F1F] sticky top-0 z-40 px-4 sm:px-6 flex items-center justify-between gap-4 relative">
        <div
          aria-hidden="true"
          className="absolute inset-x-0 bottom-0 h-[1.5px] bg-gradient-to-r from-[#D4A843]/55 via-[#262626] to-transparent pointer-events-none"
        />
        <div className="flex items-center gap-3.5 min-w-0 relative z-10">
          <button
            onClick={() => setMobileOpen(true)}
            className="lg:hidden p-1.5 text-[#D4D4D4] hover:text-white border border-[#2E2E2E] rounded"
            aria-label="Open navigation"
          >
            <Menu className="w-5 h-5" />
          </button>

          <Link href={roleCode === "CONSTABLE" ? "/constable" : "/"} className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-md bg-[#141414] border border-[#D4A843]/40 flex items-center justify-center shrink-0">
              <Shield className="w-[18px] h-[18px] text-[#D4A843]" strokeWidth={1.9} />
            </div>
            <div className="hidden sm:block leading-tight">
              <div className="text-[13px] font-semibold text-white tracking-tight">
                Government of Karnataka
              </div>
              <div className="text-[11px] text-[#A3A3A3]">Home Department – Prisons</div>
            </div>
          </Link>

          <div className="hidden sm:block h-8 w-px bg-[#262626] mx-1" />

          <div className="min-w-0">
            <div className="font-display text-[20px] font-extrabold tracking-tight leading-none">
              <span className="text-white">PRISON</span>
              <span className="text-[#D4A843]">360</span>
            </div>
            <div className="text-[11px] text-[#D4D4D4] truncate mt-0.5 hidden md:block">
              Voice Intelligence &amp; Visit Operations
            </div>
          </div>
        </div>

        {/* Right Header Controls */}
        <div className="flex items-center gap-3 shrink-0 relative z-20">
          {/* Notification Bell + Dropdown */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setNotifOpen((o) => !o)}
              className="relative p-2 text-[#E5E5E5] hover:text-white hover:bg-[#1A1A1A] rounded-full transition-colors"
              title="Notifications"
              aria-label="Notifications"
            >
              <Bell className="w-5 h-5" />
              {unreadCount > 0 && (
                <span className="absolute top-1 right-1 min-w-4 h-4 px-1 text-[10px] font-bold bg-[#C63838] text-white rounded-full flex items-center justify-center leading-none tabular-nums">
                  {unreadCount}
                </span>
              )}
            </button>

            {notifOpen && (
              <div className="absolute right-0 mt-2 w-80 sm:w-96 bg-white text-[#0A0A0A] border border-[#E0E0DA] rounded-lg shadow-xl z-50 overflow-hidden">
                <div className="px-4 py-2.5 bg-[#0A0A0A] text-white flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold">Notifications ({unreadCount} unread)</span>
                  <div className="flex items-center gap-2">
                    {pushPerm === "default" && (
                      <button
                        type="button"
                        onClick={enableBrowserPush}
                        className="px-2 py-0.5 text-[10.5px] font-semibold bg-[#D4A843] text-[#000000] rounded"
                      >
                        Enable Push
                      </button>
                    )}
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        onClick={markAllRead}
                        className="text-[11.5px] text-[#D4A843] hover:underline inline-flex items-center gap-1"
                      >
                        <CheckCheck className="w-3.5 h-3.5" /> Mark all read
                      </button>
                    )}
                  </div>
                </div>
                <div className="max-h-80 overflow-y-auto divide-y divide-[#ECE9DC]">
                  {notifications.length === 0 ? (
                    <div className="p-5 text-center text-[12.5px] text-[#525252]">
                      No notifications yet.
                    </div>
                  ) : (
                    notifications.map((n) => (
                      <div
                        key={n.id}
                        className={`p-3 text-[12.5px] ${n.is_read ? "bg-white" : "bg-[#F5F5F3]"}`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="font-semibold text-[#0A0A0A]">{n.title}</div>
                          {!n.is_read && (
                            <button
                              type="button"
                              onClick={() => markRead(n.id)}
                              className="text-[11px] font-semibold text-[#0A0A0A] hover:underline shrink-0"
                            >
                              Mark read
                            </button>
                          )}
                        </div>
                        <p className="text-[#4C5D52] mt-1 leading-snug">{n.message}</p>
                        <div className="text-[10.5px] text-[#737373] mt-1">
                          {new Date(n.created_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2.5 pl-3 border-l border-[#262626]">
            <div className="w-8 h-8 rounded-full bg-[#171717] border border-[#333333] flex items-center justify-center text-[#F0F0F0]">
              <User className="w-4 h-4" />
            </div>
            <div className="hidden sm:block leading-tight">
              <div className="text-[12.5px] font-semibold text-white">{user.full_name}</div>
              <div className="text-[10.5px] text-[#B5B5B5]">{roleCode}</div>
            </div>
            <button
              type="button"
              onClick={() => {
                logout();
                router.replace("/login");
              }}
              title="Sign out"
              aria-label="Sign out"
              className="p-1.5 text-[#D4D4D4] hover:text-white hover:bg-[#1A1A1A] rounded transition-colors"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Live Toast Popup */}
      {toast && (
        <div className="fixed bottom-4 right-4 z-50 max-w-sm bg-[#0A0A0A] text-white border border-[#D4A843] rounded-lg shadow-2xl p-4">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 text-[13px] font-bold text-[#D4A843]">
              <Bell className="w-4 h-4 shrink-0" />
              <span>{toast.title}</span>
            </div>
            <button type="button" onClick={() => setToast(null)} className="text-[#D4D4D4] hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
          <p className="text-[12.5px] text-[#F0F0F0] mt-1.5 leading-snug">{toast.message}</p>
        </div>
      )}

      <div className="flex-1 flex min-w-0">
        <aside className="hidden lg:block w-[248px] shrink-0 sticky top-16 h-[calc(100vh-4rem)] z-30">
          {sidebarContent()}
        </aside>

        {mobileOpen && (
          <div className="fixed inset-0 z-50 lg:hidden flex">
            <div className="w-[252px] h-full shadow-2xl relative z-10">{sidebarContent()}</div>
            <div className="flex-1 bg-black/60" onClick={() => setMobileOpen(false)} />
            <button
              onClick={() => setMobileOpen(false)}
              className="fixed top-3 right-3 z-20 p-2 bg-[#050505] border border-[#2E2E2E] text-white rounded"
              aria-label="Close navigation"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        )}

        <main className="flex-1 min-w-0 px-4 sm:px-6 lg:px-7 py-5 max-w-[1480px] w-full mx-auto">
          {children}
        </main>
      </div>
    </div>
  );
}
