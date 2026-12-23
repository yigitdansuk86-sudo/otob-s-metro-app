@echo off
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-backend-tunnel.ps1" -UpdateMobileConfig
pause
