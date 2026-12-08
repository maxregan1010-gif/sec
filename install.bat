@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Installing project dependencies...
npm.cmd install
if errorlevel 1 (
  echo.
  echo Installation failed. Check Node.js and your internet connection.
  pause
  exit /b 1
)
echo.
echo Installation completed.
pause
