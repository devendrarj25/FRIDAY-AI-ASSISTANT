@echo off
setlocal EnableExtensions
title FRIDAY - Update the installed FRIDAY from GitHub

REM FRIDAY - Personal AI Assistant
REM Publisher: Devendra Singh Meena (devendrarj25)
REM
REM Thin wrapper. Run it from the FRIDAY folder: scripts\update-app.cmd [--check] [--channel stable^|test] [--version TAG] [--repair]
REM It looks for the newest FRIDAY release on GitHub, downloads and checks the Setup installer (or the Portable EXE), backs
REM up your data and hands over to Setup, which closes FRIDAY, installs in place and reopens it. Your data stays.
REM The logic lives in scripts\update-app.cjs. A source folder uses scripts\update-root.cmd instead.

REM A double-click (Explorer starts "cmd /c" with this file) would close the window at once, and the result with it.
REM It starts again in a window that stays open (cmd /k) with every line kept, so no key press is needed and every exit
REM path stays readable. Not from an open CMD (its command line has no /c), not on CI, not under npm run or a program that starts it (cmd /d /s /c), not with FRIDAY_NO_PAUSE.
if defined FRIDAY_RELAUNCHED goto :friday_update_begin
if defined CI goto :friday_update_begin
if defined FRIDAY_NO_PAUSE goto :friday_update_begin
if defined npm_lifecycle_event goto :friday_update_begin
echo %CMDCMDLINE% | find /i " /s " >nul && goto :friday_update_begin
echo %CMDCMDLINE% | find /i "/c" | find /i "%~nx0" >nul || goto :friday_update_begin
set "FRIDAY_RELAUNCHED=1"
start "FRIDAY update" cmd /k call "%~f0" %*
exit /b 0
:friday_update_begin

set "RC=0"
where node >nul 2>nul
if errorlevel 1 goto :nonode

REM One line: the update may replace files of scripts\ (this wrapper included), and cmd reads a batch file as it runs, so
REM nothing after the node call is read again. The exit code leaves from this very line.
node "%~dp0update-app.cjs" %* && exit /b 0 || call exit /b %%ERRORLEVEL%%

:nonode
echo [FRIDAY] Node.js was not found on this PC. Run scripts\setup-windows.cmd first, or install it with: winget install --id OpenJS.NodeJS.LTS -e
set "RC=1"

:done
exit /b %RC%
