@echo off
rem Builds the website and runs it; restarts if it crashes.
cd /d %~dp0
call npm run web:build
:loop
call npm run web
echo Website stopped. Restarting in 10 seconds... (close this window to stop)
timeout /t 10 /nobreak >nul
goto loop
