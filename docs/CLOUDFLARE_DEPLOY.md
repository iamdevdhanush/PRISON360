# PRISON360 — Cloudflare HTTPS & PWA Deployment Guide

PRISON360's frontend (`Next.js 15` PWA) works great behind **Cloudflare HTTPS**. Because the backend runs Python (`FastAPI`, `PyAV`, `SQLAlchemy`, `WebSockets`, `faster-whisper` fallback, local evidence vault), run the backend on your host/VPS and route traffic through **Cloudflare Tunnel**.

## 1. Install `cloudflared` (one time)
```powershell
winget install --id Cloudflare.cloudflared -e
```
Restart your terminal so `cloudflared` is in `PATH`.

## 2. Start PRISON360 Locally
Terminal 1 — **Backend (`:8000`)**:
```powershell
cd D:\PRISON360\backend
python -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

Terminal 2 — **Frontend (`:3000`, production build recommended)**:
```powershell
cd D:\PRISON360\frontend
npm run build
npm run start
```
`frontend/next.config.mjs` automatically proxies `/api/v1/*` and `/api/integration/*` to `http://127.0.0.1:8000`.

## 3. Option A — Quick Demo HTTPS Link (2 minutes, free)
Terminal 3:
```powershell
cd D:\PRISON360
.\scripts\start_cloudflare_tunnel.ps1
```
Cloudflare prints a live **`https://xxxx-xxxx.trycloudflare.com`** URL.
- Open it on any phone or laptop → **HTTPS works**, **mic capture works**, **Sarvam live chunking works**, **PWA install works**.
- *Note:* Quick tunnels use a single Next.js HTTP proxy (`next.config.mjs`), so REST APIs work seamlessly while raw WebSocket upgrades (`/api/v1/ws/*`) may fall back to the built-in 5-second notification polling.

## 4. Option B — Custom Domain Named Tunnel (Full HTTP + Live WebSockets)
If you own a domain on Cloudflare DNS (e.g. `prison360.yourdomain.com`), create `~/.cloudflared/config.yml`:
```yaml
tunnel: <YOUR-TUNNEL-ID>
credentials-file: C:\Users\<YOU>\.cloudflared\<YOUR-TUNNEL-ID>.json

ingress:
  - hostname: prison360.yourdomain.com
    path: ^/api/.*
    service: http://127.0.0.1:8000
  - hostname: prison360.yourdomain.com
    service: http://127.0.0.1:3000
  - service: http_status:404
```
Run:
```powershell
cloudflared tunnel route dns <TUNNEL-NAME> prison360.yourdomain.com
cloudflared tunnel run <TUNNEL-NAME>
```
With path-based ingress:
- `frontend/src/lib/api.ts` automatically uses same-origin `https://prison360.yourdomain.com/api/v1` and `wss://prison360.yourdomain.com/api/v1`.
- Both HTTP **and** live WebSockets (`/ws/alerts`, `/ws/notifications`) work on one domain with zero CORS issues.

## 5. Installing the PWA (Admins & Constables)
Open your `https://...` URL on:
- **Android (Chrome / Edge / Brave):** Menu (`⋮`) → **Install app** / **Add to Home screen**
- **iPhone / iPad (Safari):** Share icon → **Add to Home Screen**
- **Desktop (Chrome / Edge):** Click the **Install** icon inside the address bar

*(Heads-up: OS push notifications while the app is completely closed require adding VAPID Web Push keys later; current popups work whenever the PWA is open/active.)*

## 6. Security Checklist Before Sharing Externally
- Keep `backend/.env` out of Git (already gitignored).
- Override `SECRET_KEY` and `INTEGRATION_API_KEY` with strong random values (done in local `backend/.env`).
- Set `CORS_ORIGIN_REGEX` narrowly to your real domain in production.
- Remember: `SARVAM_API_KEY` sends audio to Sarvam AI's cloud — use **only for consented demo audio** unless legally approved for prison evidence. For offline/air-gapped deployment, leave `SARVAM_API_KEY` blank (`ASR_PROVIDER=faster_whisper`).

