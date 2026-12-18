@echo off
title FRIDAY - setup

REM FRIDAY - Personal AI Assistant
REM Publisher: Devendra Singh Meena (devendrarj25)
REM
REM Setup that needs nothing installed first: no Node.js, no npm. Same setup as "npm run setup" (scripts\setup-windows.ps1,
REM which installs Node.js itself when it is missing); this wrapper only starts it, so a PC that has never had Node.js
REM can begin here. It is also the way back when Node.js has gone ("'npm' is not recognized"): npm cannot start then, this can.
REM scripts\update-node.cmd repairs or updates only Node.js. Double-click it, or run it from any CMD:
REM   scripts\setup-windows.cmd              the full setup
REM   scripts\setup-windows.cmd -Candidates  every switch of npm run setup is passed through
REM The execution policy is relaxed for this one PowerShell process only; the PC's own policy is not changed.

REM A double-click (Explorer starts "cmd /c" with this file) would close the window at once, and the result with it.
REM It starts again in a window that stays open (cmd /k) with every line kept, so no key press is needed and every exit
REM path stays readable. Not from an open CMD (its command line has no /c), not on CI, not under npm run or a program that starts it (cmd /d /s /c), not with FRIDAY_NO_PAUSE.
if defined FRIDAY_RELAUNCHED goto :friday_setup_begin
if defined CI goto :friday_setup_begin
if defined FRIDAY_NO_PAUSE goto :friday_setup_begin
if defined npm_lifecycle_event goto :friday_setup_begin
echo %CMDCMDLINE% | find /i " /s " >nul && goto :friday_setup_begin
echo %CMDCMDLINE% | find /i "/c" | find /i "%~nx0" >nul || goto :friday_setup_begin
set "FRIDAY_RELAUNCHED=1"
start "FRIDAY setup" cmd /k call "%~f0" %*
exit /b 0
:friday_setup_begin

pushd "%~dp0.." || (echo [FRIDAY] project folder could not be opened & exit /b 1)

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-windows.ps1" %*
set "FRIDAY_SETUP_CODE=%ERRORLEVEL%"

REM A Node.js installed a moment ago is not on this window's PATH yet: it is added here (the machine copy, and the per-user copy
REM the recovery installs when the machine copy cannot be restored), so "npm run setup" and "npm run doctor" work in this same
REM window afterwards.
REM The per-user copy is added first so that the machine copy ends up first on PATH, as in a new terminal (machine PATH before user PATH).
if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "PATH=%LOCALAPPDATA%\Programs\nodejs;%PATH%"
if exist "%ProgramFiles%\nodejs\node.exe" set "PATH=%ProgramFiles%\nodejs;%PATH%"

if "%FRIDAY_SETUP_CODE%"=="0" goto :friday_setup_ok
if "%FRIDAY_SETUP_CODE%"=="130" echo [FRIDAY] Setup was stopped. Run scripts\setup-windows.cmd again, it continues where it stopped.
if not "%FRIDAY_SETUP_CODE%"=="130" echo [FRIDAY] Setup ended with exit code %FRIDAY_SETUP_CODE%: the reasons are listed above. Run scripts\setup-windows.cmd again, it continues where it stopped.
goto :friday_setup_end

:friday_setup_ok
echo [FRIDAY] Setup finished. Next: npm run doctor, then scripts\build-windows.cmd

:friday_setup_end
popd
REM No key press is waited for: a double-clicked window was started again with cmd /k at the top and stays readable.
exit /b %FRIDAY_SETUP_CODE%
