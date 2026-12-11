@echo off
setlocal EnableExtensions
title FRIDAY - Update the whole folder from GitHub

REM FRIDAY - Personal AI Assistant
REM Publisher: Devendra Singh Meena (devendrarj25)
REM
REM Thin wrapper. Run it from the FRIDAY folder: scripts\update-root.cmd [--check] [--keep-local] [--discard-local] [--build]
REM It fast-forwards this Git checkout to the newest commit of the repository branch (default main) and protects your data;
REM the logic lives in scripts\update-root.cjs. Add --build (or run npm run update:root:build) to build the EXE right after.

set "RC=0"
where node >nul 2>nul
if errorlevel 1 goto :nonode

node "%~dp0update-root.cjs" %*
set "RC=%ERRORLEVEL%"
goto :done

:nonode
echo [FRIDAY] Node.js was not found on this PC. Run scripts\setup-windows.cmd first, or install it with: winget install --id OpenJS.NodeJS.LTS -e
set "RC=1"

:done
if defined CI goto :leave
if defined FRIDAY_NO_PAUSE goto :leave
pause
:leave
exit /b %RC%
