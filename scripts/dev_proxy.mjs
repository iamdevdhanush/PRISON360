#!/usr/bin/env node
/**
 * Zero-dependency reverse proxy for PRISON360 local/Cloudflare Quick Tunnel.
 * Routes:
 *   - /api/*  (HTTP + WebSocket upgrades) -> BACKEND_URL (default http://127.0.0.1:8000)
 *   - /*      (HTTP + WebSocket upgrades) -> FRONTEND_URL (default http://127.0.0.1:3000)
 *
 * This lets a single `cloudflared tunnel --url http://127.0.0.1:3001` support
 * HTTPS pages, REST API calls, AND live WebRTC/notification WebSockets (wss://).
 */

import http from "node:http";
import net from "node:net";

const LISTEN_HOST = process.env.PROXY_HOST || "127.0.0.1";
const LISTEN_PORT = Number(process.env.PROXY_PORT || 3001);
const BACKEND = new URL(process.env.BACKEND_INTERNAL_URL || "http://127.0.0.1:8000");
const FRONTEND = new URL(process.env.FRONTEND_INTERNAL_URL || "http://127.0.0.1:3000");

function pickTarget(urlPath = "/") {
  return urlPath.startsWith("/api/") || urlPath === "/api" ? BACKEND : FRONTEND;
}

const server = http.createServer((req, res) => {
  const target = pickTarget(req.url || "/");
  const port = Number(target.port || (target.protocol === "https:" ? 443 : 80));

  const headers = {
    ...req.headers,
    host: target.host,
    "x-forwarded-host": req.headers.host || "",
    "x-forwarded-proto": req.headers["x-forwarded-proto"] || "http",
  };

  const proxyReq = http.request(
    {
      hostname: target.hostname,
      port,
      path: req.url,
      method: req.method,
      headers,
    },
    (proxyRes) => {
      res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
      proxyRes.pipe(res, { end: true });
    }
  );

  proxyReq.on("error", (err) => {
    if (!res.headersSent) {
      res.writeHead(502, { "Content-Type": "application/json" });
    }
    res.end(
      JSON.stringify({
        error: "Bad Gateway",
        target: target.origin,
        detail: err.message,
      })
    );
  });

  req.pipe(proxyReq, { end: true });
});

server.on("upgrade", (req, clientSocket, head) => {
  const target = pickTarget(req.url || "/");
  const port = Number(target.port || 80);

  const upstream = net.connect(port, target.hostname, () => {
    const lines = [`${req.method || "GET"} ${req.url || "/"} HTTP/${req.httpVersion || "1.1"}`];
    const hasHost = Object.keys(req.headers).some((k) => k.toLowerCase() === "host");
    if (!hasHost) {
      lines.push(`Host: ${target.host}`);
    }
    for (const [key, value] of Object.entries(req.headers)) {
      if (value === undefined) continue;
      if (key.toLowerCase() === "host") {
        lines.push(`Host: ${target.host}`);
        continue;
      }
      if (Array.isArray(value)) {
        for (const v of value) lines.push(`${key}: ${v}`);
      } else {
        lines.push(`${key}: ${value}`);
      }
    }
    lines.push("", "");
    upstream.write(lines.join("\r\n"));
    if (head && head.length > 0) upstream.write(head);

    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
  });

  const destroyBoth = () => {
    if (!upstream.destroyed) upstream.destroy();
    if (!clientSocket.destroyed) clientSocket.destroy();
  };

  upstream.on("error", destroyBoth);
  clientSocket.on("error", destroyBoth);
  upstream.on("end", () => clientSocket.end());
  clientSocket.on("end", () => upstream.end());
});

server.listen(LISTEN_PORT, LISTEN_HOST, () => {
  console.log(
    `[PRISON360 proxy] http://${LISTEN_HOST}:${LISTEN_PORT} -> /api/* => ${BACKEND.origin} | /* => ${FRONTEND.origin}`
  );
});

