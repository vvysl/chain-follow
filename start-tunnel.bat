@echo off
rem Keeps the Cloudflare Tunnel (api.chainfollow.com -> this PC) running; restarts it if it stops.
cd /d %~dp0
:loop
cloudflared tunnel run chain-follow
echo Tunnel stopped. Restarting in 10 seconds... (close this window to stop)
timeout /t 10 /nobreak >nul
goto loop
