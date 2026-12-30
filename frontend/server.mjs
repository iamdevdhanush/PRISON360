import { EventEmitter } from "node:events";
import http from "node:http";
import next from "next";

const args = process.argv.slice(2);
const isProd = args.includes("--prod") || process.env.NODE_ENV === "production";
const dev = !isProd;
const hostname = process.env.HOSTNAME || "0.0.0.0";
const port = Number(process.env.PORT || 3000);

const backendUrl = new URL(process.env.BACKEND_INTERNAL_URL || "http://127.0.0.1:8000");
const backendHost = backendUrl.hostname;
const backendPort = Number(backendUrl.port || (backendUrl.protocol === "https:" ? 443 : 80));

// Pass an isolated EventEmitter as httpServer so NextCustomServer never attaches its own
// 'upgrade' listener onto the real HTTP server (which would otherwise hijack/close /api/v1/ws/*).
const nextUpgradeBus = new EventEmitter();
const app = next({ dev, hostname, port, httpServer: nextUpgradeBus });
const handle = app.getRequestHandler();

function proxyWebSocketUpgrade(req, socket, head) {
  socket.setTimeout(0);
  socket.setNoDelay(true);

  const headers = { ...req.headers, host: `${backendHost}:${backendPort}` };
  if (!headers["x-forwarded-host"] && req.headers.host) {
    headers["x-forwarded-host"] = req.headers.host;
  }
  if (!headers["x-forwarded-for"] && req.socket?.remoteAddress) {
    headers["x-forwarded-for"] = req.socket.remoteAddress;
  }

  const proxyReq = http.request({
    hostname: backendHost,
    port: backendPort,
    path: req.url || "/",
    method: req.method || "GET",
    headers,
  });

  proxyReq.on("upgrade", (proxyRes, proxySocket, proxyHead) => {
    proxySocket.setTimeout(0);
    proxySocket.setNoDelay(true);

    const statusLine = `HTTP/1.1 ${proxyRes.statusCode || 101} ${proxyRes.statusMessage || "Switching Protocols"}`;
    const responseHeaders = [statusLine];
    for (let i = 0; i < proxyRes.rawHeaders.length; i += 2) {
      responseHeaders.push(`${proxyRes.rawHeaders[i]}: ${proxyRes.rawHeaders[i + 1]}`);
    }
    socket.write(`${responseHeaders.join("\r\n")}\r\n\r\n`);

    if (proxyHead && proxyHead.length > 0) {
      socket.write(proxyHead);
    }
    if (head && head.length > 0) {
      proxySocket.write(head);
    }

    const destroyBoth = () => {
      if (!socket.destroyed) socket.destroy();
      if (!proxySocket.destroyed) proxySocket.destroy();
    };

    proxySocket.pipe(socket);
    socket.pipe(proxySocket);
    proxySocket.on("error", destroyBoth);
    socket.on("error", destroyBoth);
    proxySocket.on("close", () => {
      if (!socket.destroyed) socket.destroy();
    });
    socket.on("close", () => {
      if (!proxySocket.destroyed) proxySocket.destroy();
    });
  });

  proxyReq.on("response", (proxyRes) => {
    const statusCode = proxyRes.statusCode || 502;
    const statusMsg = proxyRes.statusMessage || "Bad Gateway";
    const lines = [`HTTP/1.1 ${statusCode} ${statusMsg}`];
    for (let i = 0; i < proxyRes.rawHeaders.length; i += 2) {
      lines.push(`${proxyRes.rawHeaders[i]}: ${proxyRes.rawHeaders[i + 1]}`);
    }
    if (!socket.destroyed) {
      socket.write(`${lines.join("\r\n")}\r\n\r\n`);
    }
    proxyRes.pipe(socket);
    proxyRes.on("end", () => socket.end());
  });

  proxyReq.on("error", () => {
    if (!socket.destroyed) {
      socket.write("HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n");
      socket.destroy();
    }
  });

  proxyReq.end();
}

app.prepare().then(() => {
  const nextUpgradeHandler = typeof app.getUpgradeHandler === "function" ? app.getUpgradeHandler() : null;

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      console.error("Frontend request error:", err);
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end("Internal Server Error");
      }
    });
  });

  server.on("upgrade", (req, socket, head) => {
    const urlPath = req.url || "";
    if (urlPath.startsWith("/api/v1/") || urlPath.startsWith("/api/integration/")) {
      proxyWebSocketUpgrade(req, socket, head);
      return;
    }
    if (nextUpgradeHandler) {
      nextUpgradeHandler(req, socket, head);
      return;
    }
    if (nextUpgradeBus.listenerCount("upgrade") > 0) {
      nextUpgradeBus.emit("upgrade", req, socket, head);
      return;
    }
    socket.destroy();
  });

  server.listen(port, hostname, () => {
    console.log(`> PRISON360 frontend (${dev ? "dev" : "prod"}) + WS proxy listening on http://${hostname}:${port}`);
  });
});
