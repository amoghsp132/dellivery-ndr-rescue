@echo off
cd /d "%~dp0"
if not exist node_modules call npm install
if exist .env goto edit
(echo LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai)>.env
(echo LLM_MODEL=gemini-3.5-flash-lite)>>.env
(echo LLM_REASONING=low)>>.env
(echo LLM_API_KEY=)>>.env
:edit
echo Paste your key after LLM_API_KEY= in Notepad, save, and close Notepad.
start /wait notepad .env
chcp 65001 >nul
call npm run llm-check
pause
