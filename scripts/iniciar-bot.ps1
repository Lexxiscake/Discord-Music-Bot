#Requires -Version 5.1
<#
  Lanzador del bot Aiko.

  Arranca todo lo necesario con un solo comando:
    1. Comprueba requisitos (Node, npm, Java, Lavalink.jar).
    2. Compila la Activity y el servidor.
    3. Reinicia Lavalink (puerto 2333) si no esta corriendo.
    4. Arranca el bot en segundo plano con logs.
    5. Opcionalmente abre un tunel Cloudflare para la Activity.

  Uso:
    iniciar-bot.bat                 -> compila y arranca en segundo plano
    iniciar-bot.bat -NoBuild        -> arranca sin recompilar
    iniciar-bot.bat -Tunnel         -> ademas abre tunel Cloudflare
    iniciar-bot.bat -Foreground     -> arranca en primer plano (Ctrl+C)
    iniciar-bot.bat -Stop           -> detiene bot, Lavalink y tunel
#>
[CmdletBinding()]
param(
  [switch]$NoBuild,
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
$tunnelOutLog = Join-Path $root 'tunnel.out.log'
$tunnelErrLog = Join-Path $root 'tunnel.err.log'
$cookiesFile = Join-Path $root 'youtube-cache\cookies.txt'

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
  Get-CimInstance Win32_Process -Filter "Name='cloudflared.exe'" |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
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

# --- 5. Tunel (opcional) ---------------------------------------------------
$tunnelUrl = $null
if ($Tunnel) {
  Step 'Abriendo tunel Cloudflare (URL temporal)'
  Remove-Item $tunnelOutLog, $tunnelErrLog -Force -ErrorAction SilentlyContinue
  Start-Process -FilePath 'cloudflared' `
    -ArgumentList 'tunnel', '--url', 'http://127.0.0.1:3000', '--no-autoupdate' `
    -WorkingDirectory $root -WindowStyle Hidden `
    -RedirectStandardOutput $tunnelOutLog -RedirectStandardError $tunnelErrLog | Out-Null

  $deadline = (Get-Date).AddSeconds(30)
  while ((Get-Date) -lt $deadline -and -not $tunnelUrl) {
    Start-Sleep -Milliseconds 500
    foreach ($logFile in @($tunnelOutLog, $tunnelErrLog)) {
      if (Test-Path $logFile) {
        $match = Select-String -Path $logFile `
          -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' -AllMatches -ErrorAction SilentlyContinue |
          Select-Object -First 1
        if ($match) {
          $tunnelUrl = $match.Matches[0].Value
          break
        }
      }
    }
  }

  if ($tunnelUrl) {
    Ok "Tunel activo: $tunnelUrl"
  } else {
    Warn "No se pudo leer la URL del tunel. Revisa $tunnelErrLog"
  }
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

# --- 7. Resumen ------------------------------------------------------------
Step 'Resumen'
Write-Host '  Musica / Lavalink : http://127.0.0.1:2333'
Write-Host '  Activity (local)  : http://127.0.0.1:3000'
if ($tunnelUrl) {
  Write-Host "  Activity (publica): $tunnelUrl" -ForegroundColor Green
  Warn 'Si la URL del tunel cambio, actualizala en el Developer Portal de Discord.'
} elseif (-not $Tunnel) {
  Write-Host '  Activity (publica): usa -Tunnel para abrir un tunel Cloudflare'
}
Write-Host "  Logs              : bot.log, bot.log.err$(if ($Tunnel) { ', tunnel.err.log' })"
