function isDirectBackendHost(host: string): boolean {
  // Match RFC1918 LAN IPs plus any raw IPv4 address (e.g., 172.40.x.x hotspot/campus Wi-Fi)
  // so phone/tablet browsers hitting :3000 connect HTTP & WebSockets directly to :8000.
  return (
    /^\d{1,3}(\.\d{1,3}){3}$/.test(host) ||
    /^192\.168\.\d+\.\d+$/.test(host) ||
    /^10\.\d+\.\d+\.\d+$/.test(host) ||
    /^172\.\d+\.\d+\.\d+$/.test(host)
  );
}

function resolveApiBase(): string {
  const envUrl = process.env.NEXT_PUBLIC_API_BASE_URL?.trim();
  if (envUrl) return envUrl.replace(/\/+$/, "");
  if (typeof window !== "undefined") {
    const host = window.location.hostname;
    if (host === "localhost" || host === "127.0.0.1") {
      // Use 127.0.0.1 directly to avoid Windows IPv6 ::1 fallback stalls (~2s) when uvicorn binds IPv4.
      return "http://127.0.0.1:8000/api/v1";
    }
    if (isDirectBackendHost(host) && window.location.port === "3000") {
      return `${window.location.protocol}//${host}:8000/api/v1`;
    }
    // Public HTTPS host (e.g., Cloudflare Tunnel / reverse proxy): use same-origin path
    return `${window.location.origin}/api/v1`;
  }
  return "http://127.0.0.1:8000/api/v1";
}

function resolveWsBase(): string {
  const envUrl = process.env.NEXT_PUBLIC_WS_BASE_URL?.trim();
  if (envUrl) return envUrl.replace(/\/+$/, "");
  if (typeof window !== "undefined") {
    const host = window.location.hostname;
    const wsProto = window.location.protocol === "https:" ? "wss:" : "ws:";
    if (host === "localhost" || host === "127.0.0.1") {
      return "ws://127.0.0.1:8000/api/v1";
    }
    if (isDirectBackendHost(host) && window.location.port === "3000") {
      return `${wsProto}//${host}:8000/api/v1`;
    }
    // Public HTTPS host (e.g., Cloudflare Tunnel / reverse proxy): use same-origin WSS
    return `${wsProto}//${window.location.host}/api/v1`;
  }
  return "ws://127.0.0.1:8000/api/v1";
}

export const API_BASE = resolveApiBase();
export const WS_BASE = resolveWsBase();

export function applyTunnelHeaders(headers: Headers): Headers {
  // Pinggy free tunnels serve an HTML interstitial warning page to browsers on cross-origin
  // requests (breaking CORS with "Failed to fetch") unless X-Pinggy-No-Screen is sent.
  if (API_BASE.includes("pinggy")) {
    headers.set("X-Pinggy-No-Screen", "1");
  }
  return headers;
}

export function tunnelHeaders(): Record<string, string> {
  return API_BASE.includes("pinggy") ? { "X-Pinggy-No-Screen": "1" } : {};
}

export const TOKEN_STORAGE_KEY = "prison360_access_token";

export function getStoredToken(): string | null {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setStoredToken(token: string | null): void {
  if (typeof window === "undefined") return;
  if (token) {
    window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } else {
    window.localStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

export async function apiFetch<T>(
  path: string,
  options: RequestInit = {}
): Promise<T> {
  const token = getStoredToken();
  const headers = new Headers(options.headers || {});
  applyTunnelHeaders(headers);
  if (token && !headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${token}`);
  }
  if (!(options.body instanceof FormData) && options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
    cache: "no-store",
  });

  if (!res.ok) {
    let detail = `Request failed (${res.status})`;
    try {
      const json = await res.json();
      detail = json.detail || json.message || detail;
    } catch {
      // ignore json parse failure
    }
    throw new ApiError(detail, res.status);
  }

  const text = await res.text();
  if (!text) return undefined as T;
  return JSON.parse(text) as T;
}

export function protectedAudioUrl(recordingId: string): string {
  const token = getStoredToken();
  return `${API_BASE}/recordings/${recordingId}/audio${token ? `?token=${encodeURIComponent(token)}` : ""}`;
}

