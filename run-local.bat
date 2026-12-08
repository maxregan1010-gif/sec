@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Preparing local D1 database...
npm.cmd run db:init:local
if errorlevel 1 (
  pause
  exit /b 1
)
echo Starting local server...
npm.cmd run dev
pause
