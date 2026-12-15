#Requires -Version 5.1
<#
  Lanzador del bot Aiko.

  Arranca todo lo necesario con un solo comando:
    1. Comprueba requisitos (Node, npm, Java, Lavalink.jar).
    2. Compila la Activity y el servidor.
    3. Reinicia Lavalink (puerto 2333) si no esta corriendo.
    4. Activa el tunel fijo de Tailscale Funnel para la Activity.
    5. Arranca el bot en segundo plano con logs.

  Uso:
    iniciar-bot.bat                 -> compila y arranca en segundo plano (con Funnel)
    iniciar-bot.bat -NoBuild        -> arranca sin recompilar
    iniciar-bot.bat -NoTunnel       -> arranca sin tunel publico
    iniciar-bot.bat -Foreground     -> arranca en primer plano (Ctrl+C)
    iniciar-bot.bat -Stop           -> detiene bot, Lavalink y tunel
#>
[CmdletBinding()]
param(
  [switch]$NoBuild,
  [switch]$NoTunnel,
  [switch]$Tunnel,
  [switch]$Foreground,
  [switch]$Stop
)

$ErrorActionPreference = 'Continue'
$scriptDir = Split-Path -Parent $PSCommandPath
$root = Split-Path -Parent $scriptDir
Set-Location $root

$lavalinkDir = Join-Path $HOME 'lavalink-server'
$lavalinkJar = Join-Path $lavalinkDir 'Lavalink.jar'
$botLog = Join-Path $root 'bot.log'
$botErrLog = Join-Path $root 'bot.log.err'
$lavalinkLog = Join-Path $lavalinkDir 'lavalink-run.log'
$lavalinkErrLog = Join-Path $lavalinkDir 'lavalink-run.err.log'
$cookiesFile = Join-Path $root 'youtube-cache\cookies.txt'
$tailscaleExe = Join-Path $env:ProgramFiles 'Tailscale\tailscale.exe'
$activityPort = 3000
$funnelUrl = $null

function Step($text) { Write-Host "`n==> $text" -ForegroundColor Cyan }
function Ok($text) { Write-Host "  [OK] $text" -ForegroundColor Green }
function Warn($text) { Write-Host "  [!]  $text" -ForegroundColor Yellow }
function Fail($text) { Write-Host "  [X]  $text" -ForegroundColor Red }

function Test-Port([int]$port) {
  try {
    return [bool](Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction Stop)
  } catch {
    return $false
  }
}

function Stop-Bot {
  Get-CimInstance Win32_Process -Filter "Name='node.exe'" |
    Where-Object { $_.CommandLine -like '*dist/index.js*' -or $_.CommandLine -like '*dist\index.js*' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

  Get-CimInstance Win32_Process -Filter "Name='cmd.exe'" |
    Where-Object { $_.CommandLine -like '*npm start*' -or $_.CommandLine -like '*bot.log*' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

function Stop-Lavalink {
  Get-CimInstance Win32_Process -Filter "Name='java.exe'" |
    Where-Object { $_.CommandLine -like '*Lavalink.jar*' } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

function Stop-Tunnel {
  # Tuneles rapidos antiguos de Cloudflare (ya no se usan).
  Get-CimInstance Win32_Process -Filter "Name='cloudflared.exe'" |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

  if (Test-Path $tailscaleExe) {
    & $tailscaleExe funnel --https=443 off 2>&1 | Out-Null
  }
}

function Get-TailscaleDnsName {
  if (-not (Test-Path $tailscaleExe)) { return $null }
  try {
    $raw = & $tailscaleExe status --json 2>$null | Out-String
    if (-not $raw -or -not $raw.Trim().StartsWith('{')) { return $null }
    $info = $raw | ConvertFrom-Json
    if ($info.BackendState -ne 'Running' -or -not $info.Self.Online) { return $null }
    return ($info.Self.DNSName -replace '\.$', '')
  } catch {
    return $null
  }
}

function Connect-Tailscale {
  # Tras un reinicio, el servicio puede quedarse en NoState ("Tailscale is
  # starting") hasta que arranca el cliente de escritorio. Lanzarlo hace que
  # Tailscale complete la conexion y recupere el Funnel.
  $ipn = Join-Path $env:ProgramFiles 'Tailscale\tailscale-ipn.exe'
  if (-not (Test-Path $ipn)) { return $null }

  Start-Process -FilePath $ipn -WindowStyle Hidden -ErrorAction SilentlyContinue

  $deadline = (Get-Date).AddSeconds(30)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 750
    $dnsName = Get-TailscaleDnsName
    if ($dnsName) { return $dnsName }
  }
  return $null
}

function Start-Funnel([int]$port) {
  if (-not (Test-Path $tailscaleExe)) {
    Warn "Tailscale no esta instalado. La Activity no tendra URL publica fija."
    return $null
  }

  $dnsName = Get-TailscaleDnsName
  if (-not $dnsName) {
    Ok 'Tailscale no estaba conectado; iniciando el cliente...'
    $dnsName = Connect-Tailscale
  }
  if (-not $dnsName) {
    Warn 'Tailscale no esta conectado. Abre Tailscale e inicia sesion.'
    return $null
  }
  $url = "https://$dnsName"

  $funnelOut = Join-Path $env:TEMP 'aiko-funnel.out'
  $funnelErr = Join-Path $env:TEMP 'aiko-funnel.err'
  Remove-Item $funnelOut, $funnelErr -Force -ErrorAction SilentlyContinue
  $proc = Start-Process -FilePath $tailscaleExe -ArgumentList 'funnel', '--bg', "$port" `
    -WindowStyle Hidden -RedirectStandardOutput $funnelOut -RedirectStandardError $funnelErr -PassThru

  # Si Funnel aun no esta habilitado en la cuenta, el comando se queda esperando.
  if (-not $proc.WaitForExit(25000)) {
    Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
  }

  $output = (Get-Content $funnelOut -Raw -ErrorAction SilentlyContinue) +
            (Get-Content $funnelErr -Raw -ErrorAction SilentlyContinue)

  $status = (& $tailscaleExe funnel status 2>&1 | Out-String)
  if ($status -notmatch [regex]::Escape($dnsName)) {
    $login = [regex]::Match($output, 'https://login\.tailscale\.com/\S+')
    if ($login.Success) {
      Warn "Funnel no esta habilitado en tu cuenta. Activalo en: $($login.Value)"
    } else {
      Warn 'No se pudo activar Funnel. Revisa: tailscale funnel status'
    }
    return $null
  }

  return $url
}

function Test-FunnelHttp([string]$url) {
  $deadline = (Get-Date).AddSeconds(25)
  while ((Get-Date) -lt $deadline) {
    $code = (curl.exe -s -o NUL -w '%{http_code}' --max-time 8 "$url/healthz")
    if ($code -eq '200') { return $true }
    Start-Sleep -Milliseconds 1000
  }
  return $false
}

if ($Stop) {
  Step 'Deteniendo bot, Lavalink y tunel'
  Stop-Bot
  Stop-Lavalink
  Stop-Tunnel
  Start-Sleep -Seconds 1
  Ok 'Todo detenido.'
  exit 0
}

# --- 1. Requisitos ---------------------------------------------------------
Step 'Comprobando requisitos'
$missing = @()
foreach ($cmd in @('node', 'npm', 'java')) {
  if (-not (Get-Command $cmd -ErrorAction SilentlyContinue)) { $missing += $cmd }
}
if ($missing.Count -gt 0) {
  Fail "No encontrado en PATH: $($missing -join ', ')"
  exit 1
}

$nodeVersion = (& node -v) -join ''
$npmVersion = (& npm -v) -join ''
$javaVersion = (cmd /c "java -version 2>&1" | Select-Object -First 1)
Ok "Node $nodeVersion | npm $npmVersion | $javaVersion"

if (-not (Test-Path (Join-Path $root 'package.json'))) {
  Fail "No se encuentra package.json en $root"
  exit 1
}
if (-not (Test-Path $lavalinkJar)) {
  Fail "No existe Lavalink.jar en $lavalinkDir"
  exit 1
}

if (-not (Test-Path (Join-Path $root 'node_modules'))) {
  Warn 'node_modules no existe; instalando dependencias...'
  & npm install
  if ($LASTEXITCODE -ne 0) {
    Fail 'npm install fallo.'
    exit 1
  }
}

if (Test-Path $cookiesFile) {
  Ok 'Cookies de YouTube encontradas.'
} else {
  Warn "Sin ${cookiesFile}: YouTube puede pedir verificacion y no reproducir videos."
}

# --- 2. Compilar -----------------------------------------------------------
if ($NoBuild) {
  Warn 'Compilacion omitida (-NoBuild).'
} else {
  Step 'Compilando Activity y servidor'
  & npm run activity:build
  if ($LASTEXITCODE -ne 0) {
    Fail 'activity:build fallo.'
    exit 1
  }
  & npm run build
  if ($LASTEXITCODE -ne 0) {
    Fail 'build fallo.'
    exit 1
  }
  Ok 'Compilacion completada.'
}

# --- 3. Limpiar instancias previas ----------------------------------------
Step 'Cerrando instancias previas'
Stop-Bot
if (Test-Port 2333) { Stop-Lavalink }
Start-Sleep -Seconds 2
Ok 'Entorno limpio.'

# --- 4. Lavalink -----------------------------------------------------------
if (Test-Port 2333) {
  Ok 'Lavalink ya esta escuchando en 2333.'
} else {
  Step 'Iniciando Lavalink'
  Remove-Item $lavalinkLog, $lavalinkErrLog -Force -ErrorAction SilentlyContinue
  Start-Process -FilePath 'java' -ArgumentList '-jar', 'Lavalink.jar' `
    -WorkingDirectory $lavalinkDir -WindowStyle Hidden `
    -RedirectStandardOutput $lavalinkLog -RedirectStandardError $lavalinkErrLog | Out-Null

  $deadline = (Get-Date).AddSeconds(90)
  while ((Get-Date) -lt $deadline -and -not (Test-Port 2333)) {
    Start-Sleep -Milliseconds 500
  }
  if (Test-Port 2333) {
    Ok 'Lavalink listo en el puerto 2333.'
  } else {
    Fail "Lavalink no abrio el puerto 2333. Revisa $lavalinkLog"
    exit 1
  }
}

# --- 5. Tunel fijo (Tailscale Funnel) -------------------------------------
# La Activity se sirve desde el propio bot (puerto 3000); el tunel solo
# necesita estar configurado antes de arrancar y se comprueba al final.
if (-not $NoTunnel) {
  Step 'Activando tunel fijo (Tailscale Funnel)'
  # Limpia tuneles rapidos de Cloudflare que hayan quedado de antes.
  Get-CimInstance Win32_Process -Filter "Name='cloudflared.exe'" |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }

  $funnelUrl = Start-Funnel $activityPort
  if ($funnelUrl) {
    Ok "Tunel configurado: $funnelUrl -> http://127.0.0.1:$activityPort"
  }
} else {
  Warn 'Tunel omitido (-NoTunnel): la Activity solo sera accesible en local.'
}

# --- 6. Bot ----------------------------------------------------------------
Remove-Item $botLog, $botErrLog -Force -ErrorAction SilentlyContinue

if ($Foreground) {
  Step 'Iniciando bot en primer plano (Ctrl+C para detener)'
  & node dist/index.js
  exit $LASTEXITCODE
}

Step 'Iniciando bot en segundo plano'
Start-Process -FilePath 'node' -ArgumentList 'dist/index.js' `
  -WorkingDirectory $root -WindowStyle Hidden `
  -RedirectStandardOutput $botLog -RedirectStandardError $botErrLog | Out-Null

$deadline = (Get-Date).AddSeconds(60)
$ready = $false
while ((Get-Date) -lt $deadline) {
  Start-Sleep -Milliseconds 500
  if (Test-Path $botLog) {
    $content = Get-Content $botLog -Raw -ErrorAction SilentlyContinue
    if ($content -match 'Logeado como|Lavalink conectado') {
      $ready = $true
      break
    }
  }
}

if ($ready) {
  Ok 'Bot conectado a Discord y Lavalink.'
} else {
  Warn "El bot no confirmo el arranque en 60 s. Revisa $botLog y $botErrLog."
}

# --- 7. Comprobar el tunel fijo -------------------------------------------
$funnelOk = $false
if ($funnelUrl) {
  Step 'Comprobando la URL publica de la Activity'
  $funnelOk = Test-FunnelHttp $funnelUrl
  if ($funnelOk) {
    Ok "La Activity responde en $funnelUrl"
  } else {
    Warn "El tunel aun no responde. Revisa: tailscale funnel status"
  }
}

# --- 8. Resumen ------------------------------------------------------------
Step 'Resumen'
Write-Host '  Musica / Lavalink : http://127.0.0.1:2333'
Write-Host "  Activity (local)  : http://127.0.0.1:$activityPort"
if ($funnelUrl) {
  $color = if ($funnelOk) { 'Green' } else { 'Yellow' }
  Write-Host "  Activity (publica): $funnelUrl" -ForegroundColor $color
  Write-Host '  Esta URL es fija: no hace falta tocar el Developer Portal.'
} else {
  Write-Host '  Activity (publica): sin tunel (usa el lanzador sin -NoTunnel)'
}
Write-Host "  Logs              : bot.log, bot.log.err"
