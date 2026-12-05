@echo off
title FRIDAY - setup

REM FRIDAY - Personal AI Assistant
REM Publisher: Devendra Singh Meena (devendrarj25)
REM
REM Setup that needs nothing installed first: no Node.js, no npm. Same setup as "npm run setup" (scripts\setup-windows.ps1,
REM which installs Node.js itself when it is missing); this wrapper only starts it, so a PC that has never had Node.js
REM can begin here. Double-click it, or run it from any CMD:
REM   scripts\setup-windows.cmd              the full setup
REM   scripts\setup-windows.cmd -Candidates  every switch of npm run setup is passed through
REM The execution policy is relaxed for this one PowerShell process only; the PC's own policy is not changed.

pushd "%~dp0.." || (echo [FRIDAY] project folder could not be opened & pause & exit /b 1)

powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-windows.ps1" %*
set "FRIDAY_SETUP_CODE=%ERRORLEVEL%"

REM A Node.js installed a moment ago is not on this window's PATH yet: it is added here, so "npm run setup" and
REM "npm run doctor" work in this same window afterwards.
if exist "%ProgramFiles%\nodejs\node.exe" set "PATH=%ProgramFiles%\nodejs;%PATH%"

if "%FRIDAY_SETUP_CODE%"=="0" goto :friday_setup_ok
if "%FRIDAY_SETUP_CODE%"=="130" echo [FRIDAY] Setup was stopped. Run scripts\setup-windows.cmd again, it continues where it stopped.
if not "%FRIDAY_SETUP_CODE%"=="130" echo [FRIDAY] Setup ended with exit code %FRIDAY_SETUP_CODE%: the reasons are listed above. Run scripts\setup-windows.cmd again, it continues where it stopped.
goto :friday_setup_end

:friday_setup_ok
echo [FRIDAY] Setup finished. Next: npm run doctor, then scripts\build-windows.cmd

:friday_setup_end
popd
REM A double-click (Explorer starts "cmd /c" with this file) would close the window at once, and the result with it: wait for a key
REM then. Not from an open CMD (its command line has no /c), not on CI, and not when the caller sets FRIDAY_NO_PAUSE.
if defined CI goto :friday_setup_leave
if defined FRIDAY_NO_PAUSE goto :friday_setup_leave
echo %CMDCMDLINE% | find /i "/c" | find /i "%~nx0" >nul && pause
:friday_setup_leave
exit /b %FRIDAY_SETUP_CODE%
