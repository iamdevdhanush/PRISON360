<#
.SYNOPSIS
  Starts a single Cloudflare HTTPS Quick Tunnel for PRISON360 with full HTTP + WebSocket support.
  Launches scripts/dev_proxy.mjs on 127.0.0.1:3001 (routes /api/* -> :8000, /* -> :3000, including wss://)
  and points `cloudflared` at http://127.0.0.1:3001.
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

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$proxyScript = Join-Path $scriptDir "dev_proxy.mjs"
$proxyPort = 3001

$proxyProc = $null
$listening = Get-NetTCPConnection -LocalPort $proxyPort -State Listen -ErrorAction SilentlyContinue
if (-not $listening) {
  Write-Host "Starting PRISON360 HTTP/WS proxy on 127.0.0.1:$proxyPort ..." -ForegroundColor Cyan
  $proxyProc = Start-Process -FilePath "node" -ArgumentList $proxyScript -PassThru -NoNewWindow
  Start-Sleep -Milliseconds 600
} else {
  Write-Host "Using existing listener on 127.0.0.1:$proxyPort" -ForegroundColor Gray
}

Write-Host "Starting Cloudflare Tunnel -> http://127.0.0.1:$proxyPort (HTTP + WebSockets)" -ForegroundColor Green
Write-Host "Make sure backend (port 8000) and frontend (port 3000) are running." -ForegroundColor Gray
try {
  & $cf.Source tunnel --url "http://127.0.0.1:$proxyPort"
} finally {
  if ($proxyProc -and -not $proxyProc.HasExited) {
    Stop-Process -Id $proxyProc.Id -Force -ErrorAction SilentlyContinue
  }
}
