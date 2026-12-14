@echo off
setlocal
cd /d "%~dp0" || exit /b 1
title SGS - Userscript Dev Server
echo Keep this window open for all game tabs. Start only once.
call npm.cmd run dev:userscript
echo Dev server stopped. Exit code: %errorlevel%
pause
