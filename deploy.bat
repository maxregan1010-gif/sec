@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Applying database schema to Cloudflare D1...
npm.cmd run db:init:remote
if errorlevel 1 (
  pause
  exit /b 1
)
echo Deploying Cipher Arena...
npm.cmd run deploy
pause
