@echo off
setlocal EnableExtensions
title FRIDAY - Windows build

REM FRIDAY - Personal AI Assistant
REM Publisher: Devendra Singh Meena (devendrarj25)
REM
REM Thin wrapper. The phase list lives in scripts\build-pipeline.cjs so the
REM CMD pack, FRIDAY Release, and FRIDAY Test Build cannot drift apart.
REM
REM One command, three parts, each only when this PC needs it (scripts\build-gate.cjs reads the readiness that setup
REM and doctor recorded for THIS PC in runtime\readiness.json):
REM   ready        setup or doctor already left no required item open: Parts 1 and 2 do not run, the build starts
REM   not ready    setup ran but a required item is open: ONE doctor pass, never setup again
REM   nothing      no record for this PC (a first run, or the PC changed): Part 1, then Part 2
REM   Part 1 - setup    the real setup (npm run setup): the toolchain and every dependency, the latest
REM                     stable release when missing or below the floor, what was verified a short while
REM                     ago is reused and not downloaded again
REM   Part 2 - doctor   ONE doctor pass (npm run doctor, once): what it can repair it repairs; a required item
REM                     it cannot repair ends the run with NOT READY FOR BUILD and the fix of each item; an item
REM                     FRIDAY installs later from Install Manager / Models never stops or repeats anything
REM   Part 3 - build    the 13 build phases, the requirement tests, then FRIDAY BUILD READY with the
REM                     files to install and what is left
REM Setup and doctor share one run id (FRIDAY_RUN_ID), so the build never repeats them.
REM The build never rewrites package-lock.json (FRIDAY_LOCK_READONLY): only npm run setup updates it.
REM FRIDAY_REDO_SETUP=1 asks for the full setup again.
REM On hosted CI the workflow ran setup and doctor as its own steps: this file only builds there.
REM
REM Usage (from the FRIDAY project root, wherever it lives):
REM   scripts\build-windows.cmd            installer + portable
REM   scripts\build-windows.cmd nsis       installer only
REM   scripts\build-windows.cmd portable   portable only
REM   scripts\build-windows.cmd dir        unpacked folder only

REM A double-click (Explorer starts "cmd /c" with this file) would close the window at once, and the result with it.
REM It starts again in a window that stays open (cmd /k) with every line kept, so no key press is needed and every exit
REM path stays readable. Not from an open CMD (its command line has no /c), not on CI, not under npm run or a program that starts it (cmd /d /s /c), not with FRIDAY_NO_PAUSE.
if defined FRIDAY_RELAUNCHED goto :friday_build_begin
if defined CI goto :friday_build_begin
if defined FRIDAY_NO_PAUSE goto :friday_build_begin
if defined npm_lifecycle_event goto :friday_build_begin
echo %CMDCMDLINE% | find /i " /s " >nul && goto :friday_build_begin
echo %CMDCMDLINE% | find /i "/c" | find /i "%~nx0" >nul || goto :friday_build_begin
set "FRIDAY_RELAUNCHED=1"
start "FRIDAY build" cmd /k call "%~f0" %*
exit /b 0
:friday_build_begin

pushd "%~dp0.." || (echo [FRIDAY] project folder could not be opened & exit /b 1)

REM A click inside this window turns on text selection (QuickEdit) and freezes the output until a key is pressed.
REM It is switched off for the build and put back at the end (best effort: a failure here never stops the build).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-windows.ps1" -QuickEdit off >nul 2>nul

set "FRIDAY_ON_CI="
if defined CI set "FRIDAY_ON_CI=1"
if defined GITHUB_ACTIONS set "FRIDAY_ON_CI=1"
if defined FRIDAY_ON_CI goto :friday_ci_skip

REM One run id for setup, doctor and the build (an id that is already there, from a caller, is kept).
if not defined FRIDAY_RUN_ID for /f "usebackq delims=" %%G in (`powershell -NoProfile -Command "[guid]::NewGuid().ToString('N')"`) do set "FRIDAY_RUN_ID=build-%%G"
if not defined FRIDAY_RUN_ID set "FRIDAY_RUN_ID=build-%RANDOM%%RANDOM%%RANDOM%"
if not defined FRIDAY_RUN_BY set "FRIDAY_RUN_BY=build"

REM The recorded readiness of this PC decides which part runs (0 ready, 10 doctor once, 15 refresh the packages, 20 setup then doctor).
set "FRIDAY_GATE_CODE=20"
where node >nul 2>nul || goto :friday_part1
REM The Node.js update the last setup left running replaces node.exe: wait here, in CMD, which holds no node.exe.
call :friday_wait_upgrade
node "%CD%\scripts\build-gate.cjs"
set "FRIDAY_GATE_CODE=%ERRORLEVEL%"
if "%FRIDAY_GATE_CODE%"=="0" goto :friday_gate_ready
if "%FRIDAY_GATE_CODE%"=="10" set "FRIDAY_SKIP_SETUP=1" & goto :friday_part2_only
REM Only the dependency files changed since the last verdict: the packages are refreshed here (Doctor does not run); a refresh that fails runs Doctor once.
if "%FRIDAY_GATE_CODE%"=="15" goto :friday_refresh
REM Doctor already ran on this PC and left a required item open: it is not run a second time; the run ends with the fix of each item.
if "%FRIDAY_GATE_CODE%"=="30" (node "%CD%\scripts\build-gate.cjs" --final & call :friday_quickedit_restore & popd & exit /b 1)

:friday_part1
echo [FRIDAY] Part 1 of 3 - setup
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-windows.ps1"
set "FRIDAY_SETUP_CODE=%ERRORLEVEL%"
REM Ctrl+C in setup (exit 130) stops the whole build; every other setup code is judged by the recorded readiness below.
if "%FRIDAY_SETUP_CODE%"=="130" (call :friday_quickedit_restore & popd & exit /b 130)
REM A Node.js installed a moment ago is not on this window's PATH yet (the machine copy, or the per-user copy the recovery installs).
REM The per-user copy is added first so that the machine copy ends up first on PATH, as in a new terminal (machine PATH before user PATH).
if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "PATH=%LOCALAPPDATA%\Programs\nodejs;%PATH%"
if exist "%ProgramFiles%\nodejs\node.exe" set "PATH=%ProgramFiles%\nodejs;%PATH%"
if not "%FRIDAY_SETUP_CODE%"=="0" echo [FRIDAY] NOTICE setup ended with exit code %FRIDAY_SETUP_CODE%: the reasons are listed above
where node >nul 2>nul || (echo [FRIDAY] Node.js at the engines floor of package.json is still missing after setup - close this window, open a new CMD and run scripts\setup-windows.cmd - it needs no npm - or scripts\update-node.cmd, then this file again & call :friday_quickedit_restore & popd & exit /b 1)
REM Setup that ended ready (no required item open) leaves Doctor nothing to repair: the doctor pass says so in one line.

:friday_part2_only
echo [FRIDAY] Part 2 of 3 - doctor (one pass)
call :friday_wait_upgrade
node "%CD%\scripts\doctor.cjs" --once
set "FRIDAY_DOCTOR_CODE=%ERRORLEVEL%"
if "%FRIDAY_DOCTOR_CODE%"=="130" (call :friday_quickedit_restore & popd & exit /b 130)
if not "%FRIDAY_DOCTOR_CODE%"=="0" echo [FRIDAY] NOTICE doctor ended with exit code %FRIDAY_DOCTOR_CODE%: what is left is listed below
REM A REQUIRED item still open after setup and the one doctor pass ends the run here, before any phase packages anything.
node "%CD%\scripts\build-gate.cjs" --final
if not "%ERRORLEVEL%"=="0" (call :friday_quickedit_restore & popd & exit /b 1)
goto :friday_build_start

:friday_refresh
node "%CD%\scripts\build-gate.cjs" --refresh
if "%ERRORLEVEL%"=="0" goto :friday_gate_ready
set "FRIDAY_SKIP_SETUP=1"
goto :friday_part2_only

:friday_gate_ready
set "FRIDAY_SKIP_SETUP=1"
set "FRIDAY_SKIP_DOCTOR=1"
goto :friday_build_start

:friday_ci_skip
echo [FRIDAY] hosted CI: the workflow ran setup and doctor as its own steps; this file only builds
where node >nul 2>nul || (echo [FRIDAY] Node.js at the engines floor of package.json was not found - the workflow must set it up first & call :friday_quickedit_restore & popd & exit /b 1)

:friday_build_start
echo [FRIDAY] Part 3 of 3 - build
node "%CD%\scripts\build-pipeline.cjs" --channel production --caller cmd %*
set "FRIDAY_BUILD_CODE=%ERRORLEVEL%"
call :friday_quickedit_restore
if not "%FRIDAY_BUILD_CODE%"=="0" echo [FRIDAY] FAILED - exit code %FRIDAY_BUILD_CODE%. First error and fix: closing table above; saved to runtime\last-build-result.txt in the FRIDAY folder, and to release\BUILD-RESULT.txt too after a green build.
popd
REM No key press is waited for: the result stays on screen (a double-clicked window was started again with cmd /k at the top).
endlocal & exit /b %FRIDAY_BUILD_CODE%

:friday_quickedit_restore
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-windows.ps1" -QuickEdit restore >nul 2>nul & exit /b 0

REM The Node.js / npm update window that setup starts as it ends (a visible PowerShell window: one Windows Installer upgrade of a checked
REM installer, node and npm answer-checked afterwards) replaces node.exe. It waits only for node.exe parents, never for this window, so every
REM node.exe started here (gate, Doctor, build) would race it. This waits for it (until it removes its lock; the window stays open after it is done), up to 15 minutes, with no node.exe running; a command that
REM runs on node.exe (Doctor, the build phases) never waits for it, it ends with exit code 75 and says the window is still open.
REM A lock older than 15 minutes is stale (a closed window or a reboot left it, and its pid may now be another PowerShell): no wait, the same rule as setup.
:friday_wait_upgrade
if not exist "%TEMP%\friday-running-tools-upgrade.lock" exit /b 0
powershell -NoProfile -ExecutionPolicy Bypass -Command "$p = 0; try { $p = [int](Get-Content -LiteralPath (Join-Path $env:TEMP 'friday-running-tools-upgrade.lock') -Raw).Trim() } catch { }; $age = 0; try { $age = ((Get-Date) - (Get-Item -LiteralPath (Join-Path $env:TEMP 'friday-running-tools-upgrade.lock')).LastWriteTime).TotalSeconds } catch { }; $q = $null; if ($p -gt 0 -and $p -ne $PID) { $q = Get-Process -Id $p -ErrorAction SilentlyContinue }; if ($q -and $q.ProcessName -match 'powershell' -and $age -lt 900) { Write-Host '[FRIDAY] the Node.js / npm update window from the last setup is still open: answer its Windows prompt; waiting up to 15 min'; $end = (Get-Date).AddSeconds(900); while ((Test-Path -LiteralPath (Join-Path $env:TEMP 'friday-running-tools-upgrade.lock')) -and (Get-Process -Id $p -ErrorAction SilentlyContinue) -and ((Get-Date) -lt $end)) { Start-Sleep -Seconds 1 } }; Remove-Item -LiteralPath (Join-Path $env:TEMP 'friday-running-tools-upgrade.lock') -Force -ErrorAction SilentlyContinue" 2>nul
exit /b 0
