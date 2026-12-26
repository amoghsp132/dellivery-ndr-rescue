@echo off
cd /d "%~dp0"
if not exist node_modules call npm install
chcp 65001 >nul
echo Checking the agent against the real Dellivery TMS sandbox. This takes about a minute.
node --disable-warning=ExperimentalWarning eval/smoke.js --local
pause
