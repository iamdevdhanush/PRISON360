<#
.SYNOPSIS
  Starts a quick Cloudflare HTTPS Tunnel for PRISON360 (http://127.0.0.1:3000).
  Next.js proxies /api/v1/* and /api/integration/* directly to FastAPI (127.0.0.1:8000).
  NOTE: For live WebSockets (wss://.../api/v1/ws/*) on a custom domain, use a named
  Cloudflare Tunnel config routing /api/* -> http://127.0.0.1:8000 (see docs/CLOUDFLARE_DEPLOY.md).
#>

$cf = Get-Command cloudflared -ErrorAction SilentlyContinue
if (-not $cf) {
  $candidates = @(
    "C:\Program Files (x86)\cloudflared\cloudflared.exe",
    "C:\Program Files\cloudflared\cloudflared.exe"
  )
  foreach ($p in $candidates) {
    if (Test-Path $p) {
      $cf = [pscustomobject]@{ Source = $p }
      break
    }
  }
}
if (-not $cf) {
  Write-Host "cloudflared is not installed yet." -ForegroundColor Yellow
  Write-Host "Install it with:" -ForegroundColor Cyan
  Write-Host "  winget install --id Cloudflare.cloudflared -e" -ForegroundColor White
  exit 1
}

Write-Host "Starting Cloudflare Tunnel -> http://127.0.0.1:3000" -ForegroundColor Green
Write-Host "Make sure backend (port 8000) and frontend (port 3000) are running." -ForegroundColor Gray
& $cf.Source tunnel --url http://127.0.0.1:3000

