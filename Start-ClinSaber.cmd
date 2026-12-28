@echo off
if exist "%~dp0node_modules\electron\dist\electron.exe" (
  start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
  exit /b
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Start-ClinSaber.ps1" -Open
if errorlevel 1 pause
