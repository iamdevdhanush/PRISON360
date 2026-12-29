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
  ClipboardList,
  Database,
  FileAudio,
  FileText,
  FolderLock,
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

type NavGroup = "Visits & Duty" | "Operations" | "Intelligence" | "Governance";

interface NavItem {
  href: string;
  label: string;
  icon: React.ElementType;
  group: NavGroup;
  roles?: string[];
  permission?: string;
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

const GROUP_ORDER: NavGroup[] = ["Operations", "Visits & Duty", "Intelligence", "Governance"];

const NAV_ITEMS: NavItem[] = [
  // Operations
  { href: "/", label: "Overview", icon: LayoutDashboard, group: "Operations", roles: ["SUPER_ADMIN", "ADMIN", "PRISON_ADMIN", "RECORDS_OFFICER", "MONITORING_OFFICER", "CASE_OFFICER", "SUPERVISOR", "OFFICER", "AUDITOR", "ANNOTATOR"] },
  { href: "/live", label: "Live Monitoring", icon: Radio, group: "Operations", permission: "live:monitor" },
  { href: "/recordings", label: "Recorded Audio", icon: FileAudio, group: "Operations", permission: "recordings:view" },

  // Visits & Duty Allotment (PR #1)
  { href: "/visits", label: "Visit Dashboard", icon: CalendarCheck, group: "Visits & Duty", roles: ["SUPER_ADMIN", "ADMIN"] },
  { href: "/visits/allot", label: "Book Visit (Allotment)", icon: ClipboardList, group: "Visits & Duty", roles: ["SUPER_ADMIN", "ADMIN"] },
  { href: "/visits/records", label: "Records & Shifts", icon: Database, group: "Visits & Duty", roles: ["SUPER_ADMIN", "ADMIN"] },
  { href: "/constable", label: "My Visit Assignments", icon: UserCheck, group: "Visits & Duty", roles: ["CONSTABLE"] },

  // Intelligence
  { href: "/intelligence", label: "AI Intelligence", icon: Sparkles, group: "Intelligence", roles: ["SUPER_ADMIN", "ADMIN", "PRISON_ADMIN", "MONITORING_OFFICER", "CASE_OFFICER", "SUPERVISOR", "OFFICER", "AUDITOR"] },
  { href: "/alerts", label: "AI Alerts", icon: Bell, group: "Intelligence", permission: "alerts:view" },
  { href: "/incidents", label: "Case Management", icon: ShieldAlert, group: "Intelligence", permission: "incidents:view" },
  { href: "/transcripts", label: "Transcript Explorer", icon: FileText, group: "Intelligence", permission: "recordings:view" },
  { href: "/annotations", label: "Annotation Studio", icon: ClipboardCheck, group: "Intelligence", permission: "annotations:view" },

  // Governance
  { href: "/prisoners", label: "Prisoner Management", icon: Users, group: "Governance", permission: "prisoners:view" },
  { href: "/evidence", label: "Evidence Vault", icon: FolderLock, group: "Governance", permission: "evidence:view" },
  { href: "/reports", label: "Reports", icon: BarChart3, group: "Governance", permission: "reports:view" },
  { href: "/admin", label: "Administration", icon: Settings, group: "Governance", permission: "*" },
  { href: "/audit-logs", label: "Audit Logs", icon: ScrollText, group: "Governance", permission: "audit:view" },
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
      <div className="min-h-screen bg-[#F6F5EF] flex items-center justify-center">
        <div className="flex items-center gap-2.5 text-sm text-[#153523] font-medium">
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
    <div className="flex flex-col h-full bg-[#0F2418] text-[#E6ECE7] border-r border-[#1F3D2B] select-none">
      <nav className="flex-1 overflow-y-auto px-2 py-2.5 space-y-2.5" aria-label="Primary navigation">
        {GROUP_ORDER.map((group) => {
          const items = visibleItems.filter((i) => i.group === group);
          if (items.length === 0) return null;
          return (
            <div key={group} className="space-y-0.5">
              <div className="px-3 pb-0.5 text-[9.5px] font-semibold uppercase tracking-[0.12em] text-[#8FA896]">
                {group}
              </div>
              {items.map((item) => {
                const Icon = item.icon;
                const isActive =
                  item.href === "/"
                    ? pathname === "/"
                    : item.href === "/visits"
                      ? pathname === "/visits"
                      : pathname.startsWith(item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    onClick={() => setMobileOpen(false)}
                    className={`flex items-center gap-2.5 px-3 py-1.5 text-[12.5px] rounded transition-colors ${
                      isActive
                        ? "bg-[#244934] text-white font-semibold border-l-2 border-[#E5B84B]"
                        : "text-[#D4E0D7] hover:bg-[#173323] hover:text-white border-l-2 border-transparent"
                    }`}
                  >
                    <Icon className={`w-3.5 h-3.5 shrink-0 ${isActive ? "text-[#E5B84B]" : "text-[#9FC0AA]"}`} />
                    <span className="truncate">{item.label}</span>
                  </Link>
                );
              })}
            </div>
          );
        })}
      </nav>

      {/* Compact Karnataka Prisons Footer */}
      <div className="shrink-0 border-t border-[#1D3B29] bg-[#0B1C12] px-4 py-2.5 text-center">
        <div className="font-display text-[12.5px] font-bold text-white tracking-tight leading-tight">
          Karnataka Prisons
        </div>
        <div className="text-[10px] text-[#9BB2A2] tracking-wide mt-0.5">
          Security · Reform · Rehabilitation
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen flex flex-col bg-[#F6F5EF] text-ink">
      {/* Top Karnataka Prisons Header */}
      <header className="h-16 bg-[#0F2619] text-white border-b border-[#244A34] sticky top-0 z-40 px-4 sm:px-6 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3.5 min-w-0 relative z-10">
          <button
            onClick={() => setMobileOpen(true)}
            className="lg:hidden p-1.5 text-[#D4E0D7] hover:text-white border border-[#2C553D] rounded"
            aria-label="Open navigation"
          >
            <Menu className="w-5 h-5" />
          </button>

          <Link href={roleCode === "CONSTABLE" ? "/constable" : "/"} className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-md bg-[#163625] border border-[#E5B84B]/40 flex items-center justify-center shrink-0">
              <Shield className="w-[18px] h-[18px] text-[#E5B84B]" strokeWidth={1.9} />
            </div>
            <div className="hidden sm:block leading-tight">
              <div className="text-[13px] font-semibold text-white tracking-tight">
                Government of Karnataka
              </div>
              <div className="text-[11px] text-[#B7C9BD]">Home Department – Prisons</div>
            </div>
          </Link>

          <div className="hidden sm:block h-8 w-px bg-[#2D543D] mx-1" />

          <div className="min-w-0">
            <div className="font-display text-[20px] font-extrabold tracking-tight leading-none">
              <span className="text-white">PRISON</span>
              <span className="text-[#E5B84B]">360</span>
            </div>
            <div className="text-[11px] text-[#C5D5CA] truncate mt-0.5 hidden md:block">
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
              className="relative p-2 text-[#DCE7DF] hover:text-white hover:bg-[#1E442E] rounded-full transition-colors"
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
              <div className="absolute right-0 mt-2 w-80 sm:w-96 bg-white text-[#17231B] border border-[#DCD8C8] rounded-lg shadow-xl z-50 overflow-hidden">
                <div className="px-4 py-2.5 bg-[#153523] text-white flex items-center justify-between gap-2">
                  <span className="text-[13px] font-semibold">Notifications ({unreadCount} unread)</span>
                  <div className="flex items-center gap-2">
                    {pushPerm === "default" && (
                      <button
                        type="button"
                        onClick={enableBrowserPush}
                        className="px-2 py-0.5 text-[10.5px] font-semibold bg-[#E5B84B] text-[#0F2619] rounded"
                      >
                        Enable Push
                      </button>
                    )}
                    {unreadCount > 0 && (
                      <button
                        type="button"
                        onClick={markAllRead}
                        className="text-[11.5px] text-[#E5B84B] hover:underline inline-flex items-center gap-1"
                      >
                        <CheckCheck className="w-3.5 h-3.5" /> Mark all read
                      </button>
                    )}
                  </div>
                </div>
                <div className="max-h-80 overflow-y-auto divide-y divide-[#ECE9DC]">
                  {notifications.length === 0 ? (
                    <div className="p-5 text-center text-[12.5px] text-[#5B6B5E]">
                      No notifications yet.
                    </div>
                  ) : (
                    notifications.map((n) => (
                      <div
                        key={n.id}
                        className={`p-3 text-[12.5px] ${n.is_read ? "bg-white" : "bg-[#FAF6E6]"}`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="font-semibold text-[#14291D]">{n.title}</div>
                          {!n.is_read && (
                            <button
                              type="button"
                              onClick={() => markRead(n.id)}
                              className="text-[11px] font-semibold text-[#184029] hover:underline shrink-0"
                            >
                              Mark read
                            </button>
                          )}
                        </div>
                        <p className="text-[#4C5D52] mt-1 leading-snug">{n.message}</p>
                        <div className="text-[10.5px] text-[#728075] mt-1">
                          {new Date(n.created_at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center gap-2.5 pl-3 border-l border-[#2B513B]">
            <div className="w-8 h-8 rounded-full bg-[#244934] border border-[#4C775D] flex items-center justify-center text-[#E6ECE7]">
              <User className="w-4 h-4" />
            </div>
            <div className="hidden sm:block leading-tight">
              <div className="text-[12.5px] font-semibold text-white">{user.full_name}</div>
              <div className="text-[10.5px] text-[#B5C8BB]">{roleCode}</div>
            </div>
            <button
              type="button"
              onClick={() => {
                logout();
                router.replace("/login");
              }}
              title="Sign out"
              aria-label="Sign out"
              className="p-1.5 text-[#C5D5CA] hover:text-white hover:bg-[#1E442E] rounded transition-colors"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </header>

      {/* Live Toast Popup */}
      {toast && (
        <div className="fixed bottom-4 right-4 z-50 max-w-sm bg-[#153523] text-white border border-[#E5B84B] rounded-lg shadow-2xl p-4">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2 text-[13px] font-bold text-[#E5B84B]">
              <Bell className="w-4 h-4 shrink-0" />
              <span>{toast.title}</span>
            </div>
            <button type="button" onClick={() => setToast(null)} className="text-[#C5D5CA] hover:text-white">
              <X className="w-4 h-4" />
            </button>
          </div>
          <p className="text-[12.5px] text-[#E6ECE7] mt-1.5 leading-snug">{toast.message}</p>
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
              className="fixed top-3 right-3 z-20 p-2 bg-[#0F2418] border border-[#2C553D] text-white rounded"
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
