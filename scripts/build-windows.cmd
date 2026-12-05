@echo off
setlocal EnableExtensions
title FRIDAY - Windows build

REM FRIDAY - Personal AI Assistant
REM Publisher: Devendra Singh Meena (devendrarj25)
REM
REM Thin wrapper. The phase list lives in scripts\build-pipeline.cjs so the
REM CMD pack, FRIDAY Release, and FRIDAY Test Build cannot drift apart.
REM
REM One command, three parts, each once:
REM   Part 1 - setup    the real setup (npm run setup): the toolchain and every dependency, the latest
REM                     stable release when missing or below the floor, what was verified a short while
REM                     ago is reused and not downloaded again
REM   Part 2 - doctor   ONE doctor pass (npm run doctor, once): what it can repair it repairs; what it
REM                     cannot becomes a NOTICE and the build starts anyway
REM   Part 3 - build    the 13 build phases, the requirement tests, then FRIDAY BUILD READY with the
REM                     files to install and what is left
REM Setup and doctor share one run id (FRIDAY_RUN_ID), so the build never repeats them.
REM On hosted CI the workflow ran setup and doctor as its own steps: this file only builds there.
REM
REM Usage (from the FRIDAY project root, wherever it lives):
REM   scripts\build-windows.cmd            installer + portable
REM   scripts\build-windows.cmd nsis       installer only
REM   scripts\build-windows.cmd portable   portable only
REM   scripts\build-windows.cmd dir        unpacked folder only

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

echo [FRIDAY] Part 1 of 3 - setup
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-windows.ps1"
set "FRIDAY_SETUP_CODE=%ERRORLEVEL%"
REM Ctrl+C in setup (exit 130) stops the whole build; every other setup code is a NOTICE below.
if "%FRIDAY_SETUP_CODE%"=="130" (call :friday_quickedit_restore & popd & exit /b 130)
REM A Node.js installed a moment ago is not on this window's PATH yet.
if exist "%ProgramFiles%\nodejs\node.exe" set "PATH=%ProgramFiles%\nodejs;%PATH%"
if not "%FRIDAY_SETUP_CODE%"=="0" echo [FRIDAY] NOTICE setup ended with exit code %FRIDAY_SETUP_CODE%: the reasons are listed above and the build goes on
where node >nul 2>nul || (echo [FRIDAY] Node.js at the engines floor of package.json is still missing after setup - close this window, open a new CMD and run this again & call :friday_quickedit_restore & popd & exit /b 1)

echo [FRIDAY] Part 2 of 3 - doctor (one pass)
node "%CD%\scripts\doctor.cjs" --once
set "FRIDAY_DOCTOR_CODE=%ERRORLEVEL%"
if "%FRIDAY_DOCTOR_CODE%"=="130" (call :friday_quickedit_restore & popd & exit /b 130)
if not "%FRIDAY_DOCTOR_CODE%"=="0" echo [FRIDAY] NOTICE doctor ended with exit code %FRIDAY_DOCTOR_CODE%: what is left is listed at the end and the build goes on
goto :friday_build_start

:friday_ci_skip
echo [FRIDAY] hosted CI: the workflow ran setup and doctor as its own steps; this file only builds
where node >nul 2>nul || (echo [FRIDAY] Node.js at the engines floor of package.json was not found - the workflow must set it up first & call :friday_quickedit_restore & popd & exit /b 1)

:friday_build_start
echo [FRIDAY] Part 3 of 3 - build
node "%CD%\scripts\build-pipeline.cjs" --channel production --caller cmd %*
set "FRIDAY_BUILD_CODE=%ERRORLEVEL%"
call :friday_quickedit_restore
if not "%FRIDAY_BUILD_CODE%"=="0" echo [FRIDAY] The build stopped with exit code %FRIDAY_BUILD_CODE%. Read the first error above, then run npm run doctor and this file again.
popd
REM A double-clicked window would close at once and hide the result: it waits for a key (never in CI, never from an open CMD).
if defined CI goto :friday_build_leave
if defined FRIDAY_NO_PAUSE goto :friday_build_leave
echo %CMDCMDLINE% | find /i "/c" | find /i "%~nx0" >nul && pause
:friday_build_leave
endlocal & exit /b %FRIDAY_BUILD_CODE%

:friday_quickedit_restore
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0setup-windows.ps1" -QuickEdit restore >nul 2>nul & exit /b 0
