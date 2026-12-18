@echo off
rem Starts everything for the website: wallet watcher (and bot), website, tunnel. Put a shortcut to this file in shell:startup to run it at login.
cd /d %~dp0
start "Chain Follow: watcher" cmd /k start-bot.bat
start "Chain Follow: website" cmd /k start-web.bat
start "Chain Follow: tunnel" cmd /k start-tunnel.bat
