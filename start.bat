@echo off
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed. Get version 22 or newer from https://nodejs.org and run this again.
  pause
  exit /b 1
)
if not exist node_modules call npm install
set EVAL_HOOKS=true
start "" cmd /c "timeout /t 4 >nul & start http://localhost:3000"
echo Open http://localhost:3000   Console: http://localhost:3000/admin  (ops / rescue-demo)
echo Close this window to stop the app.
call npm start
pause
