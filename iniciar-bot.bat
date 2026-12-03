@echo off
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\iniciar-bot.ps1" %*
set "code=%ERRORLEVEL%"
if "%~1"=="" (
  echo.
  pause
)
exit /b %code%
