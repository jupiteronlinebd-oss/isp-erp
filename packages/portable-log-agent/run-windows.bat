@echo off
if not exist "%~dp0run-agent.ps1" (
  echo Run install-windows.ps1 first.
  exit /b 1
)
powershell.exe -NoProfile -NonInteractive -File "%~dp0run-agent.ps1"
exit /b %errorlevel%
