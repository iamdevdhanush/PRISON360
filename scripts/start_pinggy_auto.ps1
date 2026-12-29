<#
.SYNOPSIS
  Auto-reconnecting Pinggy HTTPS tunnel launcher for PRISON360.
  - Ensures scripts/dev_proxy.mjs is listening on 127.0.0.1:3001 (/api/* -> :8000, /* -> :3000 + WSS).
  - Keeps ssh free.pinggy.io running with aggressive keepalives and restarts automatically on drops.
  - Writes the current live URL to D:\PRISON360\LIVE_URL.txt.
  - Set $env:PINGGY_TOKEN to use an authenticated Pinggy Pro / persistent URL (no 60-min timeout).
#>

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Split-Path -Parent $scriptDir
$proxyScript = Join-Path $scriptDir "dev_proxy.mjs"
$liveUrlFile = Join-Path $repoRoot "LIVE_URL.txt"
$proxyPort = 3001

$proxyProc = $null
$listening = Get-NetTCPConnection -LocalPort $proxyPort -State Listen -ErrorAction SilentlyContinue
if (-not $listening) {
  Write-Host "[PRISON360] Starting local HTTP/WS reverse proxy on 127.0.0.1:$proxyPort ..." -ForegroundColor Cyan
  $proxyProc = Start-Process -FilePath "node" -ArgumentList $proxyScript -PassThru -NoNewWindow
  Start-Sleep -Milliseconds 600
} else {
  Write-Host "[PRISON360] Reusing existing proxy listener on 127.0.0.1:$proxyPort" -ForegroundColor DarkGray
}

$sshTarget = if ($env:PINGGY_TOKEN) { "$($env:PINGGY_TOKEN)@pro.pinggy.io" } else { "free.pinggy.io" }
Write-Host "[PRISON360] Auto-reconnecting tunnel target: $sshTarget" -ForegroundColor Green
Write-Host "[PRISON360] Press Ctrl+C to stop." -ForegroundColor DarkGray

try {
  while ($true) {
    $ts = Get-Date -Format "HH:mm:ss"
    Write-Host "`n[$ts] Opening Pinggy tunnel -> 127.0.0.1:$proxyPort ..." -ForegroundColor Yellow

    $sshArgs = @(
      "-4",
      "-p", "443",
      "-o", "StrictHostKeyChecking=no",
      "-o", "ServerAliveInterval=15",
      "-o", "ServerAliveCountMax=3",
      "-o", "ExitOnForwardFailure=yes",
      "-o", "TCPKeepAlive=yes",
      "-R0:127.0.0.1:$proxyPort",
      $sshTarget
    )

    & ssh @sshArgs 2>&1 | ForEach-Object {
      $line = "$_"
      Write-Host $line
      if ($line -match "https://[a-z0-9\-\.]+\.(pinggy-free\.link|pinggy\.link|free\.pinggy\.net|a\.pinggy\.link)") {
        $url = $Matches[0]
        Set-Content -Path $liveUrlFile -Value $url -Encoding UTF8
        Write-Host "[PRISON360] Saved active URL to $liveUrlFile -> $url" -ForegroundColor Cyan
      }
    }

    $tsEnd = Get-Date -Format "HH:mm:ss"
    Write-Host "[$tsEnd] Tunnel disconnected. Reconnecting in 3 seconds..." -ForegroundColor Red
    Start-Sleep -Seconds 3
  }
} finally {
  if ($proxyProc -and -not $proxyProc.HasExited) {
    Stop-Process -Id $proxyProc.Id -Force -ErrorAction SilentlyContinue
  }
}
