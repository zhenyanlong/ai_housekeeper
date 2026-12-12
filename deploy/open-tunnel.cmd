@echo off
powershell.exe -NoProfile -File "%~dp0tunnel.ps1"
if errorlevel 1 pause
