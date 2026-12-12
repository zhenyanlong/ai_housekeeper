@echo off
set "HK_DEPLOY_DIR=%~dp0"
powershell.exe -NoProfile -STA -Command "& (Join-Path $env:HK_DEPLOY_DIR 'access.ps1')"
