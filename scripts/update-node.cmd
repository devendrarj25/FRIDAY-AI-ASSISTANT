@echo off
title FRIDAY - Node.js

REM FRIDAY - Personal AI Assistant
REM Publisher: Devendra Singh Meena (devendrarj25)
REM
REM Installs, repairs or updates ONLY Node.js, and needs no Node.js and no npm itself (plain CMD and PowerShell). It is the way back
REM when "npm" is not recognized, and the by-hand way to apply the newer Node.js release that setup reports.
REM   Node.js missing or not answering   the newest LTS of the line this app is built on (config\toolchain-versions.json, nodeLine)
REM                                      is installed from the official nodejs.org MSI, after its SHA-256 (SHASUMS256.txt) and the
REM                                      OpenJS Foundation signature were checked; if that cannot be done, the supported floor
REM                                      release, then a per-user copy, so the PC always ends with a Node.js that answers
REM   Node.js installed and supported    kept; a newer release of the same line is installed as ONE Windows Installer upgrade
REM                                      (one Windows permission prompt, undone by Windows Installer when it fails), then node
REM                                      and npm are asked what they answer, and the old copy is put back when they do not
REM Nothing is installed with winget (an upgrade through it removes the old Node.js first). Double-click it, or run it from any CMD:
REM   scripts\update-node.cmd
REM The execution policy is relaxed for this one PowerShell process only; the PC's own policy is not changed.

REM A double-click (Explorer starts "cmd /c" with this file) would close the window at once, and the result with it.
REM It starts again in a window that stays open (cmd /k). Not from an open CMD, not on CI, not under npm run, not with FRIDAY_NO_PAUSE.
if defined FRIDAY_RELAUNCHED goto :friday_node_begin
if defined CI goto :friday_node_begin
if defined FRIDAY_NO_PAUSE goto :friday_node_begin
if defined npm_lifecycle_event goto :friday_node_begin
echo %CMDCMDLINE% | find /i " /s " >nul && goto :friday_node_begin
echo %CMDCMDLINE% | find /i "/c" | find /i "%~nx0" >nul || goto :friday_node_begin
set "FRIDAY_RELAUNCHED=1"
start "FRIDAY Node.js" cmd /k call "%~f0" %*
exit /b 0
:friday_node_begin

pushd "%~dp0.." || (echo [FRIDAY] project folder could not be opened & exit /b 1)

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-windows.ps1" -UpdateNode
set "FRIDAY_NODE_CODE=%ERRORLEVEL%"

REM The Node.js that was installed a moment ago is not on this window's PATH yet: it is added here.
REM The per-user copy is added first so that the machine copy ends up first on PATH, as in a new terminal (machine PATH before user PATH).
if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "PATH=%LOCALAPPDATA%\Programs\nodejs;%PATH%"
if exist "%ProgramFiles%\nodejs\node.exe" set "PATH=%ProgramFiles%\nodejs;%PATH%"

where node >nul 2>nul || goto :friday_node_missing
for /f "usebackq delims=" %%V in (`node --version`) do echo [FRIDAY] Node.js %%V answers in this window. Next: npm run setup
goto :friday_node_end

:friday_node_missing
echo [FRIDAY] Node.js is still not installed ^(exit code %FRIDAY_NODE_CODE%^): the reasons are listed above. Run scripts\update-node.cmd again, or install the LTS MSI from https://nodejs.org/en/download

:friday_node_end
popd
exit /b %FRIDAY_NODE_CODE%
