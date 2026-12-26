; FRIDAY — NSIS installer customisation
;
; ONE ROOT. Setup asks a single question - "Where should FRIDAY live?" - and
; everything follows from that one folder:
;   <root>\App\        the program files ($INSTDIR)
;   <root>\database\, memory\, models\, ...  the data, as siblings
;
; Three guarantees are encoded here:
;   1. Setup asks for ONE folder, reuses an existing FRIDAY root and never
;      nests FRIDAY inside FRIDAY (or App inside App).
;   2. A normal uninstall removes only <root>\App plus registry values, and
;      keeps every data folder in <root> exactly as it is.
;   3. Uninstall offers one explicit, unticked "Delete all FRIDAY data too"
;      choice, which - and only which - removes the whole <root>, and only a <root>
;      Setup made; from a folder it adopted only FRIDAY's own data folders go.

; Custom include files are parsed before electron-builder's standard headers in
; builder 25. Include the guarded NSIS headers used below so all macros exist at
; parse time; their include guards prevent duplicate definitions later.
!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "WordFunc.nsh"
!include "friday-version.nsh"

; The answer of a closer run with nsExec::ExecToStack, which pushes its exit code ("error" when it could not start) and,
; when it ran, its output: $0 the code, $1 the output ("" when there was none). The marker pushed before the call is taken
; off the stack in both cases, so the stack is never left unbalanced.
!macro FridayCloseResult
  Pop $0
  Pop $1
  ${If} $1 == "@friday-close@"
    StrCpy $1 ""
  ${Else}
    Exch $1
    Pop $1
  ${EndIf}
!macroend

; electron-builder's stock check shows a modal "FRIDAY is running" prompt and
; only targets the parent image. FRIDAY owns a kernel and Chromium child tree,
; so Setup/Uninstall closes that exact installed tree and waits for its files
; to become exclusively openable before replacing or removing them.
; Setup runs the closing helper it ships (extracted to its own plug-in folder): the copy in $INSTDIR is the one the
; previous build installed, so a fix to the helper would only reach the PC one reinstall later. The uninstaller runs its
; own copy in $INSTDIR, which is the same build. The helper answers 0 (FRIDAY is closed), 3 (something is still running,
; one "Still running:" line each) or anything else (it could not run at all: an execution policy set by Group Policy, a
; blocked script). Only 3 means "could not be closed"; for anything else the simpler inline closer runs, and when PowerShell
; cannot run at all, FRIDAY's own built-in closer (FridayBuiltinClose: only programs that run from $INSTDIR are ended). A
; failure names what is still running and offers Retry; Cancel (and every silent run) ends with exit code 2, which the
; app's updater reads (electron/update-safety.cjs). Nothing has been changed on the PC before this point.
!macro customCheckAppRunning
  DetailPrint "Closing FRIDAY and waiting for its files to be released..."
  ; __UNINSTALL__ is NSIS's own mark of uninstaller code (un.checkAppRunning); Setup's install section has none.
  !ifdef __UNINSTALL__
  !else
    InitPluginsDir
    File "/oname=$PLUGINSDIR\close-friday.ps1" "${BUILD_RESOURCES_DIR}\close-friday.ps1"
  !endif
  friday_close_again:
  StrCpy $1 ""
  !ifdef __UNINSTALL__
    IfFileExists "$INSTDIR\resources\installer\build\close-friday.ps1" 0 friday_inline_close
    Push "@friday-close@"
    nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\installer\build\close-friday.ps1" -InstallDir "$INSTDIR"'
    !insertmacro FridayCloseResult
  !else
    Push "@friday-close@"
    nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\close-friday.ps1" -InstallDir "$INSTDIR"'
    !insertmacro FridayCloseResult
  !endif
  StrCmp $0 "0" friday_close_done
  StrCmp $0 "3" friday_close_done
  DetailPrint "The closing helper could not run (code $0)."
  DetailPrint "FRIDAY's simpler closer is used instead."
  ; Named in both passes (Setup reaches it only from here): makensis -WX fails the build on a label nothing jumps to.
  Goto friday_inline_close
  friday_inline_close:
    ; Upgrading an older build may predate the packaged lifecycle helper. Match
    ; the executable by its full path and let taskkill close only that PID tree.
    IfFileExists "$INSTDIR\FRIDAY.exe" 0 friday_builtin_close
    ; The program folder travels in the environment of the helper, not in its command line: an apostrophe in a folder or
    ; user name would end the PowerShell quote and break the match, or inject a command into it.
    System::Call 'Kernel32::SetEnvironmentVariable(t "FRIDAY_CLOSE_DIR", t "$INSTDIR")'
    Push "@friday-close@"
    nsExec::ExecToStack '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$d=$$env:FRIDAY_CLOSE_DIR;$$e=$$d+$\'\FRIDAY.exe$\';$$p=Get-CimInstance Win32_Process|?{$$_.ExecutablePath -and ($$_.ExecutablePath -ieq $$e -or $$_.ExecutablePath.StartsWith($$d+$\'\$\',[StringComparison]::OrdinalIgnoreCase))};foreach($$x in $$p){& $$env:SystemRoot\System32\taskkill.exe /PID $$x.ProcessId /T /F|Out-Null};for($$i=0;$$i -lt 80;$$i++){$$p=@(Get-CimInstance Win32_Process|?{$$_.ExecutablePath -and ($$_.ExecutablePath -ieq $$e -or $$_.ExecutablePath.StartsWith($$d+$\'\$\',[StringComparison]::OrdinalIgnoreCase))});if($$p.Count -eq 0){exit 0};Start-Sleep -Milliseconds 250};foreach($$x in $$p){$\'Still running: $\'+$$x.Name+$\' (process $\'+$$x.ProcessId+$\')$\'};exit 3"'
    !insertmacro FridayCloseResult
    StrCmp $0 "0" friday_close_done
    StrCmp $0 "3" friday_close_done
    DetailPrint "PowerShell could not run (code $0)."
    DetailPrint "FRIDAY's built-in closer is used instead."
  friday_builtin_close:
    ; No PowerShell at all: only programs that run from the program folder are ended, by FRIDAY's own process walk.
    !ifdef __UNINSTALL__
      Call un.FridayBuiltinClose
    !else
      Call FridayBuiltinClose
    !endif
  friday_close_done:
  ${If} $0 != 0
    DetailPrint "$1"
    ; /SD IDCANCEL and a non-zero exit code: a hidden update started by the app must not wait for a click, and the app's
    ; fallback (electron/update-safety.cjs) reads the exit code to know that Setup stopped. Retry closes again.
    !ifdef __UNINSTALL__
      MessageBox MB_RETRYCANCEL|MB_ICONSTOP "FRIDAY could not be closed completely, so nothing was removed.$\r$\n$\r$\n$1$\r$\nClose FRIDAY (and the portable FRIDAY, if it is open), then click Retry. Or click Cancel and run the uninstaller again later." /SD IDCANCEL IDRETRY friday_close_again
    !else
      MessageBox MB_RETRYCANCEL|MB_ICONSTOP "FRIDAY could not be closed completely, so nothing was changed.$\r$\n$\r$\n$1$\r$\nClose FRIDAY (and the portable FRIDAY, if it is open), then click Retry. Or click Cancel and run Setup again later." /SD IDCANCEL IDRETRY friday_close_again
    !endif
    !ifmacrodef FridaySetupNote
      !insertmacro FridaySetupNote "app-running: FRIDAY could not be closed (code $0)"
    !endif
    SetErrorLevel 2
    Quit
  ${EndIf}
  ; Setup only, now that FRIDAY is closed and before electron-builder starts the old uninstaller: a FRIDAY folder pointer
  ; that names the program's own files is put right, so the uninstaller already on the PC (an older build) keeps the real
  ; FRIDAY folder and removes only the program.
  !ifdef __UNINSTALL__
  !else
    Call FridayPointerHeal
  !endif
  ; Setup only (the uninstaller runs this check too, and the macro is defined only in Setup's pass): FRIDAY Test's profile
  ; is set aside now that the app is closed, and before electron-builder starts the old uninstaller (installSection.nsh:
  ; CHECK_APP_RUNNING, then uninstallOldVersion).
  !ifmacrodef FridayTestProfileAside
    !insertmacro FridayTestProfileAside
  !endif
  ; Setup only, and only now that FRIDAY is closed and before the first change to the PC: the ownership mark is written
  ; provisionally (a Setup cut off from here on is recognised by the next one), then the installed program is copied
  ; aside (a Setup that cannot finish puts it back). Neither runs in the uninstaller's pass (the macros are not defined there).
  !ifmacrodef FridayProvisionalMark
    !insertmacro FridayProvisionalMark
    Call FridayAppAside
  !endif
!macroend

; FRIDAY'S BUILT-IN CLOSER, for a PC where PowerShell cannot run at all. Every process is listed (Toolhelp), and one whose
; program file lies inside $INSTDIR is ended (TerminateProcess, never a process tree, so a Setup the app started is never
; taken with it); this process itself and an uninstaller ("Uninstall *.exe") are never ended. The list is walked again every
; quarter second for up to ten seconds, until nothing runs from the program folder. PROCESSENTRY32W is read as the 32-bit
; layout NSIS installers have. Out: $0 "0" when nothing runs from $INSTDIR any more, "3" when something still does, with one
; "Still running: <name> (process <id>)" line each in $1. $R0-$R9 are saved and restored. One body for both passes: Setup's
; FridayBuiltinClose and the uninstaller's un.FridayBuiltinClose.
!macro FridayBuiltinCloseBody
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  Push $R7
  Push $R8
  Push $R9
  StrCpy $R6 "0"
  System::Call 'Kernel32::GetCurrentProcessId()i .R6'
  StrLen $R8 "$INSTDIR\"
  StrCpy $R7 "0"
  friday_bc_round:
    StrCpy $R9 ""
    StrCpy $R0 "-1"
    System::Call 'Kernel32::CreateToolhelp32Snapshot(i 2, i 0)p .R0'
    ; INVALID_HANDLE_VALUE, however the System plug-in spells it.
    ${If} $R0 == "-1"
    ${OrIf} $R0 == "4294967295"
    ${OrIf} $R0 == "0"
    ${OrIf} $R0 == ""
      StrCpy $R9 "Still running: the list of programs could not be read$\r$\n"
      Goto friday_bc_end
    ${EndIf}
    System::Call '*(&l4, i, i, p, i, i, i, i, i, &w260)p .R1'
    StrCpy $R3 "0"
    System::Call 'Kernel32::Process32FirstW(p R0, p R1)i .R3'
  friday_bc_next:
    StrCmp $R3 "0" friday_bc_listed
    StrCpy $R2 ""
    System::Call '*$R1(i, i, i .R2)'
    ${If} $R2 != "$R6"
      StrCpy $R3 "0"
      System::Call 'Kernel32::OpenProcess(i 4097, i 0, i R2)p .R3'
      ${If} $R3 == "0"
        System::Call 'Kernel32::OpenProcess(i 4096, i 0, i R2)p .R3'
      ${EndIf}
      ${If} $R3 != "0"
        StrCpy $R4 ""
        StrCpy $R5 "0"
        System::Call 'Kernel32::QueryFullProcessImageNameW(p R3, i 0, w .R4, *i ${NSIS_MAX_STRLEN})i .R5'
        ${If} $R5 == "0"
          StrCpy $R4 ""
        ${EndIf}
        StrCpy $R5 "$R4" $R8
        ${If} $R4 != ""
        ${AndIf} $R5 == "$INSTDIR\"
          ${GetFileName} "$R4" $R5
          StrCpy $R4 "$R5" 10
          ${If} $R4 != "Uninstall "
            System::Call 'Kernel32::TerminateProcess(p R3, i 1)'
            StrCpy $R5 "Still running: $R5 (process $R2)"
            StrCpy $R9 "$R9$R5$\r$\n"
          ${EndIf}
        ${EndIf}
        System::Call 'Kernel32::CloseHandle(p R3)'
      ${EndIf}
    ${EndIf}
    StrCpy $R3 "0"
    System::Call 'Kernel32::Process32NextW(p R0, p R1)i .R3'
    Goto friday_bc_next
  friday_bc_listed:
    System::Free $R1
    System::Call 'Kernel32::CloseHandle(p R0)'
    StrCmp $R9 "" friday_bc_end
    IntOp $R7 $R7 + 1
    ${If} $R7 < 40
      Sleep 250
      Goto friday_bc_round
    ${EndIf}
  friday_bc_end:
  StrCpy $1 "$R9"
  StrCpy $0 "0"
  ${If} $R9 != ""
    StrCpy $0 "3"
  ${EndIf}
  Pop $R9
  Pop $R8
  Pop $R7
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
!macroend

; The first pass builds the uninstaller. Do not declare installer-only page
; functions in that pass or NSIS warning 6010 is treated as a fatal error.
; THE PROGRAM FOLDER of this product. FRIDAY Test shares the FRIDAY folder's
; models, voices and runtime with the official FRIDAY (its own data lives in
; <root>\profiles\test), but it must never install over, or uninstall, the
; official program files, so it has a program folder of its own.
; Owner decision: FRIDAY Test's Python environment stays inside TestApp (repair-runtime.ps1 maps only App to <root>\runtime\.venv), so a Test update rebuilds it.
!if "${PRODUCT_NAME}" == "FRIDAY Test"
  !define FRIDAY_APP_DIR "TestApp"
  ; "-8" is the length of "\TestApp", counted from the end of a path.
  !define FRIDAY_APP_TAIL "-8"
!else
  !define FRIDAY_APP_DIR "App"
  ; "-4" is the length of "\App", counted from the end of a path.
  !define FRIDAY_APP_TAIL "-4"
!endif
; The official FRIDAY's program folder, in both products: FRIDAY Test reads where an installed FRIDAY lives.
!define FRIDAY_MAIN_APP_DIR "App"
!define FRIDAY_DEFAULT_ROOT_NAME "FRIDAY-AI-ASSISTANT"
!define FRIDAY_MAIN_APP_TAIL "-4"
; FRIDAY Test's program folder, in both products: FRIDAY's own Setup reads where an installed FRIDAY Test lives.
!define FRIDAY_TEST_APP_DIR "TestApp"
!define FRIDAY_TEST_APP_TAIL "-8"
; The value under HKCU\Software\FRIDAY that remembers the newest version of this product that wrote the shared folder's data
; (the downgrade check reads it after a keep-uninstall removed the Apps & Features entry); FRIDAY Test has its own, so the
; two products never gate each other.
!if "${PRODUCT_NAME}" == "FRIDAY Test"
  !define FRIDAY_DATA_VERSION "DataVersionTest"
!else
  !define FRIDAY_DATA_VERSION "DataVersion"
!endif

; Which folder this is, for the OwnedRoot stamp: "<creation time>-<volume serial>-<file index high>-<file index low>", all
; decimal, from GetFileInformationByHandle (BY_HANDLE_FILE_INFORMATION, 52 bytes: creation time at 4, volume serial at 28,
; file index at 44 and 48). A folder deleted by hand and made again under the same name gets a new file index even when
; NTFS tunnelling hands it the old creation time, so an old mark never passes to it; the stamp is only compared for
; equality. Opened without following a link (backup semantics + open reparse point) with FILE_READ_ATTRIBUTES (128), the
; access the file-information call needs (the documentation names GENERIC_READ; read-attributes is what the call reads).
; Only values that adding or removing files and sub-folders never changes are read (not the last access, last write, attributes or
; link count), so a root Setup made and the owner filled later with its own sub-folders keeps its stamp on NTFS, ReFS and FAT.
; In: VAR the folder. Out: VAR the stamp, or "" when Windows does not give it. $R0-$R6 are saved and restored.
!macro FridayFolderStampBody VAR
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  StrCpy $R0 "${VAR}"
  StrCpy ${VAR} ""
  StrCpy $R1 "-1"
  System::Call 'Kernel32::CreateFileW(w R0, i 128, i 7, i 0, i 3, i 35651584, i 0)i .R1'
  ${If} $R1 != "-1"
  ${AndIf} $R1 != 0
  ${AndIf} $R1 != "4294967295"
    System::Alloc 52
    Pop $R3
    StrCpy $R2 "0"
    System::Call 'Kernel32::GetFileInformationByHandle(i R1, i R3)i .R2'
    System::Call 'Kernel32::CloseHandle(i R1)'
    ${If} $R2 != 0
      StrCpy $R0 ""
      System::Call '*$R3(i, l .R0, l, l, i .R4, i, i, i, i .R5, i .R6)'
      ${If} $R0 != ""
      ${AndIf} $R0 != 0
        StrCpy ${VAR} "$R0-$R4-$R5-$R6"
      ${EndIf}
    ${EndIf}
    System::Free $R3
  ${EndIf}
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
!macroend

; In: ${VAR} a folder. Out: ${VAR} "1" when, at any depth, it holds nothing but folders and the placeholders
; Git keeps (.gitkeep, .gitignore): FRIDAY's own empty skeleton (up to 1.3.5.7 her source folder held one for every data folder),
; not data of the owner. A file of any other name, or a junction or symbolic link anywhere in it (never followed), makes it
; "0". The folders still to look at wait on the NSIS stack above a "|" marker. $R0-$R4 are saved and restored.
!macro FridayIsSkeletonBody VAR
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  StrCpy $R4 "1"
  Push "|"
  Push ${VAR}
  friday_skel_next:
    Pop $R0
    StrCmp $R0 "|" friday_skel_done
    StrCmp $R4 "0" friday_skel_next
    FindFirst $R1 $R2 "$R0\*.*"
    StrCmp $R1 "" friday_skel_next
  friday_skel_item:
    StrCmp $R2 "" friday_skel_close
    StrCmp $R2 "." friday_skel_more
    StrCmp $R2 ".." friday_skel_more
    StrCmp $R2 ".gitkeep" friday_skel_more
    StrCmp $R2 ".gitignore" friday_skel_more
    ; 16 = a folder; 0x400 (a link) or anything else that is not a plain folder is data.
    StrCpy $R3 "-1"
    System::Call 'Kernel32::GetFileAttributesW(w "$R0\$R2")i .R3'
    IntOp $R3 $R3 & 1040
    StrCmp $R3 "16" friday_skel_dir
    StrCpy $R4 "0"
    Goto friday_skel_close
  friday_skel_dir:
    Push "$R0\$R2"
  friday_skel_more:
    FindNext $R1 $R2
    Goto friday_skel_item
  friday_skel_close:
    FindClose $R1
    Goto friday_skel_next
  friday_skel_done:
  StrCpy ${VAR} "$R4"
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
!macroend

!ifndef BUILD_UNINSTALLER

Var FridayRoot
Var FridayRootText
Var FridayDetected
Var FridayDetectedText
; Why the chosen folder is refused ("" when it is fine), the folder a CMD build left Setup in, and whether Setup may mark
; the folder as FRIDAY's own ("1", "0", or "refused" when the owner said No).
Var FridayRootMsg
Var FridayBuildRoot
; The remembered folder that is gone (moved or deleted by hand), when there was one; and "1" once the sync warning was asked.
Var FridayRootStale
Var FridayRootSynced
Var FridayRootOwned
; "1" when the folder is on the unsafe list (a user or system folder) and nothing else is wrong with it: only an update of a
; FRIDAY that already lives there may go on (FridayRootGate). "1" too when the folder holds nothing but, at most, an empty
; program folder. The data folders that were already there when the owner adopted a folder with files of his own.
Var FridayRootSoft
Var FridayRootEmpty
Var FridayRootPre
; In and out of FridayIsSkeleton: a folder, then "1" when it holds nothing but Git's placeholders.
Var FridayRootSkel
; The legacy-root proof (FridayLegacyRoot): what the old Setup registered, read in customInit where electron-builder's keys
; exist (FridayLegacyProbe), the answer ("1" or "0"), and the path in and out of FridayNormalizeSpelling.
Var FridayLegacyLoc
Var FridayLegacyUn
Var FridayLegacyOk
Var FridayNormIn
Var FridayNormOut

; ${DirState}: 0 for an empty folder, 1 for a folder that holds something, -1 for no folder (FileFunc).
!insertmacro DirState
!insertmacro GetTime
; ${GetSize}: the size (in KB) and the number of files and folders under a folder, for the program folder's safety copy.
!insertmacro GetSize

; ONE ROOT MODEL
; --------------
; The user picks a single folder, e.g. D:\FRIDAY. Inside it:
;   <root>\App\      the installed program files ($INSTDIR)
;   <root>\database\, memory\, models\, agents\, skills\, plugins\, ... the
;                    data folders defined by electron/friday-contract.cjs
; HKCU\Software\FRIDAY\WorkspacePath keeps pointing at <root> — the same
; pointer friday-paths.cjs / rootFromEnv() already read. There is no second
; root-tracking mechanism.
;
; Silent installs and in-place upgrades do not visit the custom folder page,
; so the same values are established here, in this order:
;   1. an explicit "/D=<root>" on the command line (silent installs, CI lifecycle tests, scripted deployments);
;   2. the folder a CMD build left Setup in (the folder that holds scripts\build-windows.cmd), except for the app's own update;
;   3. the folder HKCU\Software\FRIDAY\WorkspacePath remembers, or the parent of the program folder electron-builder
;      remembers (a remembered folder that is gone is passed over by a silent Setup, and named by the wizard);
;   4. the default, <profile>\FRIDAY-AI-ASSISTANT (any other name works; the name is never used to find the root).
; NSIS takes "/D=" out of $CMDLINE and writes it into $INSTDIR, and electron-builder may then replace $INSTDIR with the
; folder an earlier installation remembers, so neither tells whether /D was given. The raw command line of the process
; is read instead; $FridayCmdRoot is "1" and $FridayCmdValue the folder wherever electron-builder's GetDParameter
; (multiUser.nsh) finds one and puts it into $INSTDIR: the first "/D=" or "/d=" anywhere in the parameters (not in the program's
; own path), to the end of the line. So every folder Setup could be told about is checked, and none is silently dropped.
Var FridayCmdRoot
Var FridayCmdValue
Var FridayIsUpdate
; FridayHasCmdWord and FridayHasCmdText: in, a switch ("/ALLOWDOWNGRADE", "/allusers"); out, "1" when it is there.
Var FridayCmdWord
Var FridayCmdHit
; In and out of FridayFolderStamp (a folder, then its creation time) and of FridayStripSuffix (a version, then its release part).
Var FridayRootStamp
Var FridayVer
; FridayInstalledIsNewer: in, a version read from the registry; out, "1" when it is newer than this Setup's version.
Var FridayVerIn
Var FridayVerHit
; FridayProductionRoot: out, the folder an installed FRIDAY uses ("" when FRIDAY is not installed).
Var FridayProdRoot
; FRIDAY Test's profile set aside for an update: the folder it was renamed to ("" when none), and what the old
; installation's keys say (its uninstaller, its program folder), read in the macro where electron-builder defines them.
Var FridayTestKeep
Var FridayTestOld
Var FridayTestLoc
; FRIDAY Test's old Python runtime, renamed out of its program folder for an update ("" when none).
Var FridayTestRuntime
Var FridayTestRuntimeMode
; FridayTestSplitRoot: out, the folder an installed FRIDAY Test lives in when this FRIDAY Setup would move the pointer away.
Var FridayTestRoot
; The downgrade check: which FRIDAY is newer, in the words of the message.
Var FridayVerWho
; SETUP NOTES. Every silent refusal (exit code 2) and every check Windows could not answer (a call that failed, an
; unknown drive type) appends one ASCII line "<product> <version> <guard>: <reason>" to $TEMP\friday-setup-refusal.txt,
; so a hidden update or a scripted install says why it stopped (the installer smoke prints the file). In: $FridayNote.
Var FridayNote
; Why the folder check refused ($FridayRootMsg is the owner's text; this is the short guard name for the note).
Var FridayRootWhy
; Why a refusal of the folder gate happened, for FridayRootRefuse's note.
Var FridayRefuseWhy
; The root whose program-folder safety copy FridayAppSettle looks at, and "1" while FridayWriteOwnMarks writes the
; provisional (first) ownership mark.
Var FridayAppRoot
Var FridayMarkPending
Function FridayWriteNote
  Push $R0
  ClearErrors
  FileOpen $R0 "$TEMP\friday-setup-refusal.txt" a
  ${IfNot} ${Errors}
    FileSeek $R0 0 END
    FileWrite $R0 "${PRODUCT_NAME} ${FRIDAY_DISPLAY_VERSION} $FridayNote$\r$\n"
    FileClose $R0
  ${EndIf}
  ClearErrors
  Pop $R0
FunctionEnd
!macro FridaySetupNote Text
  StrCpy $FridayNote "${Text}"
  Call FridayWriteNote
!macroend
; Setup's built-in closer (customCheckAppRunning, when PowerShell cannot run).
Function FridayBuiltinClose
  !insertmacro FridayBuiltinCloseBody
FunctionEnd
Function FridayDetectCmdRoot
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  StrCpy $FridayCmdRoot "0"
  StrCpy $FridayCmdValue ""
  StrCpy $R2 ""
  System::Call 'Kernel32::GetCommandLineW()w .R2'
  ; The program's own path comes first (in quotes, or up to the first space) and is not a parameter.
  StrCpy $R0 0
  StrCpy $R3 " "
  StrCpy $R1 "$R2" 1
  ${If} $R1 == "$\""
    StrCpy $R3 "$\""
    StrCpy $R0 1
  ${EndIf}
  friday_cmd_name:
    StrCpy $R1 "$R2" 1 $R0
    StrCmp $R1 "" friday_cmd_done
    IntOp $R0 $R0 + 1
    StrCmp $R1 $R3 friday_cmd_loop friday_cmd_name
  ; Then "/D=" (or "/d=") anywhere in the parameters, the first one, as GetDParameter takes it: the rest of the line.
  friday_cmd_loop:
    StrCpy $R1 "$R2" 3 $R0
    StrCmp $R1 "" friday_cmd_done
    StrCmp $R1 "/D=" friday_cmd_found
    IntOp $R0 $R0 + 1
    Goto friday_cmd_loop
  friday_cmd_found:
    IntOp $R0 $R0 + 3
    StrCpy $FridayCmdValue "$R2" "" $R0
    ; Spaces or tabs after the value (a launcher that adds one) are not part of the folder: Windows never ends a folder
    ; name with one, and NSIS' own /D= ends where the line ends.
  friday_cmd_trim:
    StrCpy $R1 "$FridayCmdValue" 1 -1
    StrCmp $R1 " " friday_cmd_cut
    StrCmp $R1 "$\t" friday_cmd_cut
    Goto friday_cmd_trimmed
  friday_cmd_cut:
    StrCpy $FridayCmdValue "$FridayCmdValue" -1
    Goto friday_cmd_trim
  friday_cmd_trimmed:
    ; A value written in quotes ("/D=C:\My Dir") keeps its closing quote on the command line.
    StrCpy $R1 "$FridayCmdValue" 1 -1
    ${If} $R1 == "$\""
      StrCpy $FridayCmdValue "$FridayCmdValue" -1
    ${EndIf}
    StrCpy $FridayCmdRoot "1"
  friday_cmd_done:
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; The CMD build (setup, doctor, build:win) leaves its installers in <folder>\installer\installers\<version>\ or
; <folder>\release\, inside the folder that holds scripts\build-windows.cmd and the owner's models, config and database.
; Setup started from there adopts that folder: the folder of the build is searched from Setup's own folder up to four
; levels (a network path and a drive root are never taken). One step: the folder in $R0 is the build folder, or $R0
; becomes its parent ("" when there is none).
!macro FridayBuildProbe
  ${If} $FridayBuildRoot == ""
  ${AndIf} $R0 != ""
    ${If} ${FileExists} "$R0\scripts\build-windows.cmd"
    ${OrIf} ${FileExists} "$R0\installer\manifests\local-build.json"
      StrCpy $FridayBuildRoot "$R0"
    ${Else}
      ${GetFileName} "$R0" $R1
      StrLen $R1 "$R1"
      IntOp $R1 $R1 + 1
      StrLen $R2 "$R0"
      IntOp $R2 $R2 - $R1
      ${If} $R2 < 4
        StrCpy $R0 ""
      ${Else}
        StrCpy $R0 "$R0" $R2
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

Function FridayDetectBuildRoot
  Push $R0
  Push $R1
  Push $R2
  StrCpy $FridayBuildRoot ""
  StrCpy $R0 "$EXEDIR"
  StrCpy $R1 "$R0" 2
  ${If} $R1 == "\\"
    StrCpy $R0 ""
  ${EndIf}
  ; A whole drive ("D:") is never the build folder, whatever sits in it.
  StrLen $R1 "$R0"
  ${If} $R1 < 4
    StrCpy $R0 ""
  ${EndIf}
  !insertmacro FridayBuildProbe
  !insertmacro FridayBuildProbe
  !insertmacro FridayBuildProbe
  !insertmacro FridayBuildProbe
  !insertmacro FridayBuildProbe
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; electron-builder's .onInit runs SetOutPath $INSTDIR first of all (installer.nsi), so a "/D=" folder and every missing folder
; above it exist before any check. When Setup refuses, it takes back exactly the folders THIS Setup made and nothing else: each
; folder from $INSTDIR up to the drive goes only when Windows says it was created after this Setup process started
; (GetProcessTimes, then GetFileTime on the folder itself, opened without following a link) and it is empty (RMDir WITHOUT
; /r). A folder that was already there - an existing installation, the owner's files, his own empty Music or Projects
; folder - is older than Setup and is never touched, whatever its name, and a whole drive never is. When Windows cannot tell
; when Setup started, nothing is removed. The process stands in $TEMP first: a folder it stands in cannot go.
Function FridayDropEmptyFolders
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  SetOutPath "$TEMP"
  ; When this process started, as a file time (64 bits, 100 ns steps); "" when Windows does not say.
  StrCpy $R3 ""
  StrCpy $R2 "0"
  System::Call 'Kernel32::GetProcessTimes(i -1, *l .R3, *l .R4, *l .R4, *l .R4)i .R2'
  ${If} $R2 == 0
  ${OrIf} $R3 == 0
    StrCpy $R3 ""
  ${EndIf}
  StrCpy $R0 "$INSTDIR"
  friday_drop_next:
    StrCmp $R3 "" friday_drop_done
    StrLen $R2 "$R0"
    ${If} $R2 < 4
      Goto friday_drop_done
    ${EndIf}
    ; The folder in its full spelling ("." and ".." resolved), without a trailing backslash; a drive is never removed.
    StrCpy $R1 ""
    StrCpy $R2 "0"
    System::Call 'Kernel32::GetFullPathNameW(w R0, i ${NSIS_MAX_STRLEN}, w .R1, i 0)i .R2'
    StrLen $R2 "$R1"
    ${If} $R2 > 3
      IntOp $R2 $R2 - 1
      StrCpy $R4 "$R1" 1 $R2
      ${If} $R4 == "\"
        StrCpy $R1 "$R1" $R2
      ${EndIf}
      StrLen $R2 "$R1"
    ${EndIf}
    ${If} $R2 > 3
      ; When the folder was made: access 128 (read attributes), share 7, 3 = open existing, flags 0x02000000 (backup
      ; semantics, so a folder can be opened) + 0x00200000 (open the reparse point: a link answers with its own time).
      StrCpy $R4 "-1"
      System::Call 'Kernel32::CreateFileW(w R1, i 128, i 7, i 0, i 3, i 35651584, i 0)i .R4'
      ${If} $R4 != "-1"
      ${AndIf} $R4 != 0
      ${AndIf} $R4 != "4294967295"
        StrCpy $R5 ""
        StrCpy $R2 "0"
        System::Call 'Kernel32::GetFileTime(i R4, *l .R5, i 0, i 0)i .R2'
        System::Call 'Kernel32::CloseHandle(i R4)'
        ${If} $R2 != 0
        ${AndIf} $R5 != ""
          ; "1" when the folder is older than this Setup: it was already there, and it stays.
          System::Int64Op $R5 < $R3
          Pop $R2
          ${If} $R2 == 0
            RMDir "$R1"
          ${EndIf}
        ${EndIf}
      ${EndIf}
    ${EndIf}
    ; One folder up, by the spelling Setup was given ("D:\FRIDAY\App" -> "D:\FRIDAY"); a drive ends the walk.
    ${GetFileName} "$R0" $R1
    StrLen $R1 "$R1"
    IntOp $R1 $R1 + 1
    StrLen $R2 "$R0"
    IntOp $R2 $R2 - $R1
    ${If} $R2 < 4
      Goto friday_drop_done
    ${EndIf}
    StrCpy $R0 "$R0" $R2
    Goto friday_drop_next
  friday_drop_done:
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; FREE SPACE AND WRITE CHECK, before anything is removed or copied. electron-builder removes the old program folder
; BEFORE it copies the new files, so a drive that is too full (or a folder the owner cannot write to) would leave no
; working app at all. The nearest existing folder above the chosen root is probed: the free space of its drive must cover
; the program and, on a first install, FRIDAY's Python environment (FRIDAY_NEED_FRESH_MB; an update of an install that
; already has its environment needs FRIDAY_NEED_UPDATE_MB), and a probe file (a probe folder on a drive root, where
; Windows allows folders but not files) must be created and removed. A call Windows cannot answer is no evidence: it is
; noted and Setup goes on. Out: $FridayRootMsg and $FridayRootWhy when refused ("" when fine). In: $FridayRoot.
!define FRIDAY_NEED_FRESH_MB 6144
!define FRIDAY_NEED_FRESH_GB 6
!define FRIDAY_NEED_UPDATE_MB 3072
!define FRIDAY_NEED_UPDATE_GB 3
Function FridayRootSpace
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  Push $R7
  StrCpy $R0 "$FridayRoot"
  friday_space_up:
    ${If} ${FileExists} "$R0\*.*"
      Goto friday_space_found
    ${EndIf}
    StrLen $R1 "$R0"
    ; A bare drive ("D:"): an EMPTY drive root answers "no file" to the wildcard above, so it is asked for its attributes
    ; instead. The drive itself is then probed below like any other folder.
    ${If} $R1 == 2
      StrCpy $R2 "-1"
      System::Call 'Kernel32::GetFileAttributesW(w "$R0\")i .R2'
      ${If} $R2 != "-1"
        Goto friday_space_found
      ${EndIf}
    ${EndIf}
    friday_space_cut:
      IntOp $R1 $R1 - 1
      ${If} $R1 <= 0
        ; Nothing above the folder exists: its drive is not there (unplugged, a letter nobody uses). That is no evidence
        ; to go on with: Setup would fail half way instead of saying why now.
        StrCpy $FridayRootSoft "0"
        StrCpy $FridayRootWhy "not writable: no drive or folder above $FridayRoot exists"
        StrCpy $FridayRootMsg "The drive of this folder is not available:$\r$\n$FridayRoot$\r$\nChoose a folder on a drive that is connected, for example $PROFILE\${FRIDAY_DEFAULT_ROOT_NAME} or D:\FRIDAY. Nothing was changed."
        Goto friday_space_done
      ${EndIf}
      StrCpy $R2 "$R0" 1 $R1
      StrCmp $R2 "\" 0 friday_space_cut
    StrCpy $R0 "$R0" $R1
    Goto friday_space_up
  friday_space_found:
  ; Free space on that drive, in megabytes (a drive root is asked as "D:\", which GetDiskFreeSpaceExW takes).
  StrCpy $R2 ""
  StrCpy $R3 0
  StrCpy $R1 "$R0\"
  System::Call 'Kernel32::GetDiskFreeSpaceExW(w R1, *l .R2, *l, *l) i .R3'
  ${If} $R3 == 0
    !insertmacro FridaySetupNote "free-space: could not read the free space of $R0"
  ${Else}
    System::Int64Op $R2 / 1048576
    Pop $R2
    ${If} ${FileExists} "$FridayRoot\runtime\.venv\*.*"
      StrCpy $R3 ${FRIDAY_NEED_UPDATE_MB}
      StrCpy $R4 ${FRIDAY_NEED_UPDATE_GB}
    ${Else}
      StrCpy $R3 ${FRIDAY_NEED_FRESH_MB}
      StrCpy $R4 ${FRIDAY_NEED_FRESH_GB}
    ${EndIf}
    ; An installed program is copied aside (FridayAppAside) before the old uninstaller removes it, so the copy's size is
    ; needed too: the program folder's own size, in megabytes, is added to the floor.
    StrCpy $R5 "0"
    ${If} ${FileExists} "$FridayRoot\${FRIDAY_APP_DIR}\FRIDAY.exe"
      ${GetSize} "$FridayRoot\${FRIDAY_APP_DIR}" "/S=0K" $R5 $R6 $R7
      IntOp $R5 $R5 / 1024
      IntOp $R5 $R5 + 1
      IntOp $R3 $R3 + $R5
      IntOp $R4 $R3 + 1023
      IntOp $R4 $R4 / 1024
    ${EndIf}
    ${If} $R2 < $R3
      StrCpy $FridayRootSoft "0"
      StrCpy $FridayRootWhy "not enough free space: $R2 MB free, $R3 MB needed on the drive of $R0"
      StrCpy $FridayRootMsg "FRIDAY needs about $R4 GB free on the drive of this folder, and only $R2 MB are free.$\r$\nFree some space or choose another folder. Nothing was changed."
      ${If} $R5 != "0"
        StrCpy $FridayRootMsg "$FridayRootMsg$\r$\n(That includes a safe copy of the installed program, about $R5 MB, kept until the update is done.)"
      ${EndIf}
      Goto friday_space_done
    ${EndIf}
  ${EndIf}
  ; Can a file be created and removed there? On a drive root the file goes into a probe folder, as the program folder will
  ; (Windows lets a user make a folder on a drive root but not always a file); anywhere else the file is made beside the
  ; folder to be created.
  StrLen $R1 "$R0"
  ClearErrors
  ${If} $R1 <= 2
    CreateDirectory "$R0\friday-write-probe"
    ${IfNot} ${FileExists} "$R0\friday-write-probe\*.*"
      SetErrors
    ${Else}
      FileOpen $R2 "$R0\friday-write-probe\friday-write-probe.tmp" w
      ${IfNot} ${Errors}
        FileClose $R2
        Delete "$R0\friday-write-probe\friday-write-probe.tmp"
      ${EndIf}
    ${EndIf}
    RMDir "$R0\friday-write-probe"
  ${Else}
    FileOpen $R2 "$R0\friday-write-probe.tmp" w
    ${IfNot} ${Errors}
      FileClose $R2
      Delete "$R0\friday-write-probe.tmp"
    ${EndIf}
  ${EndIf}
  ${If} ${Errors}
    StrCpy $FridayRootSoft "0"
    StrCpy $FridayRootWhy "not writable: $R0"
    StrCpy $FridayRootMsg "FRIDAY cannot write to this folder:$\r$\n$FridayRoot$\r$\nChoose a folder you can write to, for example $PROFILE\${FRIDAY_DEFAULT_ROOT_NAME} or D:\FRIDAY. Nothing was changed."
  ${EndIf}
  friday_space_done:
  ClearErrors
  Pop $R7
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; THE INSTALL LOG. Setup keeps one durable line per install in <root>\logs\setup.log (FRIDAY's own logs folder, which
; install, update, rollback and a normal uninstall never delete): when the Python runtime was verified or why it was not,
; with the exit code and the first line of the reason repair-runtime.ps1 wrote to its status file. The %TEMP% status file
; is deleted by the next run and by uninstall, so without this the reason is gone when Setup closes. In: $FridayNote.
Function FridayInstallLog
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  Push $R7
  ${GetTime} "" "L" $R0 $R1 $R2 $R3 $R4 $R5 $R6
  ClearErrors
  CreateDirectory "$FridayRoot\logs"
  FileOpen $R7 "$FridayRoot\logs\setup.log" a
  ${IfNot} ${Errors}
    FileSeek $R7 0 END
    FileWrite $R7 "$R2-$R1-$R0 $R4:$R5:$R6 ${PRODUCT_NAME} ${FRIDAY_DISPLAY_VERSION} $FridayNote$\r$\n"
    FileClose $R7
  ${EndIf}
  ClearErrors
  Pop $R7
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; THE OWNERSHIP MARK. A folder Setup made (new or empty: FridayRootOwnership "1") is written down as OwnedRoot with its
; folder stamp, so "Delete all FRIDAY data" later knows it is FRIDAY's own; a folder it adopted (other files in it) is
; written down as AdoptedRoot with the data folders it already had. The marks belong to the official FRIDAY (FRIDAY Test
; never writes them). Setup writes the OWNED mark twice: first, PROVISIONALLY ($FridayMarkPending "1": OwnedRootPending), at
; the first moment it changes the PC (before the old program is removed or any file is copied), and again for good at the
; end of the file copy (customInstall), which clears the pending flag. A Setup cut off in between leaves a pending mark that
; FridayRootOwnership recognises (same folder stamp), so the next Setup takes the half-made folder as its own and finishes
; it. Delete all then removes the WHOLE folder (RMDir /r), because the folder is FRIDAY's own and the owner confirmed it; only FRIDAY Test's files
; (TestApp, a profile set aside) keep the named erase (un.FridayEraseOwnData).
; In: $FridayRoot, $FridayRootOwned, $FridayRootPre, $FridayMarkPending.
Function FridayWriteOwnMarks
  ${If} "${PRODUCT_NAME}" != "FRIDAY Test"
    ${If} $FridayRootOwned == "1"
      WriteRegStr HKCU "Software\FRIDAY" "OwnedRoot" "$FridayRoot"
      StrCpy $FridayRootStamp "$FridayRoot"
      Call FridayFolderStamp
      ${If} $FridayRootStamp != ""
        WriteRegStr HKCU "Software\FRIDAY" "OwnedRootStamp" "$FridayRootStamp"
      ${Else}
        DeleteRegValue HKCU "Software\FRIDAY" "OwnedRootStamp"
      ${EndIf}
      ${If} $FridayMarkPending == "1"
        WriteRegStr HKCU "Software\FRIDAY" "OwnedRootPending" "1"
      ${Else}
        DeleteRegValue HKCU "Software\FRIDAY" "OwnedRootPending"
      ${EndIf}
      DeleteRegValue HKCU "Software\FRIDAY" "AdoptedRoot"
      DeleteRegValue HKCU "Software\FRIDAY" "AdoptedPreexisting"
    ${EndIf}
    ${If} $FridayRootOwned == "0"
    ${AndIf} $FridayMarkPending != "1"
      WriteRegStr HKCU "Software\FRIDAY" "AdoptedRoot" "$FridayRoot"
      WriteRegStr HKCU "Software\FRIDAY" "AdoptedPreexisting" "$FridayRootPre"
      DeleteRegValue HKCU "Software\FRIDAY" "OwnedRoot"
      DeleteRegValue HKCU "Software\FRIDAY" "OwnedRootStamp"
      DeleteRegValue HKCU "Software\FRIDAY" "OwnedRootPending"
    ${EndIf}
  ${EndIf}
FunctionEnd

; NEVER A FRIDAY FOLDER INSIDE A PROGRAM FOLDER. The installed app of an earlier build wrote its own resources folder
; (<root>\App\resources) into HKCU\Software\FRIDAY\WorkspacePath, so a Setup that trusted the pointer put the program into
; <root>\App\resources\App, inside the program the old uninstaller removes. A folder is a FRIDAY program folder when it holds
; FRIDAY.exe and resources\app.asar, or when it is named App (TestApp) and holds either of them or is the program folder the
; installed FRIDAY registered (InstallLocation, read by FridayLegacyProbe). The folder in $FridayNormIn and every folder above
; it (up to eight levels, never a whole drive) is looked at, on the spelling Windows gives (FridayNormalizeSpelling). Out:
; $FridayNormOut, the topmost program folder found (so an earlier nesting is undone too), or "". It only reads.
; $R0-$R4 are saved and restored.
Function FridayProgramAbove
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  StrCpy $R0 "$FridayNormIn"
  StrCpy $R4 ""
  ${If} $FridayLegacyLoc != ""
    StrCpy $FridayNormIn "$FridayLegacyLoc"
    Call FridayNormalizeSpelling
    StrCpy $R4 "$FridayNormOut"
  ${EndIf}
  StrCpy $FridayNormIn "$R0"
  Call FridayNormalizeSpelling
  StrCpy $R0 "$FridayNormOut"
  StrCpy $R2 "0"
  StrCpy $R3 ""
  friday_pa_next:
    StrLen $R1 "$R0"
    ${If} $R1 < 4
    ${OrIf} $R2 > 8
      Goto friday_pa_done
    ${EndIf}
    ${If} ${FileExists} "$R0\FRIDAY.exe"
    ${AndIf} ${FileExists} "$R0\resources\app.asar"
      StrCpy $R3 "$R0"
    ${EndIf}
    StrCpy $R1 "$R0" "" ${FRIDAY_MAIN_APP_TAIL}
    ${If} $R1 == "\${FRIDAY_MAIN_APP_DIR}"
      ${If} ${FileExists} "$R0\FRIDAY.exe"
      ${OrIf} ${FileExists} "$R0\resources\app.asar"
      ${OrIf} $R0 == "$R4"
        StrCpy $R3 "$R0"
      ${EndIf}
    ${EndIf}
    StrCpy $R1 "$R0" "" ${FRIDAY_TEST_APP_TAIL}
    ${If} $R1 == "\${FRIDAY_TEST_APP_DIR}"
      ${If} ${FileExists} "$R0\FRIDAY.exe"
      ${OrIf} ${FileExists} "$R0\resources\app.asar"
      ${OrIf} $R0 == "$R4"
        StrCpy $R3 "$R0"
      ${EndIf}
    ${EndIf}
    ; One folder up: the name and its backslash are cut from the end.
    ${GetFileName} "$R0" $R1
    StrLen $R1 "$R1"
    IntOp $R1 0 - $R1
    IntOp $R1 $R1 - 1
    StrCpy $R0 "$R0" $R1
    IntOp $R2 $R2 + 1
    Goto friday_pa_next
  friday_pa_done:
  StrCpy $FridayNormOut "$R3"
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; The remembered or typed FRIDAY folder ($FridayRoot) that lies inside a FRIDAY program folder named App (TestApp) becomes
; that program folder's parent, the folder that holds it: the same answer the app gives at run time. Any other program
; folder is left to FridayValidateRoot, which refuses it by name. Nothing is created or written. In and out: $FridayRoot.
Function FridayRootOutOfProgram
  Push $R0
  Push $R1
  StrCpy $FridayNormIn "$FridayRoot"
  Call FridayProgramAbove
  StrCpy $R0 "$FridayNormOut"
  ${If} $R0 != ""
    StrCpy $R1 ""
    StrCpy $R1 "$R0" "" ${FRIDAY_MAIN_APP_TAIL}
    ${If} $R1 == "\${FRIDAY_MAIN_APP_DIR}"
      StrCpy $R1 "$R0" ${FRIDAY_MAIN_APP_TAIL}
    ${Else}
      StrCpy $R1 "$R0" "" ${FRIDAY_TEST_APP_TAIL}
      ${If} $R1 == "\${FRIDAY_TEST_APP_DIR}"
        StrCpy $R1 "$R0" ${FRIDAY_TEST_APP_TAIL}
      ${Else}
        StrCpy $R1 ""
      ${EndIf}
    ${EndIf}
    StrLen $R0 "$R1"
    ${If} $R0 > 3
      DetailPrint "The FRIDAY folder named lies inside FRIDAY's program folder:"
      DetailPrint "  $FridayRoot"
      DetailPrint "The FRIDAY folder is the one that holds the program:"
      DetailPrint "  $R1"
      !insertmacro FridaySetupNote "root-repaired: $FridayRoot lies inside a FRIDAY program folder; the FRIDAY folder is $R1"
      StrCpy $FridayRoot "$R1"
    ${EndIf}
  ${EndIf}
  Pop $R1
  Pop $R0
FunctionEnd

; THE POINTER BEFORE THE OLD UNINSTALLER. electron-builder runs the uninstaller of the installed FRIDAY (an older build, already
; on the PC) before customInstall writes the pointer. That uninstaller reads WorkspacePath by itself: when the pointer names
; the program's own files it took them for data inside the program folder, tried to move them to the profile and stopped
; (a reinstall then always ended with "The old FRIDAY could not be removed"), or moved the program's resources away. So, once
; FRIDAY is closed and before that uninstaller starts (customCheckAppRunning), a pointer that is the resources folder of the
; registered program folder ($FridayLegacyLoc) or of $INSTDIR, or lies inside it, or is a folder inside the program folder
; that holds app.asar, or is the program folder itself while none of FRIDAY's data folders are in it, is written as the
; parent of that program folder, the FRIDAY folder the program lives in. Any other folder inside the program folder is an
; older build's real data and keeps the uninstaller's way (its data is moved out). Only App (TestApp) program folders count,
; whether or not Setup owns the folder. FRIDAY Test leaves the pointer an installed FRIDAY reads to FRIDAY's own Setup.
; $R0-$R3 are saved and restored.
!macro FridayPointerInProgram Program
  ${If} $R3 == ""
    StrCpy $FridayNormIn "${Program}"
    Call FridayNormalizeSpelling
    StrCpy $R1 "$FridayNormOut"
    StrCpy $R2 "$R1" "" ${FRIDAY_APP_TAIL}
    ${If} $R1 != ""
    ${AndIf} $R2 == "\${FRIDAY_APP_DIR}"
      ; Inside the resources folder, compared with the trailing separator (so "resources-old" is not inside).
      StrLen $R2 "$R1\resources\"
      StrCpy $R2 "$R0\" $R2
      ${If} $R2 == "$R1\resources\"
        StrCpy $R3 "$R1"
      ${EndIf}
      StrLen $R2 "$R1\"
      StrCpy $R2 "$R0" $R2
      ${If} $R2 == "$R1\"
      ${AndIf} ${FileExists} "$R0\app.asar"
        StrCpy $R3 "$R1"
      ${EndIf}
      ${If} $R0 == "$R1"
        StrCpy $R3 "$R1"
        ${If} ${FileExists} "$R1\database\*.*"
        ${OrIf} ${FileExists} "$R1\memory\*.*"
        ${OrIf} ${FileExists} "$R1\conversations\*.*"
        ${OrIf} ${FileExists} "$R1\brain-data\*.*"
        ${OrIf} ${FileExists} "$R1\models\*.*"
        ${OrIf} ${FileExists} "$R1\config\*.*"
        ${OrIf} ${FileExists} "$R1\security\*.*"
        ${OrIf} ${FileExists} "$R1\voices\*.*"
        ${OrIf} ${FileExists} "$R1\root.json"
          StrCpy $R3 ""
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

Function FridayPointerHeal
  ${If} "${PRODUCT_NAME}" == "FRIDAY Test"
    Goto friday_ph_end
  ${EndIf}
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  StrCpy $R3 ""
  ReadRegStr $FridayNormIn HKCU "Software\FRIDAY" "WorkspacePath"
  StrCpy $R0 ""
  ${If} $FridayNormIn != ""
    Call FridayNormalizeSpelling
    StrCpy $R0 "$FridayNormOut"
  ${EndIf}
  ${If} $R0 != ""
    ${If} $FridayLegacyLoc != ""
      !insertmacro FridayPointerInProgram "$FridayLegacyLoc"
    ${EndIf}
    !insertmacro FridayPointerInProgram "$INSTDIR"
  ${EndIf}
  ${If} $R3 != ""
    StrCpy $R1 "$R3" ${FRIDAY_APP_TAIL}
    StrLen $R2 "$R1"
    ${If} $R2 > 3
      DetailPrint "The FRIDAY folder pointer named the program's own files:"
      DetailPrint "  $R0"
      DetailPrint "It now names the FRIDAY folder, before the old"
      DetailPrint "program is removed:"
      DetailPrint "  $R1"
      WriteRegStr HKCU "Software\FRIDAY" "WorkspacePath" "$R1"
      !insertmacro FridaySetupNote "pointer-repaired: WorkspacePath named the program's own files ($R0); it is now $R1"
    ${EndIf}
  ${EndIf}
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
  friday_ph_end:
FunctionEnd

; The provisional mark, written first (customCheckAppRunning, before the old uninstaller and before any file is copied).
!macro FridayProvisionalMark
  ${If} $FridayRoot != ""
  ${AndIf} $FridayRootOwned == "1"
    CreateDirectory "$FridayRoot"
    StrCpy $FridayMarkPending "1"
    Call FridayWriteOwnMarks
    StrCpy $FridayMarkPending ""
  ${EndIf}
!macroend

; THE PROGRAM FOLDER'S SAFETY COPY. electron-builder runs the old uninstaller (which removes <root>\App) and only then
; unpacks and copies the new program, so a Setup that stops in between (a locked or unreadable file, a full disk, a
; killed process, Cancel) would leave the PC with no program at all. Before the old uninstaller runs, a verified copy of the
; installed program folder is made in <root>\backup\App.previous (TestApp.previous for FRIDAY Test): copied to ".partial",
; its size and file count compared with the original, then renamed, so a copy that was cut off is never taken for a
; whole one. Setup stops before anything is removed (exit code 2) when the copy cannot be made. customInstall writes
; "App.previous.extracted" once the new program is whole; a successful Setup then deletes the copy and that file.
; FridayAppSettle puts the copy back (or drops it) from every place a Setup can end: .onInstFailed, .onGUIEnd, the old
; uninstaller's failure, an incomplete unpack, and the start of the NEXT Setup (customInit), which also covers a killed process.
; In: $FridayRoot. A fresh install (no program folder) copies nothing.
Function FridayAppAside
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  Push $R7
  StrCpy $R0 "$FridayRoot\${FRIDAY_APP_DIR}"
  StrCpy $R1 "$FridayRoot\backup\${FRIDAY_APP_DIR}.previous"
  ${IfNot} ${FileExists} "$R0\FRIDAY.exe"
    Goto friday_aside_done
  ${EndIf}
  ; Whatever an earlier Setup left here was settled by customInit; what is still here is scratch space.
  RMDir /r "$R1.partial"
  RMDir /r "$R1"
  Delete "$R1.extracted"
  CreateDirectory "$FridayRoot\backup"
  DetailPrint "Keeping a safe copy of the installed program until"
  DetailPrint "the update is done:"
  DetailPrint "  $R1"
  ClearErrors
  CopyFiles /SILENT "$R0\*.*" "$R1.partial"
  ${GetSize} "$R0" "/S=0K" $R2 $R3 $R4
  ${GetSize} "$R1.partial" "/S=0K" $R5 $R6 $R7
  ${IfNot} ${Errors}
  ${AndIf} $R2 == $R5
  ${AndIf} $R3 == $R6
  ${AndIf} $R4 == $R7
    ClearErrors
    Rename "$R1.partial" "$R1"
    ${IfNot} ${Errors}
    ${AndIf} ${FileExists} "$R1\FRIDAY.exe"
      Goto friday_aside_done
    ${EndIf}
  ${EndIf}
  ; The copy could not be made whole: nothing has been removed yet, so Setup stops here and the program stays as it is.
  RMDir /r "$R1.partial"
  RMDir /r "$R1"
  !insertmacro FridaySetupNote "app-copy: the safe copy of the installed program could not be made in $R1"
  MessageBox MB_ICONSTOP "FRIDAY could not keep a safe copy of the installed program in:$\r$\n$R1$\r$\nSetup stopped before anything was removed: the installed FRIDAY is unchanged.$\r$\nFree some space on that drive, then run Setup again." /SD IDOK
  SetErrorLevel 2
  Quit
  friday_aside_done:
  Pop $R7
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; Puts the safety copy of FridayAppAside back, or drops it. In: $FridayAppRoot. What decides:
;   no whole copy                          scratch only (a ".partial" is removed): nothing else changes;
;   "App.previous.extracted" and a program the new program is whole: the copy is dropped;
;   the program folder is the same size and file count as the copy: the old uninstaller never ran, the copy is dropped;
;   anything else (the old uninstaller ran and the new program is not whole): the program folder is removed, FRIDAY's own
;     files only, never a data folder, and the copy is renamed into its place (copied there when a lock stops the rename).
; Safe to call any number of times; it never touches a data folder.
Function FridayAppSettle
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  Push $R7
  StrCmp $FridayAppRoot "" friday_settle_done
  StrCpy $R0 "$FridayAppRoot\${FRIDAY_APP_DIR}"
  StrCpy $R1 "$FridayAppRoot\backup\${FRIDAY_APP_DIR}.previous"
  ${If} ${FileExists} "$R1.partial\*.*"
    RMDir /r "$R1.partial"
  ${EndIf}
  ${IfNot} ${FileExists} "$R1\FRIDAY.exe"
    Delete "$R1.extracted"
    Goto friday_settle_done
  ${EndIf}
  StrCpy $R2 "restore"
  ${If} ${FileExists} "$R0\FRIDAY.exe"
    ${If} ${FileExists} "$R1.extracted"
      StrCpy $R2 "drop"
    ${Else}
      ${GetSize} "$R0" "/S=0K" $R3 $R4 $R5
      ${GetSize} "$R1" "/S=0K" $R6 $R7 $R5
      ${If} $R3 == $R6
      ${AndIf} $R4 == $R7
        StrCpy $R2 "drop"
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ${If} $R2 == "drop"
    RMDir /r "$R1"
    Delete "$R1.extracted"
    Goto friday_settle_done
  ${EndIf}
  DetailPrint "Putting the previous program back in:"
  DetailPrint "  $R0"
  RMDir /r "$R0"
  ClearErrors
  Rename "$R1" "$R0"
  ${If} ${Errors}
    ClearErrors
    CopyFiles /SILENT "$R1\*.*" "$R0"
  ${EndIf}
  ${If} ${FileExists} "$R0\FRIDAY.exe"
    RMDir /r "$R1"
    Delete "$R1.extracted"
    !insertmacro FridaySetupNote "app-restored: the previous program was put back in $R0"
    ${If} "$FridayAppRoot" == "$FridayRoot"
      Call FridayInstallLog
    ${EndIf}
  ${Else}
    !insertmacro FridaySetupNote "app-restore-failed: the previous program is kept in $R1"
    ${If} "$FridayAppRoot" == "$FridayRoot"
      Call FridayInstallLog
    ${EndIf}
  ${EndIf}
  friday_settle_done:
  ClearErrors
  Pop $R7
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; Setup ended without finishing (an unpack that failed, Cancel after a failure): the program folder is settled.
Function .onInstFailed
  ${If} $FridayRoot != ""
    StrCpy $FridayAppRoot "$FridayRoot"
    Call FridayAppSettle
  ${EndIf}
FunctionEnd

Function .onGUIEnd
  ${If} $FridayRoot != ""
    StrCpy $FridayAppRoot "$FridayRoot"
    Call FridayAppSettle
  ${EndIf}
FunctionEnd

; A refused folder stops Setup. On the folder page the owner stays on the page; a silent Setup (nobody to answer) ends with
; exit code 2, so the app's updater and a script see that nothing was installed.
!macro FridayRootRefuse
  ${If} ${Silent}
    !insertmacro FridaySetupNote "$FridayRefuseWhy"
    SetErrorLevel 2
    Call FridayDropEmptyFolders
  ${EndIf}
  Abort
!macroend

; A folder that is exactly one of these is never FRIDAY's: the folder named Folder (a user folder, a system folder).
!macro FridayRootNotFolder Folder Label
  ${If} $FridayRootMsg == ""
  ${AndIf} $FridayRoot == "${Folder}"
    StrCpy $FridayRootSoft "1"
    StrCpy $FridayRootWhy "protected folder (${Label})"
    StrCpy $FridayRootMsg "FRIDAY cannot use ${Label} itself as its folder.$\r$\nChoose a folder of its own, for example D:\FRIDAY."
  ${EndIf}
!macroend

; A folder an uninstall clears with everything in it (FRIDAY's app data, caches and updater, and FRIDAY Test's) is never the
; FRIDAY folder, never holds it and never lies inside it: the owner's files there would go with that app data. Soft, like the
; unsafe list: an update of a FRIDAY that already lives there goes on in place, adopted (FridayRootGate), and its uninstaller
; never sweeps a folder that is or holds the FRIDAY folder (un.FridayMaySweep). Uses $R0-$R2 of FridayValidateRoot.
!macro FridayRootNotAppData Folder
  ${If} $FridayRootMsg == ""
    StrCpy $R2 "${Folder}"
    StrLen $R1 "$R2\"
    StrCpy $R0 "$FridayRoot\" $R1
    ${If} $R0 == "$R2\"
      StrCpy $R2 "clash"
    ${Else}
      StrLen $R1 "$FridayRoot\"
      StrCpy $R0 "$R2\" $R1
      ${If} $R0 == "$FridayRoot\"
        StrCpy $R2 "clash"
      ${EndIf}
    ${EndIf}
    ${If} $R2 == "clash"
      StrCpy $FridayRootSoft "1"
      StrCpy $FridayRootWhy "app-data folder (${Folder})"
      StrCpy $FridayRootMsg "FRIDAY cannot use this folder: it is, holds or lies inside ${Folder}, which uninstalling FRIDAY clears.$\r$\nChoose a folder of its own, for example D:\FRIDAY."
    ${EndIf}
  ${EndIf}
!macroend

; THE ONE CHECK of a chosen FRIDAY folder, shared by the folder page and by a silent Setup (/S with /D= or the remembered
; folder), so both answer the same. In and out: $FridayRoot, one trailing backslash dropped. Out: $FridayRootMsg is ""
; when the folder is fine, else the reason, in the words the owner reads. It creates nothing. A drive path of the form
; X:\folder only: a network path (\\host\share), a device path, a relative path, a path with "." or ".." parts, forward
; slashes or doubled backslashes, a whole drive, a path over 120 characters, a network drive or a drive that is not ready,
; and a user or system folder itself (Downloads, Pictures, Documents, OneDrive, ProgramData, Public ...) are refused.
; The app's own silent update keeps a folder an earlier Setup took: length and kind of drive are not asked again.
Function FridayValidateRoot
  Push $R0
  Push $R1
  Push $R2
  SetShellVarContext current
  StrCpy $FridayRootMsg ""
  StrCpy $FridayRootSoft "0"
  StrLen $R1 "$FridayRoot"
  StrCpy $R0 "$FridayRoot" 1 -1
  ${If} $R0 == "\"
  ${AndIf} $R1 > 3
    StrCpy $FridayRoot "$FridayRoot" -1
  ${EndIf}
  StrLen $R1 "$FridayRoot"
  ${If} $FridayRoot == ""
    StrCpy $FridayRootWhy "empty"
    StrCpy $FridayRootMsg "Please choose a folder for FRIDAY."
  ${EndIf}
  ${If} $FridayRootMsg == ""
    StrCpy $R0 "$FridayRoot" 1
    StrCpy $R2 "$FridayRoot" 2 1
    ${If} $R2 != ":\"
    ${OrIf} $R0 == "\"
    ${OrIf} $R0 == "/"
      StrCpy $FridayRootWhy "not a drive path"
      StrCpy $FridayRootMsg "FRIDAY needs a full folder path on a drive of this PC, such as D:\FRIDAY.$\r$\nA network path or a relative path is not allowed."
    ${EndIf}
  ${EndIf}
  ${If} $FridayRootMsg == ""
  ${AndIf} $R1 < 4
    StrCpy $FridayRootWhy "whole drive"
    StrCpy $FridayRootMsg "FRIDAY needs a folder of its own, not a whole drive.$\r$\nChoose a folder such as D:\FRIDAY."
  ${EndIf}
  ${If} $FridayRootMsg == ""
    ; The path must already be in the form Windows spells it: "." and ".." parts, forward slashes, doubled backslashes and
    ; a trailing dot or space all change under GetFullPathName.
    StrCpy $R0 "$FridayRoot"
    StrCpy $R2 "0"
    System::Call 'Kernel32::GetFullPathNameW(w R0, i ${NSIS_MAX_STRLEN}, w .R1, i 0)i .R2'
    ; Only an answer that really differs refuses; a call that failed is no evidence and goes on, with a note.
    ${If} $R2 == 0
      !insertmacro FridaySetupNote "unknown: GetFullPathNameW gave no answer for $FridayRoot; the spelling check was skipped"
    ${EndIf}
    ${If} $R2 != 0
    ${AndIf} $R1 != "$FridayRoot"
      StrCpy $FridayRootWhy "not plain ($R1)"
      StrCpy $FridayRootMsg "FRIDAY needs a plain full path such as D:\FRIDAY, without . or .. parts, forward slashes or doubled backslashes."
    ${EndIf}
  ${EndIf}
  ${If} $FridayRootMsg == ""
    ; An 8.3 short name ("OWNER~1\DOWNLO~1") is the same folder as its long name: the unsafe list below is compared with the
    ; long spelling, and the long spelling is the one kept.
    StrCpy $R0 "$FridayRoot"
    StrCpy $R1 ""
    StrCpy $R2 "0"
    System::Call 'Kernel32::GetLongPathNameW(w R0, w .R1, i ${NSIS_MAX_STRLEN})i .R2'
    ${If} $R2 != 0
    ${AndIf} $R1 != ""
      StrCpy $FridayRoot "$R1"
    ${EndIf}
  ${EndIf}
  ${If} $FridayRootMsg == ""
  ${AndIf} $FridayIsUpdate != "1"
    StrLen $R1 "$FridayRoot"
    ${If} $R1 > 120
      StrCpy $FridayRootWhy "too long ($R1 characters)"
      StrCpy $FridayRootMsg "That folder path is too long ($R1 characters). Choose a shorter one, under 120 characters, such as D:\FRIDAY.$\r$\nFRIDAY's Python environment and models make very deep paths."
    ${EndIf}
  ${EndIf}
  ${If} $FridayRootMsg == ""
  ${AndIf} $FridayIsUpdate != "1"
    StrCpy $R0 "$FridayRoot" 3
    StrCpy $R2 "0"
    System::Call 'Kernel32::GetDriveTypeW(w R0)i .R2'
    ; $R0 is always "X:\" (with the backslash GetDriveTypeW needs). 0 is Windows' "cannot tell": no evidence, so it goes on.
    ${If} $R2 == 0
      !insertmacro FridaySetupNote "unknown: GetDriveTypeW could not tell the kind of drive $R0; the drive check was skipped"
    ${EndIf}
    ${If} $R2 != 3
    ${AndIf} $R2 != 2
    ${AndIf} $R2 != 0
      StrCpy $FridayRootWhy "drive type $R2 ($R0)"
      StrCpy $FridayRootMsg "That drive is not a local drive that is ready (a network drive, or a drive that is missing).$\r$\nChoose a folder on a local drive, such as D:\FRIDAY."
    ${EndIf}
  ${EndIf}
  !insertmacro FridayRootNotFolder "$PROFILE" "your user folder"
  StrCpy $R0 "$PROFILE\.."
  System::Call 'Kernel32::GetFullPathNameW(w R0, i ${NSIS_MAX_STRLEN}, w .R1, i 0)i .R2'
  !insertmacro FridayRootNotFolder "$R1" "the folder that holds all user folders"
  !insertmacro FridayRootNotFolder "$DOCUMENTS" "your Documents folder"
  !insertmacro FridayRootNotFolder "$DESKTOP" "your Desktop folder"
  !insertmacro FridayRootNotFolder "$APPDATA" "your application data folder"
  !insertmacro FridayRootNotFolder "$LOCALAPPDATA" "your local application data folder"
  !insertmacro FridayRootNotFolder "$PROFILE\Downloads" "your Downloads folder"
  !insertmacro FridayRootNotFolder "$PROFILE\Pictures" "your Pictures folder"
  !insertmacro FridayRootNotFolder "$PROFILE\Music" "your Music folder"
  !insertmacro FridayRootNotFolder "$PROFILE\Videos" "your Videos folder"
  !insertmacro FridayRootNotFolder "$PROFILE\OneDrive" "your OneDrive folder"
  ReadEnvStr $R1 "ProgramData"
  !insertmacro FridayRootNotFolder "$R1" "the ProgramData folder"
  ReadEnvStr $R1 "PUBLIC"
  !insertmacro FridayRootNotFolder "$R1" "the Public folder"
  !insertmacro FridayRootNotAppData "$APPDATA\FRIDAY"
  !insertmacro FridayRootNotAppData "$APPDATA\FRIDAY Test"
  !insertmacro FridayRootNotAppData "$LOCALAPPDATA\FRIDAY"
  !insertmacro FridayRootNotAppData "$LOCALAPPDATA\FRIDAY Test"
  !insertmacro FridayRootNotAppData "$LOCALAPPDATA\Programs\FRIDAY"
  !insertmacro FridayRootNotAppData "$LOCALAPPDATA\friday-cache"
  !insertmacro FridayRootNotAppData "$LOCALAPPDATA\friday-updater"
  !insertmacro FridayRootNotAppData "$TEMP\friday-bootstrap"
  ; Never inside a FRIDAY program folder, under any name (an unpacked build, a copied program folder): the program folder is
  ; replaced by every update and removed by the uninstaller, and the program would land inside the program.
  ${If} $FridayRootMsg == ""
    StrCpy $FridayNormIn "$FridayRoot"
    Call FridayProgramAbove
    ${If} $FridayNormOut != ""
      StrCpy $FridayRootWhy "inside a FRIDAY program folder ($FridayNormOut)"
      StrCpy $FridayRootMsg "This folder is inside FRIDAY's program folder:$\r$\n$FridayNormOut$\r$\nThe program folder is replaced by every update and removed with the program, so FRIDAY cannot live in it.$\r$\nChoose a folder outside it, such as D:\FRIDAY."
    ${EndIf}
  ${EndIf}
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; Is the switch in $FridayCmdWord on the command line, as a word of its own (either case)? The program's own path is never
; read as a switch. The search stops at "/D=": the rest of the line is the folder.
Function FridayHasCmdWord
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  StrCpy $FridayCmdHit "0"
  StrLen $R4 "$FridayCmdWord"
  StrCpy $R2 ""
  System::Call 'Kernel32::GetCommandLineW()w .R2'
  StrCpy $R0 0
  StrCpy $R3 " "
  StrCpy $R1 "$R2" 1
  ${If} $R1 == "$\""
    StrCpy $R3 "$\""
    StrCpy $R0 1
  ${EndIf}
  friday_dg_name:
    StrCpy $R1 "$R2" 1 $R0
    StrCmp $R1 "" friday_dg_done
    IntOp $R0 $R0 + 1
    StrCmp $R1 $R3 friday_dg_loop friday_dg_name
  friday_dg_loop:
    StrCpy $R1 "$R2" 3 $R0
    StrCmp $R1 "" friday_dg_done
    StrCmp $R1 "/D=" friday_dg_done
    IntOp $R3 $R0 - 1
    StrCpy $R1 "$R2" 1 $R3
    StrCmp $R1 " " friday_dg_word friday_dg_next
  friday_dg_word:
    StrCpy $R1 "$R2" $R4 $R0
    StrCmp $R1 $FridayCmdWord friday_dg_end friday_dg_next
  friday_dg_end:
    IntOp $R3 $R0 + $R4
    StrCpy $R1 "$R2" 1 $R3
    StrCmp $R1 "" friday_dg_yes
    StrCmp $R1 " " friday_dg_yes friday_dg_next
  friday_dg_yes:
    StrCpy $FridayCmdHit "1"
    Goto friday_dg_done
  friday_dg_next:
    IntOp $R0 $R0 + 1
    Goto friday_dg_loop
  friday_dg_done:
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; The release part of a version: "1.2.5.8-test.3" -> "1.2.5.8" (everything before the first "-"). In and out: $FridayVer.
Function FridayStripSuffix
  Push $R0
  Push $R1
  StrCpy $R0 0
  friday_ver_next:
    StrCpy $R1 "$FridayVer" 1 $R0
    StrCmp $R1 "" friday_ver_done
    StrCmp $R1 "-" friday_ver_cut
    IntOp $R0 $R0 + 1
    Goto friday_ver_next
  friday_ver_cut:
    StrCpy $FridayVer "$FridayVer" $R0
  friday_ver_done:
  Pop $R1
  Pop $R0
FunctionEnd

; Does $FridayVer read as a version: digits and dots only, starting with a digit? Out: $FridayVerHit "1" or "0". A value
; that does not (empty, "abc", "v9", "9x") is never a reason to stop Setup.
Function FridayIsVersionText
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  StrCpy $FridayVerHit "0"
  StrCpy $R1 "$FridayVer" 1
  StrCmp $R1 "" friday_vtxt_done
  StrCmp $R1 "." friday_vtxt_done
  StrCpy $R0 0
  friday_vtxt_next:
    StrCpy $R1 "$FridayVer" 1 $R0
    StrCmp $R1 "" friday_vtxt_good
    StrCmp $R1 "." friday_vtxt_step
    StrCpy $R2 0
  friday_vtxt_digit:
    StrCpy $R3 "0123456789" 1 $R2
    StrCmp $R3 "" friday_vtxt_done
    StrCmp $R1 $R3 friday_vtxt_step
    IntOp $R2 $R2 + 1
    Goto friday_vtxt_digit
  friday_vtxt_step:
    IntOp $R0 $R0 + 1
    Goto friday_vtxt_next
  friday_vtxt_good:
    StrCpy $FridayVerHit "1"
  friday_vtxt_done:
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; Is the version in $FridayVerIn newer than this Setup's (FRIDAY_DISPLAY_VERSION)? Out: $FridayVerHit "1" or "0". The release
; parts first ("1.2.5.8-test.3" -> "1.2.5.8"): WordFunc alone reads the extra ".3" of a pre-release as newer than its own
; release. Same release: two pre-releases compare as a whole, and a pre-release is older than its release. A value that is
; not a version is never newer.
Function FridayInstalledIsNewer
  Push $R0
  Push $R1
  Push $R2
  StrCpy $FridayVer "$FridayVerIn"
  Call FridayStripSuffix
  StrCpy $R0 "$FridayVer"
  Call FridayIsVersionText
  ${If} $FridayVerHit == "1"
    StrCpy $FridayVerHit "0"
    StrCpy $FridayVer "${FRIDAY_DISPLAY_VERSION}"
    Call FridayStripSuffix
    StrCpy $R1 "$FridayVer"
    ${VersionCompare} "$R0" "$R1" $R2
    ${If} $R2 == "0"
    ${AndIf} $R0 != "$FridayVerIn"
    ${AndIf} $R1 != "${FRIDAY_DISPLAY_VERSION}"
      ${VersionCompare} "$FridayVerIn" "${FRIDAY_DISPLAY_VERSION}" $R2
    ${EndIf}
    ${If} $R2 == "0"
    ${AndIf} $R0 == "$FridayVerIn"
    ${AndIf} $R1 != "${FRIDAY_DISPLAY_VERSION}"
      StrCpy $R2 "1"
    ${EndIf}
    ${If} $R2 == "1"
      StrCpy $FridayVerHit "1"
    ${EndIf}
  ${EndIf}
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

Function FridayFolderStamp
  !insertmacro FridayFolderStampBody "$FridayRootStamp"
FunctionEnd

; Is the text in $FridayCmdWord anywhere in the raw command line, in either case (program path, quotes and /D= included)?
Function FridayHasCmdText
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  StrCpy $FridayCmdHit "0"
  StrLen $R3 "$FridayCmdWord"
  StrCpy $R2 ""
  System::Call 'Kernel32::GetCommandLineW()w .R2'
  StrCpy $R0 0
  friday_txt_loop:
    StrCpy $R1 "$R2" $R3 $R0
    StrCmp $R1 "" friday_txt_done
    StrCmp $R1 $FridayCmdWord friday_txt_yes
    IntOp $R0 $R0 + 1
    Goto friday_txt_loop
  friday_txt_yes:
    StrCpy $FridayCmdHit "1"
  friday_txt_done:
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; FRIDAY installs for the signed-in Windows account only (customInstallMode). electron-builder still reads /allusers
; (GetOptions in initMultiUser and StdUtils.TestParameter, both by prefix: "/allusers=1", "/allusersX", a tab before it)
; and would restart Setup elevated as an administrator before the forced per-user choice applies. Setup refuses first,
; with exit code 2, whenever "/allusers" appears anywhere on the command line in either case: a superset of both.
!macro FridayRefuseAllUsers
  StrCpy $FridayCmdWord "/allusers"
  Call FridayHasCmdText
  ${If} $FridayCmdHit == "1"
    MessageBox MB_ICONSTOP "FRIDAY installs for your own Windows account only; /allusers is not supported.$\r$\nRun Setup again without /allusers." /SD IDOK
    !insertmacro FridaySetupNote "allusers: /allusers is on the command line"
    SetErrorLevel 2
    Call FridayDropEmptyFolders
    Abort
  ${EndIf}
!macroend

; A Setup run by hand that is older than the installed FRIDAY would put an older program over data a newer one already
; changed. The installed version is the higher of the DisplayVersion of electron-builder's own Apps & Features entry
; (customInstall writes FRIDAY's four-part version there) and the data version (DataVersion, DataVersionTest for FRIDAY
; Test) that a keep-uninstall leaves behind, compared with the version this Setup writes. Equal is a repair and goes on;
; the wizard asks once with No as the default; a silent Setup stops with exit code 2 unless /ALLOWDOWNGRADE is given.
; The app's own update (--updated) is not asked: its updater refuses a downgrade before it starts Setup. Read only.
!macro FridayDowngradeGuard
  !ifdef UNINSTALL_REGISTRY_KEY
    ${IfNot} ${isUpdated}
      ; The Apps & Features version first, then the data version (which a keep-uninstall leaves): $1 "1" and $0 the newer
      ; version when either is newer than this Setup, and $FridayVerWho says which FRIDAY that is.
      StrCpy $1 "0"
      ReadRegStr $0 HKCU "${UNINSTALL_REGISTRY_KEY}" "DisplayVersion"
      StrCpy $FridayVerIn "$0"
      Call FridayInstalledIsNewer
      ${If} $FridayVerHit == "1"
        StrCpy $1 "1"
        StrCpy $FridayVerWho "the installed FRIDAY"
      ${EndIf}
      ${If} $1 != "1"
        ReadRegStr $0 HKCU "Software\FRIDAY" "${FRIDAY_DATA_VERSION}"
        StrCpy $FridayVerIn "$0"
        Call FridayInstalledIsNewer
        ${If} $FridayVerHit == "1"
          StrCpy $1 "1"
          StrCpy $FridayVerWho "the FRIDAY that last used this data"
        ${EndIf}
      ${EndIf}
      ${If} $1 == "1"
        StrCpy $FridayCmdWord "/ALLOWDOWNGRADE"
        Call FridayHasCmdWord
        ${If} $FridayCmdHit != "1"
          ${If} ${Silent}
            MessageBox MB_ICONSTOP "This Setup (FRIDAY ${FRIDAY_DISPLAY_VERSION}) is older than $FridayVerWho ($0). Nothing was changed.$\r$\nTo install the older version anyway, run Setup again with /ALLOWDOWNGRADE." /SD IDOK
            !insertmacro FridaySetupNote "downgrade: $FridayVerWho is $0"
            SetErrorLevel 2
            Call FridayDropEmptyFolders
            Abort
          ${EndIf}
          ${IfNot} ${Cmd} `MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "This Setup (FRIDAY ${FRIDAY_DISPLAY_VERSION}) is older than $FridayVerWho ($0).$\r$\nThe newer FRIDAY may have changed your data in ways this older one cannot read.$\r$\n$\r$\nInstall the older version anyway? Choose No to change nothing." /SD IDNO IDYES`
            !insertmacro FridaySetupNote "downgrade: answered No ($FridayVerWho is $0)"
            SetErrorLevel 2
            Call FridayDropEmptyFolders
            Abort
          ${EndIf}
        ${EndIf}
      ${EndIf}
    ${EndIf}
  !else
    !error "electron-builder no longer defines UNINSTALL_REGISTRY_KEY: the downgrade check reads the installed version there"
  !endif
!macroend

; A remembered folder that is gone (moved or deleted by hand) is noted in the install log and in $FridayRootStale. A silent
; Setup passes over it, so the next source is tried (the program folder electron-builder remembers, then the default) and
; no empty home is built where the owner's data used to be; the wizard keeps showing it and says it is missing. Only a
; folder on a drive that is there counts as gone: a drive that is not there (unplugged, a network share) keeps its folder,
; and the folder checks then refuse it by name instead of Setup quietly choosing another place.
!macro FridayDropMissingRoot
  StrCpy $0 "$FridayRoot" 3
  ${If} $FridayRoot != ""
  ${AndIfNot} ${FileExists} "$FridayRoot\*.*"
  ${AndIf} ${FileExists} "$0*.*"
    StrCpy $FridayRootStale "$FridayRoot"
    DetailPrint "The folder FRIDAY used before is missing:"
    DetailPrint "  $FridayRoot"
    ${If} ${Silent}
      StrCpy $FridayRoot ""
    ${EndIf}
  ${EndIf}
!macroend

; With no WorkspacePath (the pointer was removed by hand, or an older build never wrote it) the folder is still known:
; electron-builder remembers the program folder it installed as InstallLocation under its own key, and FRIDAY's program
; folder is always <root>\App (<root>\TestApp for FRIDAY Test), so its parent is the root. Read only; any other shape (an
; old Programs\FRIDAY folder, a program folder at a drive's top) is not a root. The folder checks that follow still apply.
!macro FridayRootFromInstallLocation
  !ifdef INSTALL_REGISTRY_KEY
    ${If} $FridayRoot == ""
      ReadRegStr $0 HKCU "${INSTALL_REGISTRY_KEY}" "InstallLocation"
      StrLen $1 "$0"
      StrCpy $2 "$0" 1 -1
      ${If} $2 == "\"
      ${AndIf} $1 > 3
        StrCpy $0 "$0" -1
      ${EndIf}
      StrCpy $2 "$0" "" ${FRIDAY_APP_TAIL}
      ${If} $2 == "\${FRIDAY_APP_DIR}"
        StrCpy $2 "$0" ${FRIDAY_APP_TAIL}
        StrLen $1 "$2"
        ${If} $1 > 3
          StrCpy $FridayRoot "$2"
          !insertmacro FridayDropMissingRoot
        ${EndIf}
      ${EndIf}
    ${EndIf}
  !else
    !error "electron-builder no longer defines INSTALL_REGISTRY_KEY: customInit reads the remembered program folder there"
  !endif
!macroend

; What the FRIDAY already installed registered, read before anything is changed and before its uninstaller runs: the program
; folder electron-builder remembered (InstallLocation) and the command of its uninstaller (UninstallString). Both are only read
; here, for FridayLegacyRoot: the keys are electron-builder's defines, which a plain function cannot expand (the custom include
; comes before multiUser.nsh), so customInit keeps the values in two variables.
!macro FridayLegacyProbe
  StrCpy $FridayLegacyLoc ""
  StrCpy $FridayLegacyUn ""
  !ifdef INSTALL_REGISTRY_KEY
    ReadRegStr $FridayLegacyLoc HKCU "${INSTALL_REGISTRY_KEY}" "InstallLocation"
  !else
    !error "electron-builder no longer defines INSTALL_REGISTRY_KEY: customInit reads the installed program folder there"
  !endif
  !ifdef UNINSTALL_REGISTRY_KEY
    ReadRegStr $FridayLegacyUn HKCU "${UNINSTALL_REGISTRY_KEY}" "UninstallString"
  !else
    !error "electron-builder no longer defines UNINSTALL_REGISTRY_KEY: customInit reads the installed uninstaller there"
  !endif
!macroend

; FRIDAY Test shares the FRIDAY folder pointer (HKCU\Software\FRIDAY\WorkspacePath) on purpose, and an installed FRIDAY
; reads that pointer first. Out: $FridayProdRoot, the folder an installed FRIDAY uses: the pointer, or the parent of its
; program folder (<root>\App) when the pointer is gone; "" when FRIDAY is not installed (no FRIDAY.exe where its
; InstallPath says). One spelling: no trailing backslash. Read only.
Function FridayProductionRoot
  Push $R0
  Push $R1
  Push $R2
  StrCpy $FridayProdRoot ""
  ReadRegStr $R0 HKCU "Software\FRIDAY" "InstallPath"
  StrCpy $R1 "$R0" 1 -1
  StrLen $R2 "$R0"
  ${If} $R1 == "\"
  ${AndIf} $R2 > 3
    StrCpy $R0 "$R0" -1
  ${EndIf}
  ${If} $R0 != ""
  ${AndIf} ${FileExists} "$R0\FRIDAY.exe"
    ReadRegStr $FridayProdRoot HKCU "Software\FRIDAY" "WorkspacePath"
    ${If} $FridayProdRoot == ""
      StrCpy $R1 "$R0" "" ${FRIDAY_MAIN_APP_TAIL}
      ${If} $R1 == "\${FRIDAY_MAIN_APP_DIR}"
        StrCpy $FridayProdRoot "$R0" ${FRIDAY_MAIN_APP_TAIL}
      ${EndIf}
    ${EndIf}
    StrCpy $R1 "$FridayProdRoot" 1 -1
    StrLen $R2 "$FridayProdRoot"
    ${If} $R1 == "\"
    ${AndIf} $R2 > 3
      StrCpy $FridayProdRoot "$FridayProdRoot" -1
    ${EndIf}
  ${EndIf}
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; FRIDAY Test with FRIDAY installed may use only the folder FRIDAY uses: Test writes the shared pointer, so any other folder
; would silently move the installed FRIDAY there too. Without an installed FRIDAY, any folder is fine, as before. In:
; $FridayRoot. Out: $FridayRootMsg, the reason ("" when fine); FridayRootGate shows it and refuses. FRIDAY itself: always "".
Function FridayTestSharedRoot
  StrCpy $FridayRootMsg ""
  StrCpy $FridayProdRoot ""
  ${If} "${PRODUCT_NAME}" == "FRIDAY Test"
    Call FridayProductionRoot
  ${EndIf}
  ${If} $FridayProdRoot != ""
  ${AndIf} $FridayProdRoot != $FridayRoot
    StrCpy $FridayRootMsg "FRIDAY is installed and uses this folder:$\r$\n$FridayProdRoot$\r$\n$\r$\nFRIDAY Test shares that folder. Installing it anywhere else would move FRIDAY there too.$\r$\nInstall FRIDAY Test into $FridayProdRoot, or uninstall FRIDAY first."
  ${EndIf}
FunctionEnd

; The other direction: FRIDAY's own Setup moves the shared pointer, and FRIDAY Test follows the pointer at its next start,
; so a FRIDAY installed elsewhere would leave FRIDAY Test's program and data behind in the old folder. In: $FridayRoot.
; Out: $FridayTestRoot, the folder FRIDAY Test is installed in (the parent of the TestApp where its InstallPath says,
; FRIDAY.exe there) when it differs from $FridayRoot AND the pointer does not already name $FridayRoot; else "". A split
; that is already there (the pointer names this folder) is not made by this Setup, so its update goes on. FRIDAY Test: "".
Function FridayTestSplitRoot
  Push $R0
  Push $R1
  Push $R2
  StrCpy $FridayTestRoot ""
  ${If} "${PRODUCT_NAME}" != "FRIDAY Test"
    ReadRegStr $R0 HKCU "Software\FRIDAY Test" "InstallPath"
    StrCpy $R1 "$R0" 1 -1
    StrLen $R2 "$R0"
    ${If} $R1 == "\"
    ${AndIf} $R2 > 3
      StrCpy $R0 "$R0" -1
    ${EndIf}
    StrCpy $R1 "$R0" "" ${FRIDAY_TEST_APP_TAIL}
    ${If} $R1 == "\${FRIDAY_TEST_APP_DIR}"
    ${AndIf} ${FileExists} "$R0\FRIDAY.exe"
      StrCpy $R0 "$R0" ${FRIDAY_TEST_APP_TAIL}
      ReadRegStr $R1 HKCU "Software\FRIDAY" "WorkspacePath"
      StrCpy $R2 "$R1" 1 -1
      ${If} $R2 == "\"
        StrCpy $R1 "$R1" -1
      ${EndIf}
      ${If} $R0 != $FridayRoot
      ${AndIf} $R1 != $FridayRoot
        StrCpy $FridayTestRoot "$R0"
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; The check and the ownership question together, for the folder page and for a silent Setup. The one thing a refusal does not
; stop is the app's own update of a FRIDAY that already lives in a folder that is now on the unsafe list (a user folder): it
; goes on in place, with a warning, and the folder is adopted, never owned. A new installation keeps the hard refusal.
!macro FridayRootGate
  Call FridayTestSharedRoot
  ${If} $FridayRootMsg != ""
    MessageBox MB_ICONSTOP "$FridayRootMsg" /SD IDOK
    StrCpy $FridayRefuseWhy "test-shared: FRIDAY is installed and uses $FridayProdRoot, not $FridayRoot"
    !insertmacro FridayRootRefuse
  ${EndIf}
  Call FridayValidateRoot
  ${If} $FridayRootMsg == ""
    Call FridayRootSpace
  ${EndIf}
  ${If} $FridayRootMsg != ""
    ${If} $FridayRootSoft == "1"
    ${AndIf} $FridayIsUpdate == "1"
    ${AndIf} ${FileExists} "$FridayRoot\${FRIDAY_APP_DIR}\FRIDAY.exe"
      MessageBox MB_ICONEXCLAMATION "FRIDAY is already installed in this folder:$\r$\n$FridayRoot$\r$\n$\r$\n$FridayRootMsg$\r$\n$\r$\nThe update goes on in place. FRIDAY never deletes that folder; to move FRIDAY, choose another folder when you run Setup yourself." /SD IDOK
      Call FridayRootPreexisting
      StrCpy $FridayRootOwned "0"
    ${Else}
      MessageBox MB_ICONSTOP "$FridayRootMsg" /SD IDOK
      StrCpy $FridayRefuseWhy "root-validation: $FridayRootWhy: $FridayRoot"
      !insertmacro FridayRootRefuse
    ${EndIf}
  ${Else}
    Call FridayRootOwnership
    ${If} $FridayRootOwned == "refused"
      StrCpy $FridayRefuseWhy "ownership: the owner chose another folder than $FridayRoot"
      !insertmacro FridayRootRefuse
    ${EndIf}
  ${EndIf}
  ; Last, for a folder that passed: FRIDAY Test installed in another folder. The wizard asks (No is the default and the
  ; answer nobody gives); a silent Setup stops with exit code 2 and writes nothing unless /ALLOWTESTSPLIT is given.
  Call FridayTestSplitRoot
  ${If} $FridayTestRoot != ""
    ${If} ${Silent}
      StrCpy $FridayCmdWord "/ALLOWTESTSPLIT"
      Call FridayHasCmdWord
      ${If} $FridayCmdHit != "1"
        MessageBox MB_ICONSTOP "FRIDAY Test is installed in $FridayTestRoot. Installing FRIDAY into another folder would leave FRIDAY Test's data there. Nothing was changed.$\r$\nTo install anyway, run Setup again with /ALLOWTESTSPLIT." /SD IDOK
        StrCpy $FridayRefuseWhy "test-split: FRIDAY Test is installed in $FridayTestRoot, not $FridayRoot (/ALLOWTESTSPLIT not given)"
        !insertmacro FridayRootRefuse
      ${EndIf}
    ${Else}
      ${IfNot} ${Cmd} `MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "FRIDAY Test is installed in $FridayTestRoot. Using another folder leaves its data there. Continue?" /SD IDNO IDYES`
        StrCpy $FridayRefuseWhy "test-split: answered No"
        !insertmacro FridayRootRefuse
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

; THE SHARED UPDATE LOCK (<root>\system\update.lock, electron/update-record.cjs). While another update holds it (npm run update:root,
; the app's source update) a wizard Setup would replace the program under it, so Setup stops with exit code 2 and changes
; nothing. Three cases go on: no lock; a lock whose last write is older than ten minutes (a heartbeat stopped, the holder
; is gone); and a lock that carries the "handoff" mark (the app or npm run update:app gave it to this very Setup). A silent
; --updated Setup is only ever started by the updater that holds the lock, so it goes on too. Nothing is deleted here.
Function FridayUpdateLockGate
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  StrCpy $R3 "$FridayRoot\system\update.lock"
  ${IfNot} ${FileExists} "$R3"
    Goto friday_ul_done
  ${EndIf}
  ${If} $FridayIsUpdate == "1"
    Goto friday_ul_done
  ${EndIf}
  ; The lock is one line of JSON; a hand-over to Setup is the only part of it with an object inside (":{").
  StrCpy $R0 ""
  ClearErrors
  FileOpen $R1 "$R3" r
  ${IfNot} ${Errors}
    FileRead $R1 $R0 1024
    FileClose $R1
  ${EndIf}
  StrCpy $R2 "0"
  System::Call 'Shlwapi::StrStrIW(w R0, w ":{")i .R2'
  ${If} $R2 != 0
    Goto friday_ul_done
  ${EndIf}
  ; Last write of the lock against now (100 ns steps): older than ten minutes is a lock nobody keeps alive.
  StrCpy $R4 "-1"
  System::Call 'Kernel32::CreateFileW(w R3, i 128, i 7, i 0, i 3, i 128, i 0)i .R4'
  ${If} $R4 != "-1"
  ${AndIf} $R4 != 0
  ${AndIf} $R4 != "4294967295"
    StrCpy $R5 ""
    StrCpy $R2 "0"
    System::Call 'Kernel32::GetFileTime(i R4, i 0, i 0, *l .R5)i .R2'
    System::Call 'Kernel32::CloseHandle(i R4)'
    ${If} $R2 != 0
    ${AndIf} $R5 != ""
      System::Call 'Kernel32::GetSystemTimeAsFileTime(*l .R3)'
      System::Int64Op $R3 - $R5
      Pop $R3
      System::Int64Op $R3 > 6000000000
      Pop $R3
      ${If} $R3 == 1
        Goto friday_ul_done
      ${EndIf}
    ${EndIf}
  ${EndIf}
  MessageBox MB_ICONSTOP "Another FRIDAY update is running in this folder (system\update.lock).$\r$\nWait for it to finish, then run Setup again. Nothing was changed." /SD IDOK
  !insertmacro FridaySetupNote "update-lock: held by another update"
  SetErrorLevel 2
  Call FridayDropEmptyFolders
  Abort
  friday_ul_done:
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

!macro customInit
  StrCpy $FridayIsUpdate "0"
  StrCpy $FridayRootStale ""
  ${If} ${isUpdated}
    StrCpy $FridayIsUpdate "1"
  ${EndIf}
  !insertmacro FridayLegacyProbe
  !insertmacro FridayRefuseAllUsers
  Call FridayDetectCmdRoot
  Call FridayDetectBuildRoot
  !insertmacro FridayDowngradeGuard
  ${If} $FridayCmdRoot == "1"
    ; The folder passed with /D is the ONE root, in one spelling ("D:\FRIDAY\" is "D:\FRIDAY", so a trailing backslash
    ; never turns "D:\FRIDAY\App\" into "App\App"), tolerating a root that already ends in \App; the program goes to
    ; <root>\App exactly like the wizard does.
    StrCpy $FridayRoot "$FridayCmdValue"
    StrLen $1 "$FridayRoot"
    StrCpy $0 "$FridayRoot" 1 -1
    ${If} $0 == "\"
    ${AndIf} $1 > 3
      StrCpy $FridayRoot "$FridayRoot" -1
    ${EndIf}
    StrCpy $0 "$FridayRoot" "" ${FRIDAY_APP_TAIL}
    ${If} $0 == "\${FRIDAY_APP_DIR}"
      StrCpy $FridayRoot "$FridayRoot" ${FRIDAY_APP_TAIL}
    ${EndIf}
  ${Else}
    StrCpy $FridayRoot ""
    ${If} $FridayBuildRoot != ""
    ${AndIf} $FridayIsUpdate != "1"
      StrCpy $FridayRoot "$FridayBuildRoot"
    ${EndIf}
    ${If} $FridayRoot == ""
      ReadRegStr $FridayRoot HKCU "Software\FRIDAY" "WorkspacePath"
      !insertmacro FridayDropMissingRoot
    ${EndIf}
    !insertmacro FridayRootFromInstallLocation
    ${If} $FridayRoot == ""
      StrCpy $FridayRoot "$PROFILE\${FRIDAY_DEFAULT_ROOT_NAME}"
    ${EndIf}
  ${EndIf}
  ; Whichever source named it, a folder inside an installed FRIDAY program folder (a pointer an earlier app wrote as
  ; <root>\App\resources) is never the FRIDAY folder: the folder that holds the program is.
  Call FridayRootOutOfProgram
  ; An empty /D= names no folder at all.
  ${If} $FridayRoot == ""
    MessageBox MB_ICONSTOP "Please choose a folder." /SD IDOK
    !insertmacro FridaySetupNote "root-validation: empty /D= value"
    SetErrorLevel 2
    Call FridayDropEmptyFolders
    Abort
  ${EndIf}
  ; A whole drive ("D:\") is not a FRIDAY folder: "Delete all FRIDAY data" would then empty the drive.
  StrLen $1 "$FridayRoot"
  ${If} $1 < 4
    MessageBox MB_ICONSTOP "FRIDAY needs a folder of its own, not a whole drive.$\r$\nUse a folder such as D:\FRIDAY." /SD IDOK
    !insertmacro FridaySetupNote "root-validation: whole drive: $FridayRoot"
    SetErrorLevel 2
    Call FridayDropEmptyFolders
    Abort
  ${EndIf}
  ; A Setup that was cut off after its old uninstaller ran (a killed process, a power cut) left a safety copy of the program
  ; folder: it is put back now, before anything else, in the folder this Setup uses and in the one the registry remembers.
  StrCpy $FridayAppRoot "$FridayRoot"
  Call FridayAppSettle
  ReadRegStr $0 HKCU "Software\FRIDAY" "WorkspacePath"
  ${If} $0 != ""
  ${AndIf} $0 != "$FridayRoot"
    StrCpy $FridayAppRoot "$0"
    Call FridayAppSettle
  ${EndIf}
  ; A silent Setup has no folder page: the same checks run here, with nobody to answer. A refusal ends Setup with exit
  ; code 2 and nothing has been written. On the wizard the folder page does the same when the owner presses Next.
  ${If} ${Silent}
    !insertmacro FridayRejectProtected "$PROGRAMFILES" "Program Files"
    !insertmacro FridayRejectProtected "$PROGRAMFILES64" "Program Files"
    !insertmacro FridayRejectProtected "$WINDIR" "the Windows folder"
    !insertmacro FridayRootGate
  ${EndIf}
  Call FridayUpdateLockGate
  StrCpy $INSTDIR "$FridayRoot\${FRIDAY_APP_DIR}"
!macroend


; FRIDAY TEST'S PROFILE THROUGH AN UPDATE. electron-builder runs the uninstaller of the INSTALLED FRIDAY Test before it
; copies the new files (installSection.nsh: uninstallOldVersion), and an uninstaller from a build before this one removes
; <root>\profiles\test with RMDir /r even in an update. So, once FRIDAY Test is closed and before that old uninstaller
; starts, the profile is renamed (one step on the same folder, never copied) to <root>\profiles\.test-keep-<tick count>,
; with its full name written to HKCU\Software\FRIDAY Test\PendingProfile FIRST. customInstall renames it back. A Setup
; that stops after the move (the old uninstaller failed: customUnInstallCheck) renames it back before it quits; Setup's
; own refusals (customInit, the folder page) all come before the move. SAFETY NET when Setup is cut off in between (power
; loss, a crash, a failed file copy): the folder keeps its .test-keep name, PendingProfile names it, nothing ever deletes a
; .test-keep folder (FRIDAY's Delete all keeps it), the next FRIDAY Test Setup renames it back first, and the app does the
; same at the start of the test profile (electron/friday-paths.cjs restoreTestProfile, before the folder structure is
; made). The root is the one the old uninstaller uses: WorkspacePath, else the parent of TestApp.
; THE OLD RUNTIME. FRIDAY Test's Python environment lives in TestApp\runtime (the owner's decision, at the top), and the
; old uninstaller leaves it to electron-builder's move of the program folder, which renames every file into %TEMP% one by
; one (a copy when the folder is not on C:): gigabytes, and a full C: drive stops the update. So the same step renames
; TestApp\runtime in one go to <root>\TestApp-runtime-old-<tick count> (PendingRuntime names it), customInstall deletes
; it (the new runtime is made again, as every Test update does), and a failed old uninstaller puts it back. A runtime that
; cannot be renamed stays and the move carries it, as before.
!macro FridayTestProfileAside
  ${If} "${PRODUCT_NAME}" == "FRIDAY Test"
    !ifdef UNINSTALL_REGISTRY_KEY
      ReadRegStr $FridayTestOld HKCU "${UNINSTALL_REGISTRY_KEY}" "UninstallString"
    !else
      !error "electron-builder no longer defines UNINSTALL_REGISTRY_KEY: FRIDAY Test reads there whether an old uninstaller will run"
    !endif
    !ifdef INSTALL_REGISTRY_KEY
      ReadRegStr $FridayTestLoc HKCU "${INSTALL_REGISTRY_KEY}" "InstallLocation"
    !else
      !error "electron-builder no longer defines INSTALL_REGISTRY_KEY: FRIDAY Test reads its program folder there"
    !endif
    Call FridayTestProfileAside
  ${EndIf}
!macroend

; In: $FridayTestOld (the old uninstaller, "" when none will run), $FridayTestLoc (its program folder). A rename that fails
; (a program still holds the profile) stops Setup with exit code 2 before anything was removed.
Function FridayTestProfileAside
  Push $R0
  Push $R1
  Push $R2
  ; A profile an earlier, cut-off update left aside goes back first.
  Call FridayTestProfileBack
  ${If} $FridayTestOld != ""
    ReadRegStr $R0 HKCU "Software\FRIDAY" "WorkspacePath"
    ${If} $R0 == ""
      StrCpy $R0 "$FridayTestLoc"
      StrCpy $R1 "$R0" 1 -1
      StrLen $R2 "$R0"
      ${If} $R1 == "\"
      ${AndIf} $R2 > 3
        StrCpy $R0 "$R0" -1
      ${EndIf}
      StrCpy $R1 "$R0" "" ${FRIDAY_APP_TAIL}
      ${If} $R1 == "\${FRIDAY_APP_DIR}"
        StrCpy $R0 "$R0" ${FRIDAY_APP_TAIL}
      ${Else}
        StrCpy $R0 ""
      ${EndIf}
    ${Else}
      StrCpy $R1 "$R0" 1 -1
      StrLen $R2 "$R0"
      ${If} $R1 == "\"
      ${AndIf} $R2 > 3
        StrCpy $R0 "$R0" -1
      ${EndIf}
    ${EndIf}
    StrLen $R2 "$R0"
    ${If} $R2 > 3
    ${AndIf} ${FileExists} "$R0\profiles\test\*.*"
      StrCpy $R1 ""
      System::Call 'Kernel32::GetTickCount()i .R1'
      StrCpy $FridayTestKeep "$R0\profiles\.test-keep-$R1"
      WriteRegStr HKCU "Software\FRIDAY Test" "PendingProfile" "$FridayTestKeep"
      ClearErrors
      Rename "$R0\profiles\test" "$FridayTestKeep"
      ${If} ${Errors}
        DeleteRegValue HKCU "Software\FRIDAY Test" "PendingProfile"
        StrCpy $FridayTestKeep ""
        DetailPrint "FRIDAY Test's profile could not be set aside for the update:"
        DetailPrint "  $R0\profiles\test"
        !insertmacro FridaySetupNote "test-profile: could not rename $R0\profiles\test aside"
        MessageBox MB_ICONSTOP "FRIDAY Test could not set its profile aside for the update:$\r$\n$R0\profiles\test$\r$\n$\r$\nSetup stopped and nothing was changed. Close every program that uses that folder, then run Setup again." /SD IDOK
        SetErrorLevel 2
        Quit
      ${EndIf}
      DetailPrint "FRIDAY Test's profile is set aside for the update:"
      DetailPrint "  $FridayTestKeep"
    ${EndIf}
    ; The old program's runtime, out of the folder electron-builder moves file by file (never through a link).
    StrCpy $FridayTestRuntime ""
    StrCpy $R0 "$FridayTestLoc"
    StrCpy $R1 "$R0" 1 -1
    StrLen $R2 "$R0"
    ${If} $R1 == "\"
    ${AndIf} $R2 > 3
      StrCpy $R0 "$R0" -1
    ${EndIf}
    StrCpy $R1 "$R0" "" ${FRIDAY_APP_TAIL}
    ${If} $R1 == "\${FRIDAY_APP_DIR}"
    ${AndIf} ${FileExists} "$R0\runtime\*.*"
      StrCpy $R2 "0"
      System::Call 'Kernel32::GetFileAttributesW(w "$R0\runtime")i .R2'
      IntOp $R2 $R2 & 1024
      ${If} $R2 == 0
        StrCpy $R1 ""
        System::Call 'Kernel32::GetTickCount()i .R1'
        StrCpy $FridayTestRuntime "$R0-runtime-old-$R1"
        WriteRegStr HKCU "Software\FRIDAY Test" "PendingRuntime" "$FridayTestRuntime"
        ClearErrors
        Rename "$R0\runtime" "$FridayTestRuntime"
        ${If} ${Errors}
          DeleteRegValue HKCU "Software\FRIDAY Test" "PendingRuntime"
          StrCpy $FridayTestRuntime ""
          DetailPrint "The old Python runtime stays in:"
          DetailPrint "  $R0\runtime"
          DetailPrint "The update moves it with the program."
        ${Else}
          DetailPrint "The old Python runtime is set aside for the update:"
          DetailPrint "  $FridayTestRuntime"
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; In: $FridayTestRuntime, or the PendingRuntime value. The name must be <...>\TestApp-runtime-old-<n> and no link; then
; "drop" deletes it (after an install) and "back" renames it to <...>\TestApp\runtime when that is free (a failed old
; uninstaller). In: $FridayTestRuntimeMode "drop" or "back".
Function FridayTestRuntimeDone
  Push $R1
  Push $R2
  ${If} $FridayTestRuntime == ""
    ReadRegStr $FridayTestRuntime HKCU "Software\FRIDAY Test" "PendingRuntime"
  ${EndIf}
  ${If} $FridayTestRuntime != ""
    ${GetFileName} "$FridayTestRuntime" $R1
    StrCpy $R2 "${FRIDAY_APP_DIR}-runtime-old-"
    StrLen $R2 "$R2"
    StrCpy $R1 "$R1" $R2
    ${If} $R1 != "${FRIDAY_APP_DIR}-runtime-old-"
      DetailPrint "PendingRuntime does not name a runtime FRIDAY Test"
      DetailPrint "set aside; nothing is removed:"
      DetailPrint "  $FridayTestRuntime"
      DeleteRegValue HKCU "Software\FRIDAY Test" "PendingRuntime"
      StrCpy $FridayTestRuntime ""
    ${EndIf}
  ${EndIf}
  ${If} $FridayTestRuntime != ""
    StrCpy $R2 "0"
    System::Call 'Kernel32::GetFileAttributesW(w "$FridayTestRuntime")i .R2'
    ${If} $R2 == "-1"
      DeleteRegValue HKCU "Software\FRIDAY Test" "PendingRuntime"
    ${Else}
      IntOp $R2 $R2 & 1024
      ${If} $R2 == 0
        ${If} $FridayTestRuntimeMode == "back"
          ; <...>\TestApp-runtime-old-<n> -> <...>\TestApp\runtime
          StrLen $R1 "$FridayTestRuntime"
          ${GetFileName} "$FridayTestRuntime" $R2
          StrLen $R2 "$R2"
          IntOp $R1 $R1 - $R2
          IntOp $R1 $R1 - 1
          StrCpy $R1 "$FridayTestRuntime" $R1
          StrCpy $R1 "$R1\${FRIDAY_APP_DIR}\runtime"
          ${IfNot} ${FileExists} "$R1\*.*"
            ClearErrors
            Rename "$FridayTestRuntime" "$R1"
            ${IfNot} ${Errors}
              DeleteRegValue HKCU "Software\FRIDAY Test" "PendingRuntime"
              DetailPrint "The old Python runtime is back in:"
              DetailPrint "  $R1"
            ${EndIf}
          ${EndIf}
        ${Else}
          DetailPrint "Removing the old Python runtime:"
          DetailPrint "  $FridayTestRuntime"
          RMDir /r "$FridayTestRuntime"
          DeleteRegValue HKCU "Software\FRIDAY Test" "PendingRuntime"
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${EndIf}
  StrCpy $FridayTestRuntime ""
  Pop $R2
  Pop $R1
FunctionEnd

; Puts the profile set aside back as <root>\profiles\test: the one this Setup moved ($FridayTestKeep), else the one
; PendingProfile names. Only a folder named .test-keep-* inside a profiles folder is renamed; nothing is ever deleted.
; When a profiles\test is already there, both stay and the install log names both.
Function FridayTestProfileBack
  Push $R0
  Push $R1
  ${If} $FridayTestKeep == ""
    ReadRegStr $FridayTestKeep HKCU "Software\FRIDAY Test" "PendingProfile"
  ${EndIf}
  ${If} $FridayTestKeep != ""
    ${GetFileName} "$FridayTestKeep" $R0
    StrCpy $R1 "$R0" 11
    ${If} $R1 != ".test-keep-"
      StrCpy $FridayTestKeep ""
    ${EndIf}
  ${EndIf}
  ${If} $FridayTestKeep != ""
    ; $R1 the profiles folder that holds it.
    StrLen $R0 "$R0"
    IntOp $R0 $R0 + 1
    StrLen $R1 "$FridayTestKeep"
    IntOp $R1 $R1 - $R0
    StrCpy $R1 "$FridayTestKeep" $R1
    ${GetFileName} "$R1" $R0
    ${If} $R0 != "profiles"
      StrCpy $FridayTestKeep ""
    ${EndIf}
  ${EndIf}
  ${If} $FridayTestKeep != ""
    ${If} ${FileExists} "$FridayTestKeep\*.*"
      ${If} ${FileExists} "$R1\test\*.*"
        DetailPrint "FRIDAY Test has a profile in:"
        DetailPrint "  $R1\test"
        DetailPrint "and the one set aside for the update in:"
        DetailPrint "  $FridayTestKeep"
        DetailPrint "Both are kept."
        DeleteRegValue HKCU "Software\FRIDAY Test" "PendingProfile"
      ${Else}
        ClearErrors
        Rename "$FridayTestKeep" "$R1\test"
        ${If} ${Errors}
          DetailPrint "FRIDAY Test's profile stays in:"
          DetailPrint "  $FridayTestKeep"
          DetailPrint "It could not be renamed back to:"
          DetailPrint "  $R1\test"
        ${Else}
          DetailPrint "FRIDAY Test's profile is back in:"
          DetailPrint "  $R1\test"
          DeleteRegValue HKCU "Software\FRIDAY Test" "PendingProfile"
        ${EndIf}
      ${EndIf}
    ${Else}
      ; The folder it names is gone (renamed back by hand): the note is history.
      DeleteRegValue HKCU "Software\FRIDAY Test" "PendingProfile"
    ${EndIf}
  ${EndIf}
  StrCpy $FridayTestKeep ""
  Pop $R1
  Pop $R0
FunctionEnd

; THE OLD UNINSTALLER'S RESULT. electron-builder lets these hooks replace its own check (installUtil.nsh,
; handleUninstallResult), whose "uninstallFailed" message has no /SD answer and would hold a hidden update forever. Same
; outcome as the template: an uninstaller that could not start is logged and the install goes on; one that ended with a
; non-zero code stops Setup with exit code 2 (the app's updater reads it), now with an answer of its own. FRIDAY Test's
; profile set aside goes back first. The two hooks that insert it are at the end of this file, after customUnInstall.
!macro FridayOldUninstallCheck
  ${If} ${Errors}
    DetailPrint "Uninstall was not successful."
    DetailPrint "Not able to launch uninstaller!"
  ${Else}
    ${If} $R0 != 0
      ${If} "${PRODUCT_NAME}" == "FRIDAY Test"
        Call FridayTestProfileBack
        StrCpy $FridayTestRuntimeMode "back"
        Call FridayTestRuntimeDone
      ${EndIf}
      DetailPrint "Uninstall was not successful."
      DetailPrint "Uninstaller error code: $R0."
      !insertmacro FridaySetupNote "old-uninstaller: code $R0"
      ; The old uninstaller may have removed part of the program: the safety copy puts it back before Setup ends.
      StrCpy $FridayAppRoot "$FridayRoot"
      Call FridayAppSettle
      MessageBox MB_OK|MB_ICONEXCLAMATION "The old ${PRODUCT_NAME} could not be removed (code $R0). ${PRODUCT_NAME} was not changed by this Setup." /SD IDOK
      SetErrorLevel 2
      Quit
    ${EndIf}
  ${EndIf}
!macroend

!macro customPageAfterChangeDir
  Page custom FridayRootPageCreate FridayRootPageLeave
!macroend

Function FridayRootPageCreate
  ; The folder customInit chose is what the page shows: an explicit /D=, the CMD build folder Setup was started from, the
  ; folder an earlier installation remembers, or the default. A folder typed earlier stays when the owner comes back.
  ${If} $FridayRoot == ""
    ReadRegStr $FridayRoot HKCU "Software\FRIDAY" "WorkspacePath"
    Call FridayRootOutOfProgram
  ${EndIf}
  ${If} $FridayRoot == ""
    StrCpy $FridayRoot "$PROFILE\${FRIDAY_DEFAULT_ROOT_NAME}"
  ${EndIf}

  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}

  !insertmacro MUI_HEADER_TEXT "Where should FRIDAY live?" \
    "One folder holds all of FRIDAY: the program and your data, side by side."

  ${NSD_CreateLabel} 0 0 100% 32u \
    "FRIDAY installs into <folder>\${FRIDAY_APP_DIR} and keeps your database, memory, models, \
agents, skills, plugins, workflows and Python environment in sibling folders under the same root. \
An existing FRIDAY folder is detected and reused - nothing inside it is deleted \
or overwritten, and it survives a normal uninstall."
  Pop $0

  ${NSD_CreateDirRequest} 0 38u 80% 12u "$FridayRoot"
  Pop $FridayRootText

  ${NSD_CreateBrowseButton} 82% 38u 17% 12u "Browse..."
  Pop $0
  ${NSD_OnClick} $0 FridayRootBrowse

  ${NSD_CreateLabel} 0 56u 100% 40u ""
  Pop $FridayDetectedText

  ${NSD_CreateLabel} 0 98u 100% 12u "Free space needed on that drive: about ${FRIDAY_NEED_FRESH_GB} GB for a first install, ${FRIDAY_NEED_UPDATE_GB} GB for an update."
  Pop $0

  Call FridayRootDetect
  nsDialogs::Show
FunctionEnd

Function FridayRootBrowse
  ${NSD_GetText} $FridayRootText $0
  nsDialogs::SelectFolderDialog "Select the FRIDAY folder" "$0"
  Pop $1
  ${If} $1 != error
    ${NSD_SetText} $FridayRootText "$1"
    Call FridayRootDetect
  ${EndIf}
FunctionEnd

; One line of the report: the folder (relative to the root) and the word shown for it.
!macro FridayDetectFolder Folder Label
  ${If} ${FileExists} "$FridayRoot\${Folder}\*.*"
    StrCpy $FridayDetected "$FridayDetected ${Label},"
  ${EndIf}
!macroend

; Reads what already exists in $FridayRoot into $FridayDetected, so the folder is known as reused, not reset. Nothing
; here creates, moves or removes a folder.
Function FridayRootScan
  StrCpy $FridayDetected ""

  ${If} ${FileExists} "$FridayRoot\database\friday.sqlite3"
  ${OrIf} ${FileExists} "$FridayRoot\database\friday.db"
    StrCpy $FridayDetected "$FridayDetected database,"
  ${EndIf}
  ${If} ${FileExists} "$FridayRoot\config\*.*"
    StrCpy $FridayDetected "$FridayDetected config,"
  ${EndIf}
  ${If} ${FileExists} "$FridayRoot\memory\*.*"
    StrCpy $FridayDetected "$FridayDetected memory,"
  ${EndIf}
  ${If} ${FileExists} "$FridayRoot\models\*.*"
    StrCpy $FridayDetected "$FridayDetected models,"
  ${EndIf}
  ${If} ${FileExists} "$FridayRoot\agents\*.*"
    StrCpy $FridayDetected "$FridayDetected agents,"
  ${EndIf}
  ${If} ${FileExists} "$FridayRoot\skills\*.*"
    StrCpy $FridayDetected "$FridayDetected skills,"
  ${EndIf}
  ${If} ${FileExists} "$FridayRoot\plugins\*.*"
    StrCpy $FridayDetected "$FridayDetected plugins,"
  ${EndIf}
  ${If} ${FileExists} "$FridayRoot\workflows\*.*"
    StrCpy $FridayDetected "$FridayDetected workflows,"
  ${EndIf}
  ; A folder made by the CMD build (setup, doctor, build:win) holds the runtime, the caches and the installers it built,
  ; and the older spellings (aliases) of the storage contract: it is an existing FRIDAY folder, so it is reused as it
  ; is. The build itself is recognised by its own script and its build manifest.
  !insertmacro FridayDetectFolder "runtime" "runtime"
  !insertmacro FridayDetectFolder "cache" "cache"
  !insertmacro FridayDetectFolder "installer" "installer"
  !insertmacro FridayDetectFolder "downloads" "downloads"
  !insertmacro FridayDetectFolder "updates" "updates"
  !insertmacro FridayDetectFolder "db" "database"
  !insertmacro FridayDetectFolder "data\models" "models"
  !insertmacro FridayDetectFolder "cache\models" "models"
  !insertmacro FridayDetectFolder "data\state" "state"
  !insertmacro FridayDetectFolder "resources\voices" "voices"
  !insertmacro FridayDetectFolder "resources\assets" "pictures"
  !insertmacro FridayDetectFolder "resources\fonts" "fonts"
  !insertmacro FridayDetectFolder "resources\sounds" "sounds"
  ${If} ${FileExists} "$FridayRoot\scripts\build-windows.cmd"
  ${OrIf} ${FileExists} "$FridayRoot\installer\manifests\local-build.json"
    StrCpy $FridayDetected "$FridayDetected CMD build,"
  ${EndIf}
FunctionEnd

; The folder page's report under the folder box.
Function FridayRootDetect
  ${NSD_GetText} $FridayRootText $FridayRoot
  Call FridayRootScan

  ${If} $FridayDetected == ""
    ${If} $FridayRootStale != ""
    ${AndIf} $FridayRoot == "$FridayRootStale"
      ${NSD_SetText} $FridayDetectedText "The folder FRIDAY used before is missing - it was moved or deleted. A new FRIDAY folder is made here: the program goes to $FridayRoot\${FRIDAY_APP_DIR} and the full data structure is created beside it."
    ${Else}
      ${NSD_SetText} $FridayDetectedText "New FRIDAY folder - the program goes to $FridayRoot\${FRIDAY_APP_DIR} and the full data structure is created beside it."
    ${EndIf}
  ${Else}
    ; The scan builds " name," per folder: drop the leading space and the trailing comma so the list reads (database, memory).
    StrCpy $FridayDetected $FridayDetected "" 1
    StrCpy $FridayDetected $FridayDetected -1
    ${NSD_SetText} $FridayDetectedText "Existing FRIDAY folder detected ($FridayDetected) - it will be validated and reused, never overwritten. Only $FridayRoot\${FRIDAY_APP_DIR} is replaced."
  ${EndIf}
FunctionEnd

; One more folder question, asked in two shapes. Is the folder EMPTY: nothing in it at all, or nothing but an empty program folder
; (App or TestApp: electron-builder's SetOutPath has already made it). $FridayRootEmpty is "1" or "0". A folder that does not
; exist is empty.
Function FridayRootIsEmpty
  Push $R0
  Push $R1
  Push $R2
  StrCpy $FridayRootEmpty "1"
  FindFirst $R0 $R1 "$FridayRoot\*.*"
  StrCmp $R0 "" friday_empty_done
  friday_empty_loop:
    StrCmp $R1 "" friday_empty_done
    StrCmp $R1 "." friday_empty_next
    StrCmp $R1 ".." friday_empty_next
    StrCmp $R1 "App" friday_empty_prog
    StrCmp $R1 "TestApp" friday_empty_prog
    Goto friday_empty_full
  friday_empty_prog:
    ${DirState} "$FridayRoot\$R1" $R2
    StrCmp $R2 "0" friday_empty_next
  friday_empty_full:
    StrCpy $FridayRootEmpty "0"
    Goto friday_empty_close
  friday_empty_next:
    FindNext $R0 $R1
    Goto friday_empty_loop
  friday_empty_close:
  FindClose $R0
  friday_empty_done:
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; In and out: $FridayRootSkel (FridayIsSkeletonBody).
Function FridayIsSkeleton
  !insertmacro FridayIsSkeletonBody "$FridayRootSkel"
FunctionEnd

; Which of FRIDAY's own data folders were already in the folder when the owner adopted it (",memory,models,"): "Delete all
; FRIDAY data" later leaves exactly those alone, so a models, database or runtime folder of his own survives. A folder that
; is empty or holds only Git's placeholders is FRIDAY's skeleton, not the owner's, and is not listed. An update of a folder
; adopted earlier keeps the list it was given then: by now FRIDAY's own data is in those folders too.
!macro FridayPreProbe Name
  ${If} ${FileExists} "$FridayRoot\${Name}\*.*"
    StrCpy $FridayRootSkel "$FridayRoot\${Name}"
    Call FridayIsSkeleton
    ${If} $FridayRootSkel != "1"
      ; Two steps: "$FridayRootPre${Name}" would read as one longer variable name.
      StrCpy $R0 "${Name},"
      StrCpy $FridayRootPre "$FridayRootPre$R0"
    ${EndIf}
  ${EndIf}
!macroend

Function FridayRootPreexisting
  Push $R0
  ReadRegStr $R0 HKCU "Software\FRIDAY" "AdoptedRoot"
  ${If} $R0 == "$FridayRoot"
    ReadRegStr $FridayRootPre HKCU "Software\FRIDAY" "AdoptedPreexisting"
  ${Else}
    StrCpy $FridayRootPre ","
    ; Every data folder already in a folder that is ADOPTED is recorded as the owner's, whatever an old OwnedRoot mark
    ; says: a marked folder that is not owned now is one the owner deleted and made again, or one an older Setup marked
    ; without a stamp, and Delete all must never take what is in it. Only a folder decided OWNED records nothing.
    !insertmacro FridayPreProbe "memory"
    !insertmacro FridayPreProbe "conversations"
    !insertmacro FridayPreProbe "brain-data"
    !insertmacro FridayPreProbe "database"
    !insertmacro FridayPreProbe "security"
    !insertmacro FridayPreProbe "voices"
    !insertmacro FridayPreProbe "models"
    !insertmacro FridayPreProbe "runtime"
  ${EndIf}
  Pop $R0
FunctionEnd

; The legacy-root proof. FRIDAY 1.2.5.7 and the releases before it wrote no ownership mark, so the first Setup of this line over
; such an install finds a folder that holds the owner's data folders and no OwnedRoot, no AdoptedRoot. Adopting it as it is
; records every data folder already there as the owner's, and "Delete all FRIDAY data" then removes none of them, though they
; are FRIDAY's. The whole folder is never granted (an owner-chosen folder may hold his own files): only the record changes,
; to "nothing was there before" (AdoptedPreexisting ","), so the eight data folders can go and the folder itself, with
; every other file in it, always stays. It is decided only when ALL of these hold, and any doubt means "0" (behaviour as it
; was): (1) Setup is FRIDAY, not FRIDAY Test; (2) an old FRIDAY is registered (its InstallLocation and UninstallString, read in
; customInit), so this is an upgrade and never a fresh install; (3) InstallLocation is <root>\App, WorkspacePath is the
; root, <root>\App\FRIDAY.exe is there, and the registered uninstaller is a file inside <root>\App, each path written the way
; Windows spells it (GetFullPathNameW, then GetLongPathNameW) before it is compared, so a short name or a trailing
; backslash cannot make two folders look alike or one folder look different; (4) the root is not a link; and (5) every entry
; at the top of the root is on the closed list below (FRIDAY's own folders of electron/friday-contract.cjs, the data folders,
; the program and profile folders, and the root files the app writes), a plain folder or file whose reparse-point bit (1024)
; is clear, a folder where a folder is expected. The scan stops at the first entry that is not on the list. It only reads.
; In: $FridayRoot. Out: $FridayLegacyOk "1" or "0". $R0-$R6 are saved and restored.
!macro FridayLegacyDir Name
  ${If} $R1 == "${Name}"
    StrCpy $R4 "dir"
  ${EndIf}
!macroend

!macro FridayLegacyFile Name
  ${If} $R1 == "${Name}"
    StrCpy $R4 "file"
  ${EndIf}
!macroend

; In: $FridayNormIn a path. Out: $FridayNormOut the path as Windows spells it (GetFullPathNameW: "." and ".." parts, doubled
; and trailing separators; GetLongPathNameW: an 8.3 short name becomes the long one when the path exists), with one trailing
; backslash dropped (never from a drive root), or "" when Windows gives no answer. $R0-$R3 are saved and restored.
Function FridayNormalizeSpelling
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  StrCpy $FridayNormOut ""
  StrCpy $R0 "$FridayNormIn"
  StrCpy $R1 ""
  StrCpy $R2 "0"
  System::Call 'Kernel32::GetFullPathNameW(w R0, i ${NSIS_MAX_STRLEN}, w .R1, i 0)i .R2'
  ${If} $R2 != 0
  ${AndIf} $R1 != ""
    StrCpy $R3 ""
    StrCpy $R2 "0"
    System::Call 'Kernel32::GetLongPathNameW(w R1, w .R3, i ${NSIS_MAX_STRLEN})i .R2'
    ${If} $R2 != 0
    ${AndIf} $R3 != ""
      StrCpy $R1 "$R3"
    ${EndIf}
    StrLen $R2 "$R1"
    ${If} $R2 > 3
      IntOp $R3 $R2 - 1
      StrCpy $R2 "$R1" 1 $R3
      ${If} $R2 == "\"
        StrCpy $R1 "$R1" $R3
      ${EndIf}
    ${EndIf}
    StrCpy $FridayNormOut "$R1"
  ${EndIf}
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

Function FridayLegacyRoot
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5
  Push $R6
  StrCpy $FridayLegacyOk "0"
  ; FRIDAY Test writes no marks, and its own uninstall key is another one.
  ${If} "${PRODUCT_NAME}" == "FRIDAY Test"
    Goto friday_leg_end
  ${EndIf}
  ; No old FRIDAY registered: a fresh install, nothing to prove.
  StrCmp $FridayLegacyLoc "" friday_leg_end
  StrCmp $FridayLegacyUn "" friday_leg_end
  StrCpy $FridayNormIn "$FridayRoot"
  Call FridayNormalizeSpelling
  StrCpy $R0 "$FridayNormOut"
  StrCmp $R0 "" friday_leg_end
  StrCpy $FridayNormIn "$FridayLegacyLoc"
  Call FridayNormalizeSpelling
  ${If} $FridayNormOut != "$R0\${FRIDAY_APP_DIR}"
    Goto friday_leg_end
  ${EndIf}
  ReadRegStr $FridayNormIn HKCU "Software\FRIDAY" "WorkspacePath"
  Call FridayNormalizeSpelling
  ${If} $FridayNormOut != "$R0"
    Goto friday_leg_end
  ${EndIf}
  ${IfNot} ${FileExists} "$FridayRoot\${FRIDAY_APP_DIR}\FRIDAY.exe"
    Goto friday_leg_end
  ${EndIf}
  ; The registered uninstaller is the quoted path at the start of UninstallString: a file inside <root>\App.
  StrCpy $R1 "$FridayLegacyUn" 1
  ${If} $R1 != "$\""
    Goto friday_leg_end
  ${EndIf}
  StrCpy $R3 "1"
  friday_leg_quote:
    StrCpy $R1 "$FridayLegacyUn" 1 $R3
    StrCmp $R1 "" friday_leg_end
    StrCmp $R1 "$\"" friday_leg_quoted
    IntOp $R3 $R3 + 1
    Goto friday_leg_quote
  friday_leg_quoted:
  IntOp $R3 $R3 - 1
  StrCpy $R1 "$FridayLegacyUn" $R3 1
  ${IfNot} ${FileExists} "$R1"
    Goto friday_leg_end
  ${EndIf}
  StrCpy $FridayNormIn "$R1"
  Call FridayNormalizeSpelling
  StrLen $R3 "$R0\${FRIDAY_APP_DIR}\"
  StrCpy $R1 "$FridayNormOut" $R3
  ${If} $R1 != "$R0\${FRIDAY_APP_DIR}\"
    Goto friday_leg_end
  ${EndIf}
  ; The root itself is no link (FILE_ATTRIBUTE_REPARSE_POINT, 1024).
  StrCpy $R2 "-1"
  System::Call 'Kernel32::GetFileAttributesW(w "$FridayRoot")i .R2'
  ${If} $R2 == "-1"
    Goto friday_leg_end
  ${EndIf}
  IntOp $R2 $R2 & 1024
  ${If} $R2 != 0
    Goto friday_leg_end
  ${EndIf}
  ; Every entry at the top of the root must be FRIDAY's own: the first stranger ends the scan.
  FindFirst $R2 $R1 "$FridayRoot\*.*"
  StrCmp $R2 "" friday_leg_end
  friday_leg_next:
    StrCmp $R1 "" friday_leg_scanned
    StrCmp $R1 "." friday_leg_step
    StrCmp $R1 ".." friday_leg_step
    StrCpy $R4 ""
    !insertmacro FridayLegacyDir "App"
    !insertmacro FridayLegacyDir "TestApp"
    !insertmacro FridayLegacyDir "profiles"
    !insertmacro FridayLegacyDir "conversations"
    !insertmacro FridayLegacyDir "brain-data"
    !insertmacro FridayLegacyDir "backup"
    !insertmacro FridayLegacyDir "core"
    !insertmacro FridayLegacyDir "frontend"
    !insertmacro FridayLegacyDir "backend"
    !insertmacro FridayLegacyDir "ai"
    !insertmacro FridayLegacyDir "models"
    !insertmacro FridayLegacyDir "providers"
    !insertmacro FridayLegacyDir "agents"
    !insertmacro FridayLegacyDir "skills"
    !insertmacro FridayLegacyDir "plugins"
    !insertmacro FridayLegacyDir "modules"
    !insertmacro FridayLegacyDir "workflows"
    !insertmacro FridayLegacyDir "tools"
    !insertmacro FridayLegacyDir "memory"
    !insertmacro FridayLegacyDir "knowledge"
    !insertmacro FridayLegacyDir "glossary"
    !insertmacro FridayLegacyDir "Restored"
    !insertmacro FridayLegacyDir ".friday-trash"
    !insertmacro FridayLegacyDir "library"
    !insertmacro FridayLegacyDir "database"
    !insertmacro FridayLegacyDir "data"
    !insertmacro FridayLegacyDir "state"
    !insertmacro FridayLegacyDir "preferences"
    !insertmacro FridayLegacyDir "tasks"
    !insertmacro FridayLegacyDir "voices"
    !insertmacro FridayLegacyDir "browser"
    !insertmacro FridayLegacyDir "sandbox"
    !insertmacro FridayLegacyDir "workspace"
    !insertmacro FridayLegacyDir "projects"
    !insertmacro FridayLegacyDir "downloads"
    !insertmacro FridayLegacyDir "installer"
    !insertmacro FridayLegacyDir "updates"
    !insertmacro FridayLegacyDir "runtime"
    !insertmacro FridayLegacyDir "logs"
    !insertmacro FridayLegacyDir "cache"
    !insertmacro FridayLegacyDir "temporary"
    !insertmacro FridayLegacyDir "testing"
    !insertmacro FridayLegacyDir "experimental"
    !insertmacro FridayLegacyDir "backups"
    !insertmacro FridayLegacyDir "assets"
    !insertmacro FridayLegacyDir "config"
    !insertmacro FridayLegacyDir "security"
    !insertmacro FridayLegacyDir "docs"
    !insertmacro FridayLegacyDir "debug"
    !insertmacro FridayLegacyDir "resources"
    !insertmacro FridayLegacyDir "system"
    !insertmacro FridayLegacyDir "engines"
    !insertmacro FridayLegacyDir "training"
    !insertmacro FridayLegacyFile "root.json"
    !insertmacro FridayLegacyFile "permissions.json"
    !insertmacro FridayLegacyFile "registry.json"
    !insertmacro FridayLegacyFile "integrity.json"
    !insertmacro FridayLegacyFile "boot.json"
    !insertmacro FridayLegacyFile "inventory.json"
    !insertmacro FridayLegacyFile "workspace.json"
    !insertmacro FridayLegacyFile "version.json"
    !insertmacro FridayLegacyFile "manifest.json"
    !insertmacro FridayLegacyFile "friday.json"
    !insertmacro FridayLegacyFile "storage.json"
    !insertmacro FridayLegacyFile "transfers.json"
    !insertmacro FridayLegacyFile ".friday-boot-probe"
    !insertmacro FridayLegacyFile "workspace.json.bak"
    !insertmacro FridayLegacyFile "README.md"
    !insertmacro FridayLegacyFile "CHANGELOG.md"
    !insertmacro FridayLegacyFile ".gitignore"
    StrCmp $R4 "" friday_leg_fail
    StrCpy $R5 "-1"
    System::Call 'Kernel32::GetFileAttributesW(w "$FridayRoot\$R1")i .R5'
    StrCmp $R5 "-1" friday_leg_fail
    IntOp $R6 $R5 & 1024
    ${If} $R6 != 0
      Goto friday_leg_fail
    ${EndIf}
    IntOp $R6 $R5 & 16
    ${If} $R4 == "dir"
    ${AndIf} $R6 == 0
      Goto friday_leg_fail
    ${EndIf}
    ${If} $R4 == "file"
    ${AndIf} $R6 != 0
      Goto friday_leg_fail
    ${EndIf}
    friday_leg_step:
    FindNext $R2 $R1
    Goto friday_leg_next
  friday_leg_fail:
    FindClose $R2
    Goto friday_leg_end
  friday_leg_scanned:
    FindClose $R2
    StrCpy $FridayLegacyOk "1"
  friday_leg_end:
  Pop $R6
  Pop $R5
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; Who made the folder decides what an uninstall may delete, and the rule is short. A folder is FRIDAY's OWN ($FridayRootOwned
; "1"; customInstall writes HKCU\Software\FRIDAY\OwnedRoot, a registry value, so no file lands in the owner's Git checkout or
; Downloads) in exactly two cases: (a) it did not exist, or was empty, when Setup looked; (b) OwnedRoot already names it (one
; trailing backslash and the case aside) and either the program is still in it (<root>\App\FRIDAY.exe, TestApp for FRIDAY
; Test) or, as a keep-uninstall leaves it, WorkspacePath still names it and its creation time still equals the
; OwnedRootStamp written with the mark (no stamp, or another time: adopted). A folder that is a link (a junction or a
; symbolic link) is never owned. Everything else is ADOPTED ($FridayRootOwned
; "0"), however much it looks like a FRIDAY folder: a folder with a config, models or runtime folder in it, a folder with an
; App\FRIDAY.exe and no mark, a folder whose old mark now sits on foreign files. The wizard asks once (a Yes adopts, a No
; keeps the owner on the page; a folder that holds FRIDAY's own program is asked about as a FRIDAY install, any other as
; a folder with other files); a silent Setup adopts without asking (the folder checks of FridayValidateRoot still apply). An
; adopted folder is written down as AdoptedRoot, with the data folders it already had, and "Delete all FRIDAY data" then
; removes only FRIDAY's own data folders that were not there before, never the folder itself.
; Out: $FridayRootOwned "1" or "0", or "refused" when the owner said No in the wizard. It creates nothing.
Function FridayRootOwnership
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  StrCpy $FridayRootOwned "0"
  StrCpy $FridayRootPre ""
  ReadRegStr $R0 HKCU "Software\FRIDAY" "AdoptedRoot"
  ReadRegStr $R1 HKCU "Software\FRIDAY" "OwnedRoot"
  ReadRegStr $R3 HKCU "Software\FRIDAY" "WorkspacePath"
  StrCpy $R2 "$R1" 1 -1
  ${If} $R2 == "\"
    StrCpy $R1 "$R1" -1
  ${EndIf}
  StrCpy $R2 "$R3" 1 -1
  ${If} $R2 == "\"
    StrCpy $R3 "$R3" -1
  ${EndIf}
  Call FridayRootIsEmpty
  ${If} $FridayRootEmpty == "1"
    StrCpy $FridayRootOwned "1"
  ${Else}
    ${If} $R1 == "$FridayRoot"
      ${If} ${FileExists} "$FridayRoot\App\FRIDAY.exe"
      ${OrIf} ${FileExists} "$FridayRoot\TestApp\FRIDAY.exe"
        StrCpy $FridayRootOwned "1"
      ${EndIf}
      ; No program in it (a keep-uninstall): the pointer must still name it AND the folder must be the one Setup marked,
      ; by its creation time. A folder deleted by hand and made again with the owner's files is a new folder: adopted.
      ${If} $FridayRootOwned != "1"
      ${AndIf} $R3 == "$FridayRoot"
        ReadRegStr $R2 HKCU "Software\FRIDAY" "OwnedRootStamp"
        StrCpy $FridayRootStamp "$FridayRoot"
        Call FridayFolderStamp
        ${If} $R2 != ""
        ${AndIf} $R2 == "$FridayRootStamp"
          StrCpy $FridayRootOwned "1"
        ${EndIf}
      ${EndIf}
      ; A Setup that was cut off before it finished (no program yet, no pointer) left its PROVISIONAL mark: the folder is the
      ; one that Setup made, by its creation stamp, so the next Setup takes it as its own and finishes it. A folder deleted by
      ; hand and made again (another stamp), or a mark with no stamp, is not recognised: adopted, as before.
      ${If} $FridayRootOwned != "1"
        ReadRegStr $R2 HKCU "Software\FRIDAY" "OwnedRootPending"
        ${If} $R2 == "1"
          ReadRegStr $R2 HKCU "Software\FRIDAY" "OwnedRootStamp"
          StrCpy $FridayRootStamp "$FridayRoot"
          Call FridayFolderStamp
          ${If} $R2 != ""
          ${AndIf} $R2 == "$FridayRootStamp"
            StrCpy $FridayRootOwned "1"
          ${EndIf}
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ; FILE_ATTRIBUTE_REPARSE_POINT (1024): a link is never FRIDAY's own, so Delete all never erases through it.
  StrCpy $R2 "-1"
  System::Call 'Kernel32::GetFileAttributesW(w "$FridayRoot")i .R2'
  ${If} $R2 != "-1"
    IntOp $R2 $R2 & 1024
    ${If} $R2 != 0
      StrCpy $FridayRootOwned "0"
    ${EndIf}
  ${EndIf}
  ${If} $FridayRootOwned != "1"
    Call FridayRootPreexisting
    ; A folder an old Setup left with no mark at all (AdoptedRoot and OwnedRoot both absent) that FridayLegacyRoot proves is the
    ; FRIDAY the old Setup installed: its data folders were FRIDAY's, so none is recorded as the owner's.
    ${If} $R0 == ""
    ${AndIf} $R1 == ""
      Call FridayLegacyRoot
      ${If} $FridayLegacyOk == "1"
        StrCpy $FridayRootPre ","
      ${EndIf}
    ${EndIf}
    ${IfNot} ${Silent}
    ${AndIf} $R0 != "$FridayRoot"
      StrCpy $R4 "This folder already holds other files:$\r$\n$FridayRoot$\r$\n$\r$\nFRIDAY would install its program into $FridayRoot\${FRIDAY_APP_DIR} and put its data folders beside your files. Your other files are never deleted by FRIDAY, and Delete all FRIDAY data removes only FRIDAY's own data folders that were not there before (memory, conversations, brain-data, database, security, voices, models, runtime) from it.$\r$\n$\r$\nUse this folder anyway? Choose No to pick a new or empty folder, such as D:\FRIDAY."
      ; The owner's own FRIDAY, run by hand with no mark: the question is about his install, not about foreign files.
      ${If} ${FileExists} "$FridayRoot\App\FRIDAY.exe"
      ${OrIf} ${FileExists} "$FridayRoot\TestApp\FRIDAY.exe"
        StrCpy $R4 "This folder already holds a FRIDAY install:$\r$\n$FridayRoot$\r$\n$\r$\nSetup replaces only the program in $FridayRoot\${FRIDAY_APP_DIR}. Your files and the data beside it stay, and Delete all FRIDAY data removes only FRIDAY's own data folders that were not there before.$\r$\n$\r$\nKeep using it? Choose No to pick a new or empty folder, such as D:\FRIDAY."
      ${EndIf}
      ${If} ${Cmd} `MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "$R4" /SD IDNO IDYES`
        StrCpy $FridayRootOwned "0"
      ${Else}
        StrCpy $FridayRootOwned "refused"
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; Rejects roots that would need UAC for ordinary file writes. FRIDAY's own
; self-repair and self-development rewrite files under the root while running
; asInvoker, so the whole root must be writable without an elevation prompt.
!macro FridayRejectProtected Protected Label
  StrLen $1 "${Protected}"
  StrCpy $2 "$FridayRoot" $1
  ; Only the folder itself or something inside it (the next character is a backslash or the end): "D:\Windows-backup"
  ; is not inside "D:\Windows".
  StrCpy $3 "$FridayRoot" 1 $1
  ; An empty name (Windows gave no such folder) is no evidence: nothing is compared.
  StrCpy $4 "0"
  ${If} $1 > 0
  ${AndIf} $2 == "${Protected}"
    ${If} $3 == "\"
    ${OrIf} $3 == ""
      StrCpy $4 "1"
    ${EndIf}
  ${EndIf}
  ${If} $4 == "1"
    MessageBox MB_ICONSTOP "FRIDAY cannot live inside ${Label}.$\r$\nThat location needs administrator rights for every write, which blocks FRIDAY's self-repair.$\r$\nChoose a normal folder, for example $PROFILE\${FRIDAY_DEFAULT_ROOT_NAME} or D:\FRIDAY." /SD IDOK
    StrCpy $FridayRefuseWhy "root-validation: inside ${Label} (${Protected}): $FridayRoot"
    !insertmacro FridayRootRefuse
  ${EndIf}
!macroend

; A folder that OneDrive keeps in sync (the profile's OneDrive folder, or the one Windows names in %OneDrive%,
; %OneDriveCommercial% or %OneDriveConsumer%, which can sit on another drive) is allowed but slow and fragile: FRIDAY writes a database, a Python environment
; of tens of thousands of small files and multi-gigabyte models there, and the sync client locks and re-uploads them.
; Ask once, with "No" as the default, so the owner picks a plain local folder unless they mean it.
!macro FridayWarnSynced Prefix Label
  StrLen $1 "${Prefix}"
  ${If} $FridayRootSynced != "1"
  ${AndIf} $1 > 0
    StrCpy $2 "$FridayRoot" $1
  ${Else}
    StrCpy $2 ""
  ${EndIf}
  StrCpy $3 "$FridayRoot" 1 $1
  StrCpy $4 "0"
  ${If} $2 != ""
  ${AndIf} $2 == "${Prefix}"
    ${If} $3 == "\"
    ${OrIf} $3 == ""
      StrCpy $4 "1"
    ${EndIf}
  ${EndIf}
  ${If} $4 == "1"
    StrCpy $FridayRootSynced "1"
    MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "This folder is inside ${Label}, which keeps it in sync.$\r$\nFRIDAY writes a database, thousands of small files and multi-gigabyte models there; syncing makes it slow and can lock files.$\r$\n$\r$\nUse it anyway? Choose No to pick a plain local folder such as $PROFILE\${FRIDAY_DEFAULT_ROOT_NAME} or D:\FRIDAY." IDYES +2
    Abort
  ${EndIf}
!macroend

; The same warning for the OneDrive folder an environment variable names (asked once, however many names point to it).
!macro FridayWarnSyncedEnv EnvName
  ReadEnvStr $0 "${EnvName}"
  !insertmacro FridayWarnSynced "$0" "OneDrive"
!macroend

Function FridayRootPageLeave
  ${NSD_GetText} $FridayRootText $FridayRoot
  ${If} $FridayRoot == ""
    MessageBox MB_ICONSTOP "Please choose a folder for FRIDAY."
    Abort
  ${EndIf}

  ; "D:\FRIDAY\" and "D:\FRIDAY" are the same folder: keep one spelling, so the pointer, the program folder and the
  ; uninstaller all agree. A whole drive ("D:\") is refused: Delete all would then empty it.
  StrCpy $0 "$FridayRoot" 1 -1
  StrLen $1 "$FridayRoot"
  ${If} $0 == "\"
  ${AndIf} $1 > 3
    StrCpy $FridayRoot "$FridayRoot" -1
  ${EndIf}
  StrLen $1 "$FridayRoot"
  ${If} $1 < 4
    MessageBox MB_ICONSTOP "FRIDAY needs a folder of its own, not a whole drive.$\r$\nChoose a folder such as D:\FRIDAY."
    Abort
  ${EndIf}

  !insertmacro FridayRejectProtected "$PROGRAMFILES" "Program Files"
  !insertmacro FridayRejectProtected "$PROGRAMFILES64" "Program Files"
  !insertmacro FridayRejectProtected "$WINDIR" "the Windows folder"
  StrCpy $FridayRootSynced "0"
  !insertmacro FridayWarnSynced "$PROFILE\OneDrive" "OneDrive"
  !insertmacro FridayWarnSyncedEnv "OneDrive"
  !insertmacro FridayWarnSyncedEnv "OneDriveCommercial"
  !insertmacro FridayWarnSyncedEnv "OneDriveConsumer"

  ; Picking the program folder of an existing installation means the root is
  ; its parent — never install FRIDAY into <root>\App\App. Plain string work
  ; only, so this behaves identically in the installer and uninstaller passes.
  StrCpy $0 "$FridayRoot" "" ${FRIDAY_APP_TAIL}
  ${If} $0 == "\${FRIDAY_APP_DIR}"
  ${AndIf} ${FileExists} "$FridayRoot\FRIDAY.exe"
    StrCpy $FridayRoot "$FridayRoot" ${FRIDAY_APP_TAIL}
  ${EndIf}
  ; The same for a folder typed anywhere inside a program folder (<root>\App\resources): the root is the folder that holds
  ; the program, never <root>\App\resources\App.
  Call FridayRootOutOfProgram


  ; Never create FRIDAY\FRIDAY: if the chosen folder already contains a FRIDAY
  ; root, use that one instead of appending another FRIDAY segment.
  ${GetFileName} "$FridayRoot" $0
  ${If} $0 != "FRIDAY"
  ${AndIf} ${FileExists} "$FridayRoot\FRIDAY\*.*"
    StrCpy $FridayRoot "$FridayRoot\FRIDAY"
  ${EndIf}

  ; The same check a silent Setup makes, on the folder as it now stands, and the question of who made it. Nothing is
  ; created yet: the folder is made by customInstall, once the owner has pressed Install and the files are really being
  ; installed. The registry pointer is written there too: writing it here moved an already installed FRIDAY onto the new
  ; (empty) folder when the owner pressed Cancel on the next page, because the app reads that pointer first.
  !insertmacro FridayRootGate
  StrCpy $INSTDIR "$FridayRoot\${FRIDAY_APP_DIR}"
FunctionEnd



; Python discovery and provisioning live in installer/build/install-python.ps1,
; driven by installer/build/repair-runtime.ps1 below. It is the single canonical
; implementation: it reuses any installed CPython that meets the 3.12.10 floor
; (3.13 / 3.14 / newer pass) and only then downloads an official installer.
; No duplicate discovery is kept here: unreferenced NSIS functions raise
; warning 6010, which the uninstaller pass treats as a fatal build error.





; The folders of the FRIDAY folder, made by Setup and by every update (a new version may bring a new one), so what goes where is
; there from the start: the top folders of foldersToMake() in electron/friday-contract.cjs, held equal by
; core/__tests__/uninstall-contract.test.ts. FRIDAY makes the folders inside them at her first start. An existing folder is never
; touched. Always last in customInstall: what the folder already held was recorded before.
!macro FridayMakeFolders
  !insertmacro FridayMakeFolder ".friday-trash"
  !insertmacro FridayMakeFolder "assets"
  !insertmacro FridayMakeFolder "backup"
  !insertmacro FridayMakeFolder "backups"
  !insertmacro FridayMakeFolder "brain-data"
  !insertmacro FridayMakeFolder "browser"
  !insertmacro FridayMakeFolder "cache"
  !insertmacro FridayMakeFolder "config"
  !insertmacro FridayMakeFolder "data"
  !insertmacro FridayMakeFolder "database"
  !insertmacro FridayMakeFolder "debug"
  !insertmacro FridayMakeFolder "downloads"
  !insertmacro FridayMakeFolder "glossary"
  !insertmacro FridayMakeFolder "library"
  !insertmacro FridayMakeFolder "logs"
  !insertmacro FridayMakeFolder "memory"
  !insertmacro FridayMakeFolder "models"
  !insertmacro FridayMakeFolder "preferences"
  !insertmacro FridayMakeFolder "profiles"
  !insertmacro FridayMakeFolder "projects"
  !insertmacro FridayMakeFolder "Restored"
  !insertmacro FridayMakeFolder "runtime"
  !insertmacro FridayMakeFolder "sandbox"
  !insertmacro FridayMakeFolder "security"
  !insertmacro FridayMakeFolder "state"
  !insertmacro FridayMakeFolder "system"
  !insertmacro FridayMakeFolder "temporary"
  !insertmacro FridayMakeFolder "training"
  !insertmacro FridayMakeFolder "updates"
  !insertmacro FridayMakeFolder "voices"
  !insertmacro FridayMakeFolder "workspace"
!macroend

!macro FridayMakeFolder Name
  CreateDirectory "$FridayRoot\${Name}"
!macroend

!macro customInstall
  ; The user's own folders, whatever mode the stock installer left the shell context in.
  SetShellVarContext current
  ; The app reads this at first run to locate the ONE root. $INSTDIR is always
  ; "<root>\App", so the program folder is a sibling of the data folders.
  ${If} $FridayRoot == ""
    StrCpy $0 "$INSTDIR" "" ${FRIDAY_APP_TAIL}
    ${If} $0 == "\${FRIDAY_APP_DIR}"
      StrCpy $FridayRoot "$INSTDIR" ${FRIDAY_APP_TAIL}
    ${Else}
      StrCpy $FridayRoot "$INSTDIR"
    ${EndIf}
  ${EndIf}
  ; THE NEW PROGRAM MUST BE WHOLE before anything else is written. electron-builder's unpack ends without an error when a
  ; locked file made its last-resort copy skip files (a silent Setup answers its Retry question itself), so the program
  ; folder is checked: FRIDAY.exe and its application archive must be there. When they are not, the safety copy of the old
  ; program is put back (FridayAppAside made it), FRIDAY Test's profile and runtime that were set aside come back, and Setup
  ; ends with exit code 3 and nothing else changed. When they are, "App.previous.extracted" records it, so a Setup that is cut
  ; off later never puts the old program over the new one.
  ${If} ${FileExists} "$FridayRoot\backup\${FRIDAY_APP_DIR}.previous\FRIDAY.exe"
    ${IfNot} ${FileExists} "$INSTDIR\FRIDAY.exe"
    ${OrIfNot} ${FileExists} "$INSTDIR\resources\app.asar"
      ${If} "${PRODUCT_NAME}" == "FRIDAY Test"
        Call FridayTestProfileBack
        StrCpy $FridayTestRuntimeMode "back"
        Call FridayTestRuntimeDone
      ${EndIf}
      StrCpy $FridayAppRoot "$FridayRoot"
      Call FridayAppSettle
      !insertmacro FridaySetupNote "unpack-incomplete: the new program is not whole; the previous program was put back"
      MessageBox MB_ICONSTOP "The new ${PRODUCT_NAME} program files could not be written completely (a file was locked or the drive is full).$\r$\nThe previous program was put back and your data was not touched.$\r$\nClose the programs that use the FRIDAY folder, then run Setup again." /SD IDOK
      SetErrorLevel 3
      Abort
    ${EndIf}
    ClearErrors
    FileOpen $R8 "$FridayRoot\backup\${FRIDAY_APP_DIR}.previous.extracted" w
    ${IfNot} ${Errors}
      FileClose $R8
    ${EndIf}
    ClearErrors
  ${EndIf}
  ; FRIDAY Test's profile, set aside before the old uninstaller ran (FridayTestProfileAside), goes back first.
  ${If} "${PRODUCT_NAME}" == "FRIDAY Test"
    Call FridayTestProfileBack
    ; The old runtime set aside for the old uninstaller is not needed any more: the runtime is made again below.
    StrCpy $FridayTestRuntimeMode "drop"
    Call FridayTestRuntimeDone
  ${EndIf}

  ; The root's ownership marks, written for good (the provisional mark of customCheckAppRunning is cleared): a folder that was
  ; new or empty (FridayRootOwnership) is FRIDAY's own and is marked OwnedRoot, so "Delete all FRIDAY data" removes FRIDAY's own
  ; data folders and program from it by name (never an unknown file or folder); any other folder is adopted: it is written
  ; down as AdoptedRoot, with the data folders it already had, and a stale OwnedRoot goes, so an old mark never survives a
  ; re-adoption. The marks belong to the official FRIDAY (FridayWriteOwnMarks): FRIDAY Test shares the folder but never writes,
  ; moves or removes them.
  CreateDirectory "$FridayRoot"
  StrCpy $FridayMarkPending ""
  Call FridayWriteOwnMarks

  ; FRIDAY Test never rewrites the pointer an installed FRIDAY uses (the folder checks already refused another folder).
  StrCpy $FridayProdRoot ""
  ${If} "${PRODUCT_NAME}" == "FRIDAY Test"
    Call FridayProductionRoot
  ${EndIf}
  ReadRegStr $0 HKCU "Software\FRIDAY" "WorkspacePath"
  ${If} $FridayProdRoot != ""
  ${AndIf} $0 != ""
  ${AndIf} $0 != $FridayRoot
    DetailPrint "FRIDAY is installed and uses:"
    DetailPrint "  $0"
    DetailPrint "FRIDAY Test leaves that pointer as it is."
  ${Else}
    WriteRegStr HKCU "Software\FRIDAY" "WorkspacePath" "$FridayRoot"
  ${EndIf}
  ; The newest version of this product that wrote the folder's data. It stays through a keep-uninstall (and a Delete all
  ; that keeps anything), so an older Setup run by hand later still asks; an allowed downgrade keeps the newer value.
  ReadRegStr $FridayVerIn HKCU "Software\FRIDAY" "${FRIDAY_DATA_VERSION}"
  Call FridayInstalledIsNewer
  ${If} $FridayVerHit != "1"
    WriteRegStr HKCU "Software\FRIDAY" "${FRIDAY_DATA_VERSION}" "${FRIDAY_DISPLAY_VERSION}"
  ${EndIf}
  ${If} "${PRODUCT_NAME}" == "FRIDAY Test"
    WriteRegStr HKCU "Software\FRIDAY Test" "InstallPath" "$INSTDIR"
  ${Else}
    WriteRegStr HKCU "Software\FRIDAY" "InstallPath" "$INSTDIR"
  ${EndIf}
  ; The folder Setup was started from ($EXEDIR). A CMD build leaves the installer, the portable EXE and its packs side
  ; by side, so the app looks here for assets it can use before it downloads them from the repository release. It is
  ; only a place to look: nothing reads it to delete, move or write anything. An update started by the app runs Setup
  ; from the updater's own download folder; that does not replace the folder the owner's Setup came from.
  ${IfNot} ${isUpdated}
    ${If} "${PRODUCT_NAME}" == "FRIDAY Test"
      WriteRegStr HKCU "Software\FRIDAY Test" "InstallSourceDir" "$EXEDIR"
    ${Else}
      WriteRegStr HKCU "Software\FRIDAY" "InstallSourceDir" "$EXEDIR"
    ${EndIf}
  ${EndIf}
  ; A move note of an earlier stopped uninstall is history only once the folder it names holds no data any more: it is
  ; kept while that folder still exists (Setup & Doctor reads it), and a FRIDAY Test installation never drops it, because
  ; the note belongs to the FRIDAY folder's own key.
  ${If} "${PRODUCT_NAME}" != "FRIDAY Test"
    ReadRegStr $0 HKCU "Software\FRIDAY" "DataMoveFrom"
    ${If} $0 != ""
    ${AndIf} ${FileExists} "$0\*.*"
      DetailPrint "The move note stays: this folder still holds FRIDAY data:"
      DetailPrint "  $0"
    ${Else}
      DeleteRegValue HKCU "Software\FRIDAY" "DataMoveNote"
      DeleteRegValue HKCU "Software\FRIDAY" "DataMoveFrom"
    ${EndIf}
  ${EndIf}


  ; The installed EXE prefers its own isolated Python environment, created by
  ; the repair helper at "$INSTDIR\runtime\.venv" and removed on uninstall.

  ;
  ; Version policy: the project minimum is a FLOOR. Any already installed stable
  ; Python that satisfies it (3.12.10, 3.13.x, 3.14.x, newer) is detected and
  ; reused as-is. Nothing is downloaded or installed in that case.
  ;
  ; IMPORTANT: nothing in this block may abort Setup. A missing or partial
  ; Python runtime is repaired by FRIDAY itself on first run (Setup & Doctor),
  ; so the application, its shortcuts and its uninstaller are ALWAYS registered.
  ; Aborting here used to leave a half-installed FRIDAY that could not be
  ; uninstalled from Apps & Features.
  ; Re-running Setup is Repair mode. The helper verifies every runtime layer
  ; (interpreter, venv, pip, requirements, imports and SQLite), reuses healthy
  ; components and rebuilds only the damaged isolated environment. PowerShell's
  ; argument binding avoids the nested cmd.exe quoting that broke paths with
  ; spaces in previous installers.
  DetailPrint "Verifying and repairing FRIDAY's installed runtime..."
  Delete "$TEMP\friday-runtime-status.txt"
  IfFileExists "$INSTDIR\resources\installer\build\repair-runtime.ps1" 0 runtime_helper_missing
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\installer\build\repair-runtime.ps1" -InstallDir "$INSTDIR" -StatusFile "$TEMP\friday-runtime-status.txt"'
  Pop $0
  ; The reason repair-runtime.ps1 wrote (its first line) goes to the durable install log with the exit code.
  StrCpy $FridayNote "runtime repair exit code $0"
  ClearErrors
  Push $R8
  Push $R9
  FileOpen $R8 "$TEMP\friday-runtime-status.txt" r
  ${IfNot} ${Errors}
    FileRead $R8 $R9
    FileClose $R8
    StrCpy $R8 "$R9" 1 -1
    ${If} $R8 == "$\n"
      StrCpy $R9 "$R9" -1
    ${EndIf}
    StrCpy $R8 "$R9" 1 -1
    ${If} $R8 == "$\r"
      StrCpy $R9 "$R9" -1
    ${EndIf}
    ${If} $R9 != ""
      StrCpy $FridayNote "$FridayNote: $R9"
    ${EndIf}
  ${EndIf}
  ClearErrors
  Pop $R9
  Pop $R8
  Call FridayInstallLog
  ${If} $0 == 0
    ${If} "${PRODUCT_NAME}" == "FRIDAY Test"
      DeleteRegValue HKCU "Software\FRIDAY Test" "PythonSetupPending"
      WriteRegStr HKCU "Software\FRIDAY Test" "LastInstallMode" "installed-or-repaired"
    ${Else}
      DeleteRegValue HKCU "Software\FRIDAY" "PythonSetupPending"
      WriteRegStr HKCU "Software\FRIDAY" "LastInstallMode" "installed-or-repaired"
    ${EndIf}
    Goto runtime_done
  ${EndIf}
  StrCpy $R5 "runtime-repair-$0"
  Goto runtime_pending

  runtime_helper_missing:
  StrCpy $R5 "runtime-helper-missing"
  StrCpy $FridayNote "runtime-helper-missing: repair-runtime.ps1 is not in the program folder"
  Call FridayInstallLog

  runtime_pending:
  ${If} $R5 != ""
    ; Recorded for Setup & Doctor, which repairs the runtime inside the app.
    ${If} "${PRODUCT_NAME}" == "FRIDAY Test"
      WriteRegStr HKCU "Software\FRIDAY Test" "PythonSetupPending" "$R5"
    ${Else}
      WriteRegStr HKCU "Software\FRIDAY" "PythonSetupPending" "$R5"
    ${EndIf}
    DetailPrint "Runtime repair is pending ($R5)."
    DetailPrint "FRIDAY installation will still complete."
  ${EndIf}
  runtime_done:
  !ifdef UNINSTALL_REGISTRY_KEY
    WriteRegStr SHELL_CONTEXT "${UNINSTALL_REGISTRY_KEY}" "DisplayVersion" "${FRIDAY_DISPLAY_VERSION}"
  !else
    !error "electron-builder no longer defines UNINSTALL_REGISTRY_KEY: customInstall writes FRIDAY's version there"
  !endif
  ; The update is done: the safety copy of the old program is not needed any more.
  RMDir /r "$FridayRoot\backup\${FRIDAY_APP_DIR}.previous"
  Delete "$FridayRoot\backup\${FRIDAY_APP_DIR}.previous.extracted"
  ; The safety-copy folder itself goes when nothing else is in it (RMDir without /r): FRIDAY's own backups stay.
  RMDir "$FridayRoot\backup"
  ; The Start-menu route to the uninstaller, next to FRIDAY's own shortcut: "Uninstall <name>" opens the real uninstaller (its
  ; page asks keep or delete). electron-builder makes only the app shortcuts and the Apps & Features entry. The uninstaller
  ; removes this link again (customUnInstall).
  CreateDirectory "$SMPROGRAMS\${MENU_FILENAME}"
  CreateShortCut "$SMPROGRAMS\${MENU_FILENAME}\Uninstall ${PRODUCT_NAME}.lnk" "$INSTDIR\${UNINSTALL_FILENAME}" "" "$INSTDIR\${UNINSTALL_FILENAME}" 0
  ${If} "${PRODUCT_NAME}" != "FRIDAY Test"
    !insertmacro FridayMakeFolders
  ${EndIf}
!macroend

!endif

; FRIDAY is a per-user product (defined for both passes: the uninstaller's own mode page asks the same question): HKCU values, the user's own shell folders and a folder that user can write. Without this,
; electron-builder offers "Anyone who uses this computer", and choosing it re-runs Setup elevated as another administrator,
; whose HKCU and shell folders are not the owner's. Forcing the current user removes that page and that elevation.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

; Uninstall data contract — the ONLY two outcomes:
;
;   keep   (default, checkbox unticked): the application, its caches and its
;          registry values are removed. The FRIDAY data folder, the
;          WorkspacePath pointer, the ownership marks and the data version
;          survive completely untouched.
;
;   delete (checkbox ticked + a second YES/NO warning): everything "keep"
;          removes PLUS, for a folder this uninstaller owns (Setup made it, and
;          its OwnedRoot mark, the pointer and this program folder agree, none of
;          them through a link; or a folder it adopted and can prove), every file and
;          folder of FRIDAY's in it, the folder itself, and every other trace FRIDAY
;          left on this PC. Files and folders no class of the contract knows are named
;          and go only after a yes of their own; without it they stay, with the folder.
;          From any other folder only FRIDAY's own
;          data folders that Setup's adoption record shows were not there before
;          are removed; what stays is named to the owner, and the pointer and the
;          app's user data stay with it, so no data is ever orphaned.
;
; The decision and the data root live in dedicated variables. They used to live
; in the $R6/$R7 scratch registers, which electron-builder's own uninstaller
; code reuses between the welcome page and customUnInstall — that is how a
; "keep" uninstall could still end up deleting data, and how a "delete"
; uninstall could end up finding an empty root and leaving everything behind.
; Declared ONLY in the uninstaller pass. electron-builder compiles this script
; twice and inserts the un. macros below in the uninstaller pass only, so in the
; installer pass these variables would be declared and never referenced — NSIS
; warning 6001 ("Variable ... not referenced or never set, wasting memory"),
; which electron-builder treats as a fatal error and which stopped the NSIS
; installer from being produced at all.
!ifdef BUILD_UNINSTALLER
Var FridayUnMode
Var FridayUnRoot
; The folders the detached sweeper may delete besides the program folder: the root only for a Delete all that owns it, "" otherwise.
Var FridayUnSweep
; The owned root the sweeper removes only when it is empty (kept for a root that still holds FRIDAY Test).
Var FridayUnSweepEmpty
; "1" when Delete all removed the WHOLE owned root (RMDir /r): FRIDAY made the folder and the owner confirmed that the folder
; and everything in it goes. "0" for the named erase (FRIDAY Test is in the folder) and for every other folder.
Var FridayUnWhole
; "1" when the FRIDAY folder is a checkout of FRIDAY's own source (it holds scripts\build-windows.cmd) (setup and build:win use the folder they run in
; as the FRIDAY folder), which a "Delete all FRIDAY data" uninstall must not wipe: it holds the owner's code.
Var FridayUnSource
; "1" only when the owner, on the uninstall page and after the second confirmation, chose to remove the source checkout
; together with FRIDAY's data ("complete removal"). Anything else (unset, "0", a silent uninstall) protects the checkout.
Var FridayUnWipeSource
; The path handed to un.FridayNormalizePath and the answer it gives back (a dedicated variable: the $R registers are
; scratch that electron-builder's own uninstaller code reuses, so customUnInstall never names one).
Var FridayUnPath
; The text un.FridayDetailWrap prints (the install-files list cannot wrap a line, so a long fact is cut into short ones).
Var FridayUnWrap
; "1" when the FRIDAY folder is the one HKCU\Software\FRIDAY\OwnedRoot names, the mark Setup writes for a folder it made or
; found to be FRIDAY's own: only then may "Delete all FRIDAY data" remove the whole folder. "0" otherwise: only FRIDAY's own
; data folders go.
Var FridayUnOwned
; Ownership by proof (out of un.FridayRefuseUnsafeRoot): "1" when the folder is not marked OwnedRoot but is provably FRIDAY's
; install folder (the folder, HKCU WorkspacePath, and the parent of this program folder are one plain folder, FRIDAY's
; program is in it, and Setup's own record AdoptedRoot or OwnedRoot names it). Setup and the build put files of their own in
; the folder first, so it is never "empty" and never marked: the whole folder may still go, but only after the explicit
; confirmation that lists what is in it (FridayUnConfirmRoot). "0" otherwise.
Var FridayUnProven
; "1" after the owner confirmed the whole-folder delete of a proven folder: on the uninstall page (the YES of the question that
; lists the files FRIDAY did not make) or with the silent switch /DELETEROOT, which the in-app uninstall passes after its own
; native confirmation. It lifts a proven folder to owned for this uninstall; it never lifts anything that is not proven.
Var FridayUnConfirmRoot
; The files and folders in the FRIDAY folder that FRIDAY did not make (up to ten names), as a line of the confirmation.
Var FridayUnForeignNote
; "1" when delete was requested but the registered folder was refused (a drive, a system or user folder, one Windows cannot
; place): nothing is deleted, the pointer stays, and the owner is told.
Var FridayUnRefused
; What a "Delete all FRIDAY data" leaves in the folder (" memory, models, your other files ..."), "" when nothing stays. When
; something stays, the pointer to the folder and the app's user data stay too, and the owner is told what is in it.
Var FridayUnKept
; The data folders of a source checkout that the helper empties (",memory,database," style, without the leading comma).
Var FridayUnList
; In and out of un.FridayFolderStamp: a folder, then its creation time ("" when Windows does not give it).
Var FridayUnStamp
; The line the Delete all confirmation adds when FRIDAY Test is installed in the same folder ("" otherwise).
Var FridayUnTestNote
; In and out of un.FridayIsSkeleton: a folder, then "1" when no file and no link is in it.
Var FridayUnSkel
; Out of un.FridayProbeOwned: "1" when the uninstall would refuse to delete the registered folder (a drive, a user folder).
Var FridayUnProbeRefused
; "1" when <root>\profiles holds a FRIDAY Test profile an update set aside (un.FridayHasTestKeep).
Var FridayUnTestKeep
; Why something was kept, in the words of the last message of a Delete all.
Var FridayUnWhy
; "1" (the default) while files and folders FRIDAY did not make stay in a folder that is erased; "0" only after the owner's own yes
; to the question that names them, or with the silent switch /DELETEOTHERS, which the in-app uninstall passes after that question.
Var FridayUnKeepOthers
; "1" after a Delete all of an owned folder that left nothing but the owner's own files and what a program still held: FRIDAY is gone.
Var FridayUnGone
; FRIDAY's own names a program still held after a named erase: "<path>|<path>|" for the sweeper, and as lines for the next sign-in.
Var FridayUnMore
Var FridayUnMoreLines
; "1" when the sweeper drops FRIDAY's registry key once nothing of FRIDAY is left in the folder.
Var FridayUnForget
; The last line of the Delete all question: the folder goes, or stays because FRIDAY Test keeps its files in it.
Var FridayUnFolderLine
; "1" until un.FridayUnlinkNested finds a junction or a symbolic link it cannot remove: a recursive delete would then walk into
; the folder the link points to, so that folder is never deleted recursively and the root is not handed to the sweeper.
Var FridayUnLinkSafe
; The same for the program folder ($INSTDIR), which a real uninstall removes with RMDir /r: "1" when no link inside it stayed.
Var FridayUnAppSafe
!endif

!ifdef BUILD_UNINSTALLER
; The uninstaller's built-in closer (customCheckAppRunning, when PowerShell cannot run).
Function un.FridayBuiltinClose
  !insertmacro FridayBuiltinCloseBody
FunctionEnd

Function un.FridayDetectSource
  StrCpy $FridayUnSource "0"
  ${If} $FridayUnRoot != ""
    ; Only FRIDAY's own build script marks the folder as the checkout FRIDAY was built from. A ".git" folder alone is every
    ; project's: a foreign repository is not FRIDAY's source, and the broad data cleaner never runs in it.
    ${If} ${FileExists} "$FridayUnRoot\scripts\build-windows.cmd"
      StrCpy $FridayUnSource "1"
    ${EndIf}
  ${EndIf}
FunctionEnd

; A silent uninstall keeps the data unless the caller passes /DELETEDATA, which
; is an explicit, scripted request for the "Delete all FRIDAY data" outcome (the
; interactive path needs a ticked box and a second YES). It is honoured only
; together with /S, so a double-clicked uninstaller can never erase by accident.
Function un.FridayDetectDeleteSwitch
  StrCpy $R2 "0"
  StrCpy $R0 0
  friday_del_loop:
    StrCpy $R1 "$CMDLINE" 11 $R0
    StrCmp $R1 "" friday_del_done
    StrCmp $R1 "/DELETEDATA" friday_del_found
    StrCmp $R1 "/deletedata" friday_del_found
    friday_del_next:
    IntOp $R0 $R0 + 1
    Goto friday_del_loop
  friday_del_found:
    ; A whole word only: "/DELETEDATAX" and "x/DELETEDATA" are other switches or other text, never a request to erase.
    StrCmp $R0 0 friday_del_tail
    IntOp $R3 $R0 - 1
    StrCpy $R1 "$CMDLINE" 1 $R3
    StrCmp $R1 " " friday_del_tail friday_del_next
  friday_del_tail:
    IntOp $R3 $R0 + 11
    StrCpy $R1 "$CMDLINE" 1 $R3
    StrCmp $R1 "" friday_del_yes
    StrCmp $R1 " " friday_del_yes friday_del_next
  friday_del_yes:
    StrCpy $R2 "1"
  friday_del_done:
FunctionEnd

; The same whole-word scan for /DELETEROOT ("/DELETEROOT" is eleven characters too), the silent request to erase the WHOLE folder of
; a proven FRIDAY install (un.FridayRefuseUnsafeRoot, FridayUnProven). The in-app uninstall passes it after its own native
; confirmation that names the folder. It is honoured only with /S and only for a folder the registry proves is FRIDAY's.
Function un.FridayDetectRootSwitch
  StrCpy $R2 "0"
  StrCpy $R0 0
  friday_root_loop:
    StrCpy $R1 "$CMDLINE" 11 $R0
    StrCmp $R1 "" friday_root_done
    StrCmp $R1 "/DELETEROOT" friday_root_found
    StrCmp $R1 "/deleteroot" friday_root_found
    friday_root_next:
    IntOp $R0 $R0 + 1
    Goto friday_root_loop
  friday_root_found:
    StrCmp $R0 0 friday_root_tail
    IntOp $R3 $R0 - 1
    StrCpy $R1 "$CMDLINE" 1 $R3
    StrCmp $R1 " " friday_root_tail friday_root_next
  friday_root_tail:
    IntOp $R3 $R0 + 11
    StrCpy $R1 "$CMDLINE" 1 $R3
    StrCmp $R1 "" friday_root_yes
    StrCmp $R1 " " friday_root_yes friday_root_next
  friday_root_yes:
    StrCpy $R2 "1"
  friday_root_done:
FunctionEnd

; The names in the FRIDAY folder that FRIDAY did not make: no class of the contract knows them (un.FridayIsOwnName). At most twenty
; are named, then how many more there are. In: $FridayUnRoot, $FridayUnSource. Out: $FridayUnForeignNote ("" when there are none).
Function un.FridayListForeign
  Push $R0
  Push $R1
  Push $R2
  Push $FridayUnPath
  StrCpy $FridayUnForeignNote ""
  StrCpy $R2 0
  FindFirst $R0 $R1 "$FridayUnRoot\*.*"
  friday_foreign_next:
    StrCmp $R1 "" friday_foreign_done
    ${If} $R1 != "."
    ${AndIf} $R1 != ".."
      StrCpy $FridayUnPath "$R1"
      Call un.FridayIsOwnName
      ${If} $FridayUnPath != "1"
        IntOp $R2 $R2 + 1
        ${If} $R2 < 21
          ${If} $R2 != 1
            StrCpy $FridayUnForeignNote "$FridayUnForeignNote, "
          ${EndIf}
          StrCpy $FridayUnForeignNote "$FridayUnForeignNote$R1"
        ${EndIf}
      ${EndIf}
    ${EndIf}
    FindNext $R0 $R1
    Goto friday_foreign_next
  friday_foreign_done:
  FindClose $R0
  ${If} $R2 > 20
    IntOp $R2 $R2 - 20
    StrCpy $FridayUnForeignNote "$FridayUnForeignNote and $R2 more"
  ${EndIf}
  Pop $FridayUnPath
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; Out: $FridayUnPath "1" when the uninstaller's command line holds the switch in $FridayUnPath (in capitals or not) as a whole
; word, "0" otherwise. The two switches it is asked for are honoured only with /S and an erase (customUnInit).
Function un.FridayHasSwitch
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  StrCpy $R3 "$FridayUnPath"
  StrCpy $FridayUnPath "0"
  StrLen $R2 "$R3"
  StrCpy $R0 0
  friday_switch_loop:
    StrCpy $R1 "$CMDLINE" $R2 $R0
    StrCmp $R1 "" friday_switch_done
    StrCmp $R1 "$R3" friday_switch_found
    friday_switch_next:
    IntOp $R0 $R0 + 1
    Goto friday_switch_loop
  friday_switch_found:
    StrCmp $R0 0 friday_switch_tail
    IntOp $R1 $R0 - 1
    StrCpy $R1 "$CMDLINE" 1 $R1
    StrCmp $R1 " " friday_switch_tail friday_switch_next
  friday_switch_tail:
    IntOp $R1 $R0 + $R2
    StrCpy $R1 "$CMDLINE" 1 $R1
    StrCmp $R1 "" friday_switch_yes
    StrCmp $R1 " " friday_switch_yes friday_switch_next
  friday_switch_yes:
    StrCpy $FridayUnPath "1"
  friday_switch_done:
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; Drops the NT path prefix of the path in $FridayUnPath: "\\?\UNC\host\share" becomes "\\host\share" and "\\?\D:\x"
; becomes "D:\x" (a "\\?\Volume{...}" name is left as it is). The scratch registers $R0-$R1 are saved and restored.
Function un.FridayStripNtPrefix
  Push $R0
  Push $R1
  StrCpy $R0 "$FridayUnPath" 8
  ${If} $R0 == "\\?\UNC\"
    StrLen $R0 "$FridayUnPath"
    IntOp $R0 $R0 - 8
    StrCpy $R1 "$FridayUnPath" $R0 8
    StrCpy $FridayUnPath "\\$R1"
  ${Else}
    StrCpy $R0 "$FridayUnPath" 4
    ${If} $R0 == "\\?\"
      StrCpy $R0 "$FridayUnPath" 1 5
      ${If} $R0 == ":"
        StrLen $R0 "$FridayUnPath"
        IntOp $R0 $R0 - 4
        StrCpy $FridayUnPath "$FridayUnPath" $R0 4
      ${EndIf}
    ${EndIf}
  ${EndIf}
  Pop $R1
  Pop $R0
FunctionEnd

; Writes one path the way Windows spells it, so two spellings of one folder compare equal: the "\\?\" and "\\?\UNC\"
; prefixes are dropped, slashes become backslashes, "." and ".." segments, doubled and trailing separators are resolved
; (GetFullPathName), an 8.3 short name becomes the long name when the folder exists (GetLongPathName), and a folder that
; is reached through a junction or a symbolic link is answered with the folder it really is (CreateFileW with
; FILE_FLAG_BACKUP_SEMANTICS, then GetFinalPathNameByHandleW). A path that does not exist keeps the spelling-only
; answer. In: $FridayUnPath the path. Out: $FridayUnPath the normalised path, or "" when Windows cannot normalise it.
; The caller takes "" as "unknown" and chooses the careful branch. The scratch registers $R0-$R3 are saved and
; restored, so a caller that uses them is never disturbed.
Function un.FridayNormalizePath
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Call un.FridayStripNtPrefix
  StrCpy $R0 "$FridayUnPath"
  StrCpy $R1 ""
  StrCpy $R2 "0"
  System::Call 'Kernel32::GetFullPathNameW(w R0, i ${NSIS_MAX_STRLEN}, w .R1, i 0)i .R2'
  ${If} $R2 == 0
  ${OrIf} $R1 == ""
    StrCpy $FridayUnPath ""
  ${Else}
    StrCpy $R3 ""
    StrCpy $R2 "0"
    System::Call 'Kernel32::GetLongPathNameW(w R1, w .R3, i ${NSIS_MAX_STRLEN})i .R2'
    ${If} $R2 != 0
    ${AndIf} $R3 != ""
      StrCpy $R1 "$R3"
    ${EndIf}
    ; Open the folder (access 128 = read attributes, share 7 = read, write and delete, 3 = open existing, flag
    ; 33554432 = FILE_FLAG_BACKUP_SEMANTICS, which is what lets CreateFileW open a folder) and ask for its final path:
    ; every junction and symbolic link on the way is resolved. A folder that does not exist, or cannot be opened,
    ; gives no handle (-1 or 0) and the spelling-only answer above stays.
    StrCpy $R3 ""
    System::Call 'Kernel32::CreateFileW(w R1, i 128, i 7, i 0, i 3, i 33554432, i 0)i .R2'
    ${If} $R2 != "-1"
    ${AndIf} $R2 != 0
    ${AndIf} $R2 != "4294967295"
      System::Call 'Kernel32::GetFinalPathNameByHandleW(i R2, w .R3, i ${NSIS_MAX_STRLEN}, i 0)i .R0'
      System::Call 'Kernel32::CloseHandle(i R2)'
      ${If} $R0 != 0
      ${AndIf} $R3 != ""
        StrCpy $FridayUnPath "$R3"
        Call un.FridayStripNtPrefix
        StrCpy $R1 "$FridayUnPath"
      ${EndIf}
    ${EndIf}
    StrLen $R2 "$R1"
    ${If} $R2 != 3
      IntOp $R3 $R2 - 1
      StrCpy $R2 "$R1" 1 $R3
      ${If} $R2 == "\"
        StrCpy $R1 "$R1" $R3
      ${EndIf}
    ${EndIf}
    StrCpy $FridayUnPath "$R1"
  ${EndIf}
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; The install-files list of the wizard is one line per entry and never wraps: a long line is cut at its right edge. In: $FridayUnWrap
; (a sentence or a list item that is not a path). Prints it as lines of at most 56 characters, indented by two spaces, each cut
; at the last space before that width; a word longer than the width (a path) stays whole on its own line. $0-$2 are saved.
Function un.FridayDetailWrap
  Push $0
  Push $1
  Push $2
  StrCpy $0 "$FridayUnWrap"
  friday_wrap_next:
    StrCpy $2 "$0" 1 56
    StrCmp $2 "" friday_wrap_last
    StrCpy $1 56
  friday_wrap_back:
    StrCpy $2 "$0" 1 $1
    StrCmp $2 " " friday_wrap_cut
    StrCmp $1 0 friday_wrap_whole
    IntOp $1 $1 - 1
    Goto friday_wrap_back
  friday_wrap_cut:
    StrCpy $2 "$0" $1
    DetailPrint "  $2"
    IntOp $1 $1 + 1
    StrCpy $0 "$0" "" $1
    Goto friday_wrap_next
  friday_wrap_whole:
    DetailPrint "  $0"
    Goto friday_wrap_done
  friday_wrap_last:
    StrCmp $0 "" friday_wrap_done
    DetailPrint "  $0"
  friday_wrap_done:
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; Prints $FridayUnKept (" item, item (still in use), item") one item per line, each wrapped by un.FridayDetailWrap. $0-$2 are saved.
Function un.FridayPrintKept
  Push $0
  Push $1
  Push $2
  StrCpy $0 "$FridayUnKept"
  StrCpy $FridayUnWrap ""
  StrCpy $1 0
  friday_kept_next:
    StrCpy $2 "$0" 1 $1
    StrCmp $2 "" friday_kept_last
    IntOp $1 $1 + 1
    StrCmp $2 "," friday_kept_item
    StrCpy $FridayUnWrap "$FridayUnWrap$2"
    Goto friday_kept_next
  friday_kept_item:
    Call un.FridayKeptItem
    StrCpy $FridayUnWrap ""
    Goto friday_kept_next
  friday_kept_last:
    Call un.FridayKeptItem
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; One item of the kept list: the leading spaces go, an empty item prints nothing, the rest is printed as "- item".
Function un.FridayKeptItem
  friday_item_trim:
    StrCpy $2 "$FridayUnWrap" 1
    StrCmp $2 " " friday_item_drop friday_item_trimmed
  friday_item_drop:
    StrCpy $FridayUnWrap "$FridayUnWrap" "" 1
    Goto friday_item_trim
  friday_item_trimmed:
  StrCmp $FridayUnWrap "" friday_item_done
  StrCpy $FridayUnWrap "- $FridayUnWrap"
  Call un.FridayDetailWrap
  friday_item_done:
FunctionEnd

; In: $FridayUnPath the name of one of FRIDAY's own data folders under $FridayUnRoot (the folder as Windows spells it).
; Removes it only when Setup's adoption record names THIS folder (AdoptedRoot) and the name is not in the list of data folders
; that were already there when the folder was adopted (AdoptedPreexisting). The list always starts with a comma ("," when
; none was there); a value that does not is no list, and nothing is removed. Without a record of what this folder held before
; FRIDAY came (a pointer the app or the CMD script rewrote to a checkout or a project, a record of another folder), nothing
; tells which data folders are FRIDAY's, so every one counts as the owner's and stays. A folder that is a junction or a
; symbolic link, or that is not there, is never followed or deleted. In a source checkout ($FridayUnSource "1") the folder is
; not removed here but added to $FridayUnList: the helper empties it and keeps the placeholders Git tracks. A folder that is
; still there afterwards is added to $FridayUnKept. $R0-$R1 are saved and restored, and so is $FridayUnPath.
Function un.FridayRemoveOwnFolder
  Push $R0
  Push $R1
  Push $FridayUnPath
  ReadRegStr $FridayUnPath HKCU "Software\FRIDAY" "AdoptedRoot"
  Call un.FridayNormalizePath
  StrCpy $R0 "$FridayUnPath"
  Pop $FridayUnPath
  StrCpy $R1 "1"
  ${If} $R0 != ""
  ${AndIf} $R0 == "$FridayUnRoot"
    ReadRegStr $R0 HKCU "Software\FRIDAY" "AdoptedPreexisting"
    StrCpy $R1 "$R0" 1
    ${If} $R1 == ","
      StrCpy $R1 "0"
      System::Call 'Shlwapi::StrStrIW(w R0, w ",$FridayUnPath,")i .R1'
    ${Else}
      StrCpy $R1 "1"
    ${EndIf}
  ${EndIf}
  ${If} $R1 == 0
    System::Call 'Kernel32::GetFileAttributesW(w "$FridayUnRoot\$FridayUnPath")i .R1'
    IntOp $R1 $R1 & 1024
  ${EndIf}
  ${If} $R1 == 0
    ${If} $FridayUnSource == "1"
      StrCpy $FridayUnList "$FridayUnList$FridayUnPath,"
    ${Else}
      DetailPrint "Removing FRIDAY's own folder:"
      DetailPrint "  $FridayUnRoot\$FridayUnPath"
      ; A link further down is removed as a link first: RMDir /r would walk into it and delete what it points to.
      Push $FridayUnPath
      StrCpy $FridayUnPath "$FridayUnRoot\$FridayUnPath"
      Call un.FridayUnlinkNested
      Pop $FridayUnPath
      ${If} $FridayUnLinkSafe == "1"
        RMDir /r "$FridayUnRoot\$FridayUnPath"
      ${EndIf}
      ${If} ${FileExists} "$FridayUnRoot\$FridayUnPath\*.*"
        StrCpy $FridayUnKept "$FridayUnKept $FridayUnPath,"
      ${EndIf}
    ${EndIf}
  ${Else}
    ${If} ${FileExists} "$FridayUnRoot\$FridayUnPath\*.*"
      StrCpy $FridayUnKept "$FridayUnKept $FridayUnPath,"
    ${EndIf}
  ${EndIf}
  Pop $R1
  Pop $R0
FunctionEnd

; In: $FridayUnPath one of the app-data folders an uninstall clears. Out: $FridayUnPath "1" when it may be removed with
; RMDir /r: it is a plain folder (not a junction or a symbolic link, and there), and it is not the FRIDAY folder and does not
; hold it - neither the folder this uninstall works on nor the one the pointer names, each as Windows spells it. "0"
; otherwise: the owner's files in a FRIDAY folder placed there never go with the app data. $R0-$R2 are saved and restored.
Function un.FridayMaySweep
  Push $R0
  Push $R1
  Push $R2
  StrCpy $R0 "$FridayUnPath"
  Call un.FridayIsLink
  StrCpy $R1 "0"
  ${If} $FridayUnPath == "0"
    StrCpy $FridayUnPath "$R0"
    Call un.FridayNormalizePath
    StrCpy $R0 "$FridayUnPath"
    ${If} $R0 != ""
      StrCpy $R1 "1"
      StrCpy $FridayUnPath "$FridayUnRoot"
      Call un.FridayNormalizePath
      ${If} $FridayUnPath != ""
        StrLen $R2 "$R0\"
        StrCpy $R2 "$FridayUnPath\" $R2
        ${If} $R2 == "$R0\"
          StrCpy $R1 "0"
        ${EndIf}
      ${EndIf}
      ReadRegStr $FridayUnPath HKCU "Software\FRIDAY" "WorkspacePath"
      Call un.FridayNormalizePath
      ${If} $FridayUnPath != ""
        StrLen $R2 "$R0\"
        StrCpy $R2 "$FridayUnPath\" $R2
        ${If} $R2 == "$R0\"
          StrCpy $R1 "0"
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ; A folder that may go is cleared of the junctions and links inside it first (as links), so the RMDir /r that follows
  ; never walks into what they point to; when one cannot be removed, the folder is not swept. The flag of the caller's own
  ; deletes is kept as it was.
  ${If} $R1 == "1"
    Push $FridayUnLinkSafe
    StrCpy $FridayUnLinkSafe "1"
    StrCpy $FridayUnPath "$R0"
    Call un.FridayUnlinkNested
    ${If} $FridayUnLinkSafe != "1"
      StrCpy $R1 "0"
    ${EndIf}
    Pop $FridayUnLinkSafe
  ${EndIf}
  ${If} $R1 == "0"
    DetailPrint "Not sweeping:"
    DetailPrint "  $R0"
    DetailPrint "It is a link, is not there, or is or holds"
    DetailPrint "the FRIDAY folder."
  ${EndIf}
  StrCpy $FridayUnPath "$R1"
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; In: $FridayUnPath a folder, as it was written down (not followed). Out: $FridayUnPath "1" when that name itself is a junction
; or a symbolic link (attribute 0x400, which GetFileAttributesW reports for the name and never follows), or when Windows
; cannot place or read it; "0" for a plain folder. "." and ".." and a trailing backslash are resolved by spelling first, so
; "D:\Link\" and "D:\Link\App\.." are the link itself. $R0-$R2 are saved and restored.
Function un.FridayIsLink
  Push $R0
  Push $R1
  Push $R2
  StrCpy $R0 "$FridayUnPath"
  StrCpy $FridayUnPath "1"
  StrCpy $R1 ""
  StrCpy $R2 "0"
  System::Call 'Kernel32::GetFullPathNameW(w R0, i ${NSIS_MAX_STRLEN}, w .R1, i 0)i .R2'
  ${If} $R2 != 0
  ${AndIf} $R1 != ""
    StrLen $R2 "$R1"
    ${If} $R2 != 3
      IntOp $R2 $R2 - 1
      StrCpy $R0 "$R1" 1 $R2
      ${If} $R0 == "\"
        StrCpy $R1 "$R1" $R2
      ${EndIf}
    ${EndIf}
    StrCpy $R0 "-1"
    System::Call 'Kernel32::GetFileAttributesW(w "$R1")i .R0'
    IntOp $R0 $R0 & 1024
    ${If} $R0 == 0
      StrCpy $FridayUnPath "0"
    ${EndIf}
  ${EndIf}
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; NSIS's RMDir /r walks into every folder it meets, a junction or a symbolic link included, and deletes what that link points
; to (a junction <root>\models\ollama to E:\OllamaModels would empty E:\OllamaModels). Before any recursive delete this walk
; removes every junction and symbolic link below the folder as a link (RemoveDirectory or DeleteFile on the name, which never
; touches the target), without ever walking into one. A folder that is itself a link is not walked at all. In: $FridayUnPath
; the folder. Out: $FridayUnLinkSafe "0" when the folder is itself a link or a link below it could not be removed (the caller
; then never deletes the folder recursively); it is left as it was otherwise. The folders still to visit wait on the NSIS stack above an empty marker.
; $R0-$R4 are saved and restored, and so is $FridayUnPath.
Function un.FridayUnlinkNested
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $FridayUnPath
  StrCpy $R4 ""
  Push $R4
  StrCpy $R2 "-1"
  System::Call 'Kernel32::GetFileAttributesW(w "$FridayUnPath")i .R2'
  ${If} $R2 != "-1"
    IntOp $R3 $R2 & 1024
    ${If} $R3 == 0
      IntOp $R3 $R2 & 16
      ${If} $R3 != 0
        Push $FridayUnPath
      ${EndIf}
    ${Else}
      ; The folder itself is a link: a recursive delete of it would empty what it points to.
      StrCpy $FridayUnLinkSafe "0"
    ${EndIf}
  ${EndIf}
  friday_unlink_folder:
    Pop $R4
    StrCmp $R4 "" friday_unlink_done
    FindFirst $R0 $R1 "$R4\*.*"
  friday_unlink_next:
    StrCmp $R1 "" friday_unlink_close
    ${If} $R1 != "."
    ${AndIf} $R1 != ".."
      StrCpy $R2 "-1"
      System::Call 'Kernel32::GetFileAttributesW(w "$R4\$R1")i .R2'
      ${If} $R2 != "-1"
        IntOp $R3 $R2 & 1024
        ${If} $R3 != 0
          RMDir "$R4\$R1"
          Delete "$R4\$R1"
          StrCpy $R2 "-1"
          System::Call 'Kernel32::GetFileAttributesW(w "$R4\$R1")i .R2'
          ${If} $R2 != "-1"
            StrCpy $FridayUnLinkSafe "0"
            DetailPrint "A junction or link could not be removed, so the folder"
            DetailPrint "around it is not deleted recursively:"
            DetailPrint "  $R4\$R1"
          ${Else}
            DetailPrint "Removed only the link (what it points to stays):"
            DetailPrint "  $R4\$R1"
          ${EndIf}
        ${Else}
          IntOp $R3 $R2 & 16
          ${If} $R3 != 0
            StrCpy $R3 "$R4\$R1"
            Push $R3
          ${EndIf}
        ${EndIf}
      ${EndIf}
    ${EndIf}
    FindNext $R0 $R1
    Goto friday_unlink_next
  friday_unlink_close:
    FindClose $R0
    Goto friday_unlink_folder
  friday_unlink_done:
  Pop $FridayUnPath
  Pop $R4
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; ONE ROOT: the FRIDAY folder is the parent of this program folder (<root>\App). The installed app of an earlier build wrote
; its own resources folder (<root>\App\resources) into HKCU\Software\FRIDAY\WorkspacePath, and the uninstaller then took the
; program's files for data inside the program folder: keep data tried to move them to the profile and stopped, and Delete all
; never reached the real folder. A pointer that is the program's resources folder, lies inside it, or is a folder inside the
; program folder that holds app.asar, is program files that go with the program, never data; so is the program folder itself
; when none of FRIDAY's data folders are in it. Such a pointer is corrected to the parent of the program folder, in
; $FridayUnRoot and in WorkspacePath (the ownership proof reads the registry), and nothing is moved. Any other folder inside the
; program folder (an older build's real data folder) keeps the keep guard's way: its data is moved out. customUnInit has
; already proven that $INSTDIR ends in \App (\TestApp for FRIDAY Test). In and out: $FridayUnRoot. $R0-$R3 are saved and
; restored, and so is $FridayUnPath.
Function un.FridayRepairPointer
  ${If} $FridayUnRoot != ""
    Push $R0
    Push $R1
    Push $R2
    Push $R3
    Push $FridayUnPath
    StrCpy $FridayUnPath "$FridayUnRoot"
    Call un.FridayNormalizePath
    StrCpy $R0 "$FridayUnPath"
    StrCpy $FridayUnPath "$INSTDIR"
    Call un.FridayNormalizePath
    StrCpy $R1 "$FridayUnPath"
    StrCpy $R3 "0"
    ${If} $R0 != ""
    ${AndIf} $R1 != ""
      ; Inside the program folder (compared with the trailing separator, so "App-data" beside "App" is not inside).
      StrLen $R2 "$R1\"
      StrCpy $R2 "$R0\" $R2
      ${If} $R2 == "$R1\"
        ${If} $R0 == "$R1\resources"
          StrCpy $R3 "1"
        ${EndIf}
        StrLen $R2 "$R1\resources\"
        StrCpy $R2 "$R0" $R2
        ${If} $R2 == "$R1\resources\"
          StrCpy $R3 "1"
        ${EndIf}
        ${If} ${FileExists} "$R0\app.asar"
          StrCpy $R3 "1"
        ${EndIf}
      ${EndIf}
      ${If} $R0 == "$R1"
        StrCpy $R3 "1"
        ${If} ${FileExists} "$R1\database\*.*"
        ${OrIf} ${FileExists} "$R1\memory\*.*"
        ${OrIf} ${FileExists} "$R1\conversations\*.*"
        ${OrIf} ${FileExists} "$R1\brain-data\*.*"
        ${OrIf} ${FileExists} "$R1\models\*.*"
        ${OrIf} ${FileExists} "$R1\config\*.*"
        ${OrIf} ${FileExists} "$R1\security\*.*"
        ${OrIf} ${FileExists} "$R1\voices\*.*"
        ${OrIf} ${FileExists} "$R1\root.json"
          StrCpy $R3 "0"
        ${EndIf}
      ${EndIf}
    ${EndIf}
    ${If} $R3 == "1"
      StrCpy $FridayUnPath "$INSTDIR\.."
      Call un.FridayNormalizePath
      ${If} $FridayUnPath != ""
        DetailPrint "The FRIDAY folder pointer named the program's own files:"
        DetailPrint "  $FridayUnRoot"
        DetailPrint "They go with the program. The FRIDAY folder is:"
        DetailPrint "  $FridayUnPath"
        StrCpy $FridayUnRoot "$FridayUnPath"
        WriteRegStr HKCU "Software\FRIDAY" "WorkspacePath" "$FridayUnPath"
      ${EndIf}
    ${EndIf}
    Pop $FridayUnPath
    Pop $R3
    Pop $R2
    Pop $R1
    Pop $R0
  ${EndIf}
FunctionEnd

; THE NEXT-SIGN-IN CLEANUP. RMDir /REBOOTOK cannot delete anything at the next restart for this uninstaller: Windows lets only an
; administrator register a delete for the restart, and FRIDAY's uninstaller runs for the user, without elevation. So what the
; sweeper may still have to delete (the program folder, the FRIDAY folder of a whole delete, the owned folder that goes only
; when empty) is written to <local app data>\<product>-cleanup\targets.txt (UTF-16, one "tree|<folder>" or "empty|<folder>"
; per line, and "forget" when the sweeper would drop FRIDAY's key once the folder is gone), beside a fixed script, finish.ps1,
; and the per-user RunOnce entry that starts it at the next sign-in is registered (no administrator rights needed). The
; folders are never on a command line. The sweeper takes the entry and the folder back once nothing is left. The script
; stands down when FRIDAY is installed again (InstallPath), removes the links inside a folder as links before it deletes it,
; and deletes its own folder at the end. $R0-$R1 are saved and restored.
Function un.FridayWriteCleanup
  Push $R0
  Push $R1
  StrCpy $R1 "$LOCALAPPDATA\${PRODUCT_NAME}-cleanup"
  CreateDirectory "$R1"
  ClearErrors
  FileOpen $R0 "$R1\finish.ps1" w
  ${IfNot} ${Errors}
    FileWrite $R0 `# FRIDAY: finishes an uninstall that a program kept from completing. Written by the uninstaller; it removes itself.$\r$\n`
    FileWrite $R0 `$$ErrorActionPreference = 'SilentlyContinue'$\r$\n`
    FileWrite $R0 `$$here = Split-Path -Parent $$MyInvocation.MyCommand.Path$\r$\n`
    FileWrite $R0 `Set-Location -LiteralPath $$env:TEMP$\r$\n`
    FileWrite $R0 `$$key = 'HKCU:\Software\${PRODUCT_NAME}'$\r$\n`
    FileWrite $R0 `$$k = Get-ItemProperty -LiteralPath $$key -Name InstallPath$\r$\n`
    FileWrite $R0 `if (-not ($$k -and $$k.InstallPath)) {$\r$\n`
    FileWrite $R0 `  function Remove-FridayLinks([string]$$Folder) {$\r$\n`
    FileWrite $R0 `    foreach ($$i in @(Get-ChildItem -LiteralPath $$Folder -Force)) {$\r$\n`
    FileWrite $R0 `      if ($$i.Attributes -band [IO.FileAttributes]::ReparsePoint) {$\r$\n`
    FileWrite $R0 `        try { $$i.Delete() } catch { }$\r$\n`
    FileWrite $R0 `      } elseif ($$i.PSIsContainer) {$\r$\n`
    FileWrite $R0 `        Remove-FridayLinks $$i.FullName$\r$\n`
    FileWrite $R0 `      } elseif ($$i.Attributes -band [IO.FileAttributes]::ReadOnly) {$\r$\n`
    FileWrite $R0 `        try { $$i.Attributes = $$i.Attributes -band (-bnot [IO.FileAttributes]::ReadOnly) } catch { }$\r$\n`
    FileWrite $R0 `      }$\r$\n`
    FileWrite $R0 `    }$\r$\n`
    FileWrite $R0 `  }$\r$\n`
    FileWrite $R0 `  $$lines = @(Get-Content -LiteralPath (Join-Path $$here 'targets.txt'))$\r$\n`
    FileWrite $R0 `  $$left = $$false$\r$\n`
    FileWrite $R0 `  foreach ($$line in $$lines) {$\r$\n`
    FileWrite $R0 `    if ($$line.StartsWith('tree|')) {$\r$\n`
    FileWrite $R0 `      $$p = $$line.Substring(5)$\r$\n`
    FileWrite $R0 `      if (Test-Path -LiteralPath $$p) {$\r$\n`
    FileWrite $R0 `        Remove-FridayLinks $$p$\r$\n`
    FileWrite $R0 `        try { [IO.Directory]::Delete('\\?\' + $$p, $$true) } catch { }$\r$\n`
    FileWrite $R0 `        if (Test-Path -LiteralPath $$p) { $$left = $$true }$\r$\n`
    FileWrite $R0 `      }$\r$\n`
    FileWrite $R0 `    }$\r$\n`
    FileWrite $R0 `  }$\r$\n`
    FileWrite $R0 `  foreach ($$line in $$lines) {$\r$\n`
    FileWrite $R0 `    if ($$line.StartsWith('empty|')) {$\r$\n`
    FileWrite $R0 `      $$p = $$line.Substring(6)$\r$\n`
    FileWrite $R0 `      if (Test-Path -LiteralPath $$p) { try { [IO.Directory]::Delete('\\?\' + $$p, $$false) } catch { } }$\r$\n`
    FileWrite $R0 `    }$\r$\n`
    FileWrite $R0 `  }$\r$\n`
    FileWrite $R0 `  if (-not $$left -and ($$lines -contains 'forget')) { Remove-Item -LiteralPath $$key -Recurse -Force }$\r$\n`
    FileWrite $R0 `}$\r$\n`
    FileWrite $R0 `Remove-Item -LiteralPath $$here -Recurse -Force$\r$\n`
    FileClose $R0
    ClearErrors
    FileOpen $R0 "$R1\targets.txt" w
    ${IfNot} ${Errors}
      FileWriteWord $R0 65279
      FileWriteUTF16LE $R0 "tree|$INSTDIR$\r$\n"
      ${If} $FridayUnSweep != ""
        FileWriteUTF16LE $R0 "tree|$FridayUnSweep$\r$\n"
      ${EndIf}
      ${If} $FridayUnSweepEmpty != ""
        FileWriteUTF16LE $R0 "empty|$FridayUnSweepEmpty$\r$\n"
      ${EndIf}
      ${If} $FridayUnMoreLines != ""
        FileWriteUTF16LE $R0 "$FridayUnMoreLines"
      ${EndIf}
      ${If} $FridayUnForget == "1"
        FileWriteUTF16LE $R0 "forget$\r$\n"
      ${EndIf}
      FileClose $R0
      WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\RunOnce" "${PRODUCT_NAME}-cleanup" '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "$R1\finish.ps1"'
    ${EndIf}
  ${EndIf}
  ClearErrors
  Pop $R1
  Pop $R0
FunctionEnd

; Out: $FridayUnPath "1" when the uninstaller's command line holds --delete-app-data anywhere (either case): a superset of
; what electron-builder's GetOptions reads, so the guard in customUnInstall can only be stricter than the switch.
Function un.FridayHasDeleteAppData
  Push $R0
  Push $R1
  StrCpy $FridayUnPath "0"
  StrCpy $R0 0
  friday_dad_loop:
    StrCpy $R1 "$CMDLINE" 17 $R0
    StrCmp $R1 "" friday_dad_done
    StrCmp $R1 "--delete-app-data" friday_dad_yes
    IntOp $R0 $R0 + 1
    Goto friday_dad_loop
  friday_dad_yes:
    StrCpy $FridayUnPath "1"
  friday_dad_done:
  Pop $R1
  Pop $R0
FunctionEnd

; FRIDAY'S OWN TOP-LEVEL NAMES. Every name at the top of the FRIDAY folder that the contract knows (PATHS in
; electron/friday-contract.cjs) stands in one of these two lists; core/__tests__/uninstall-contract.test.ts holds them equal to
; uninstallNames() in electron/app-uninstall.cjs. FridayUnNames count in every FRIDAY folder, FridayUnSourceNames only where the
; folder is also the folder of FRIDAY's source code. A name on neither list is not FRIDAY's: it is named to the owner and goes
; only after a yes of its own. The program folders (App, TestApp) are not listed: the sweeper takes App once this uninstaller has
; exited, and TestApp belongs to FRIDAY Test. "profiles" (FRIDAY Test's data) is handled beside the list for the same reason.
!macro FridayUnNames Action
  !insertmacro ${Action} ".cache"
  !insertmacro ${Action} ".friday-boot-probe"
  !insertmacro ${Action} ".friday-dev"
  !insertmacro ${Action} ".friday-trash"
  !insertmacro ${Action} "agents"
  !insertmacro ${Action} "ai"
  !insertmacro ${Action} "assets"
  !insertmacro ${Action} "backend"
  !insertmacro ${Action} "backup"
  !insertmacro ${Action} "backups"
  !insertmacro ${Action} "boot.json"
  !insertmacro ${Action} "brain-data"
  !insertmacro ${Action} "browser"
  !insertmacro ${Action} "cache"
  !insertmacro ${Action} "Character"
  !insertmacro ${Action} "config"
  !insertmacro ${Action} "conversations"
  !insertmacro ${Action} "core"
  !insertmacro ${Action} "data"
  !insertmacro ${Action} "database"
  !insertmacro ${Action} "debug"
  !insertmacro ${Action} "docs"
  !insertmacro ${Action} "downloads"
  !insertmacro ${Action} "engines"
  !insertmacro ${Action} "experimental"
  !insertmacro ${Action} "FRIDAY-FOLDERS.txt"
  !insertmacro ${Action} "friday.json"
  !insertmacro ${Action} "frontend"
  !insertmacro ${Action} "glossary"
  !insertmacro ${Action} "installer"
  !insertmacro ${Action} "integrity.json"
  !insertmacro ${Action} "inventory.json"
  !insertmacro ${Action} "knowledge"
  !insertmacro ${Action} "library"
  !insertmacro ${Action} "logs"
  !insertmacro ${Action} "manifest.json"
  !insertmacro ${Action} "memory"
  !insertmacro ${Action} "models"
  !insertmacro ${Action} "modules"
  !insertmacro ${Action} "permissions.json"
  !insertmacro ${Action} "plugins"
  !insertmacro ${Action} "preferences"
  !insertmacro ${Action} "projects"
  !insertmacro ${Action} "providers"
  !insertmacro ${Action} "registry.json"
  !insertmacro ${Action} "releases"
  !insertmacro ${Action} "reports"
  !insertmacro ${Action} "resources"
  !insertmacro ${Action} "Restored"
  !insertmacro ${Action} "root.json"
  !insertmacro ${Action} "runtime"
  !insertmacro ${Action} "samples"
  !insertmacro ${Action} "sandbox"
  !insertmacro ${Action} "security"
  !insertmacro ${Action} "skills"
  !insertmacro ${Action} "state"
  !insertmacro ${Action} "storage.json"
  !insertmacro ${Action} "system"
  !insertmacro ${Action} "tasks"
  !insertmacro ${Action} "temporary"
  !insertmacro ${Action} "testing"
  !insertmacro ${Action} "tools"
  !insertmacro ${Action} "training"
  !insertmacro ${Action} "transfers.json"
  !insertmacro ${Action} "updates"
  !insertmacro ${Action} "version.json"
  !insertmacro ${Action} "voice-eval"
  !insertmacro ${Action} "voices"
  !insertmacro ${Action} "workflows"
  !insertmacro ${Action} "workspace.json"
  !insertmacro ${Action} "workspace"
!macroend

; ".env*" is the one name with a wildcard (.env, .env.local): un.FridayIsOwnName tests its first four letters.
!macro FridayUnSourceNames Action
  !insertmacro ${Action} ".editorconfig"
  !insertmacro ${Action} ".env*"
  !insertmacro ${Action} ".git"
  !insertmacro ${Action} ".gitattributes"
  !insertmacro ${Action} ".github"
  !insertmacro ${Action} ".gitignore"
  !insertmacro ${Action} ".gitleaksignore"
  !insertmacro ${Action} ".npmrc"
  !insertmacro ${Action} ".output"
  !insertmacro ${Action} ".prettierignore"
  !insertmacro ${Action} ".prettierrc"
  !insertmacro ${Action} ".ruff_cache"
  !insertmacro ${Action} ".tanstack"
  !insertmacro ${Action} ".venv"
  !insertmacro ${Action} "AGENTS.md"
  !insertmacro ${Action} "ARCHITECTURE.md"
  !insertmacro ${Action} "AUDIT.md"
  !insertmacro ${Action} "builder"
  !insertmacro ${Action} "CHANGELOG.md"
  !insertmacro ${Action} "CLAUDE.md"
  !insertmacro ${Action} "components.json"
  !insertmacro ${Action} "CONTRIBUTING.md"
  !insertmacro ${Action} "dist-desktop"
  !insertmacro ${Action} "dist"
  !insertmacro ${Action} "electron-builder.yml"
  !insertmacro ${Action} "electron"
  !insertmacro ${Action} "eslint.config.js"
  !insertmacro ${Action} "FRIDAY_STATE.md"
  !insertmacro ${Action} "INSTALL.md"
  !insertmacro ${Action} "kernel"
  !insertmacro ${Action} "LICENSE"
  !insertmacro ${Action} "node_modules"
  !insertmacro ${Action} "package-lock.json"
  !insertmacro ${Action} "package.json"
  !insertmacro ${Action} "public"
  !insertmacro ${Action} "pyrightconfig.json"
  !insertmacro ${Action} "README.md"
  !insertmacro ${Action} "release-notes.md"
  !insertmacro ${Action} "RELEASE.md"
  !insertmacro ${Action} "release"
  !insertmacro ${Action} "requirements.txt"
  !insertmacro ${Action} "ruff.toml"
  !insertmacro ${Action} "scripts"
  !insertmacro ${Action} "SECURITY.md"
  !insertmacro ${Action} "src"
  !insertmacro ${Action} "tsconfig.json"
  !insertmacro ${Action} "updater"
  !insertmacro ${Action} "VERSIONING.md"
  !insertmacro ${Action} "vite.config.ts"
  !insertmacro ${Action} "vite.electron.config.ts"
  !insertmacro ${Action} "vitest.config.ts"
!macroend

; Of these, the folders an older FRIDAY made and never put anything in (emptyNames() in electron/app-uninstall.cjs, held equal by
; the same test): FRIDAY's only while no file is in them. The second list holds source of hers where the code is.
!macro FridayUnEmptyNames Action
  !insertmacro ${Action} "ai"
  !insertmacro ${Action} "backend"
  !insertmacro ${Action} "experimental"
  !insertmacro ${Action} "frontend"
  !insertmacro ${Action} "providers"
!macroend

!macro FridayUnEmptyDataNames Action
  !insertmacro ${Action} "core"
  !insertmacro ${Action} "docs"
  !insertmacro ${Action} "releases"
  !insertmacro ${Action} "testing"
!macroend

!macro FridayUnIsEmptyName Name
  ${If} $R1 == "${Name}"
    StrCpy $R3 "1"
  ${EndIf}
!macroend

!macro FridayUnIsName Name
  ${If} $R1 == "${Name}"
    StrCpy $R2 "1"
  ${EndIf}
!macroend

; One entry of the root, by name. In: $FridayUnRoot, $FridayUnPath (the name). A junction or a link is never walked: RMDir /r
; would delete what it points to, so only the link itself goes. Nothing there reads as -1 and is skipped.
Function un.FridayEraseOne
  Push $R2
  Push $R3
  StrCpy $R2 "-1"
  System::Call 'Kernel32::GetFileAttributesW(w "$FridayUnRoot\$FridayUnPath")i .R2'
  ${If} $R2 != "-1"
    StrCpy $R3 "$R2"
    IntOp $R3 $R3 & 1024
    ${If} $R3 == 0
      IntOp $R3 $R2 & 16
      ${If} $R3 != 0
        ; A link further down is removed as a link first: RMDir /r would walk into it. One that cannot be removed keeps the
        ; folder it lies in, not the folders erased after it.
        StrCpy $R3 "$FridayUnLinkSafe"
        StrCpy $FridayUnLinkSafe "1"
        Push $FridayUnPath
        StrCpy $FridayUnPath "$FridayUnRoot\$FridayUnPath"
        Call un.FridayUnlinkNested
        Pop $FridayUnPath
        ${If} $FridayUnLinkSafe == "1"
          RMDir /r "$FridayUnRoot\$FridayUnPath"
          StrCpy $FridayUnLinkSafe "$R3"
        ${EndIf}
      ${Else}
        Delete "$FridayUnRoot\$FridayUnPath"
      ${EndIf}
    ${Else}
      RMDir "$FridayUnRoot\$FridayUnPath"
      Delete "$FridayUnRoot\$FridayUnPath"
      DetailPrint "Removed only the link:"
      DetailPrint "  $FridayUnRoot\$FridayUnPath"
      DetailPrint "The folder it points to was not touched."
    ${EndIf}
  ${EndIf}
  Pop $R3
  Pop $R2
FunctionEnd

; In: $FridayUnPath an entry name, $FridayUnSource. Out: $FridayUnPath "1" when it is one of FRIDAY's own names (the lists above,
; "profiles", App, TestApp), a half-written or set-aside copy of one (root.json.bak, .part, .partial, .tmp, .stale, .swap,
; .corrupt-<time>), or a README.md, CHANGELOG.md or .gitignore FRIDAY wrote herself (known by its first line); "0" otherwise.
Function un.FridayIsOwnName
  Push $R0
  Push $R1
  Push $R2
  Push $R3
  StrCpy $R0 "$FridayUnPath"
  StrCpy $R1 "$FridayUnPath"
  Call un.FridayIsListed
  ${If} $R2 != "1"
    Call un.FridayBareName
    ${If} $R1 != "$R0"
      Call un.FridayIsListed
    ${EndIf}
  ${EndIf}
  ${If} $R2 != "1"
    StrCpy $R3 ""
    ${If} $R0 == "README.md"
      StrCpy $R3 "# FRIDAY Workspace"
    ${EndIf}
    ${If} $R0 == "CHANGELOG.md"
      StrCpy $R3 "# FRIDAY workspace changelog"
    ${EndIf}
    ${If} $R0 == ".gitignore"
      StrCpy $R3 "cache/"
    ${EndIf}
    ${If} $R3 != ""
      StrLen $R1 "$R3"
      StrCpy $R2 ""
      ClearErrors
      FileOpen $R0 "$FridayUnRoot\$R0" r
      ${IfNot} ${Errors}
        FileRead $R0 $R2
        FileClose $R0
      ${EndIf}
      ClearErrors
      StrCpy $R0 "$R2" 1 $R1
      StrCpy $R2 "$R2" $R1
      ${If} $R2 == "$R3"
        StrCpy $R2 "1"
        ; The whole line, not a longer one that only begins like it.
        ${If} $R0 != "$\r"
        ${AndIf} $R0 != "$\n"
        ${AndIf} $R0 != ""
          StrCpy $R2 "0"
        ${EndIf}
      ${Else}
        StrCpy $R2 "0"
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ; Folders an older FRIDAY made and never put anything in: with something in it, such a folder is the owner's.
  ${If} $R2 == "1"
    StrCpy $R1 "$FridayUnPath"
    StrCpy $R3 "0"
    !insertmacro FridayUnEmptyNames FridayUnIsEmptyName
    ${If} $FridayUnSource != "1"
      !insertmacro FridayUnEmptyDataNames FridayUnIsEmptyName
    ${EndIf}
    ${If} $R3 == "1"
      StrCpy $FridayUnSkel "$FridayUnRoot\$R1"
      Call un.FridayIsSkeleton
      StrCpy $R2 "$FridayUnSkel"
    ${EndIf}
  ${EndIf}
  StrCpy $FridayUnPath "$R2"
  Pop $R3
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; In: $R1 a name (the caller's). Out: $R2 "1" when it stands on the lists above, "0" otherwise.
Function un.FridayIsListed
  StrCpy $R2 "0"
  ${If} $R1 == "profiles"
  ${OrIf} $R1 == "App"
  ${OrIf} $R1 == "TestApp"
    StrCpy $R2 "1"
  ${EndIf}
  !insertmacro FridayUnNames FridayUnIsName
  ${If} $FridayUnSource == "1"
    !insertmacro FridayUnSourceNames FridayUnIsName
    StrCpy $R3 "$R1" 4
    ${If} $R3 == ".env"
      StrCpy $R2 "1"
    ${EndIf}
  ${EndIf}
FunctionEnd

; In and out: $R1 a name (the caller's). A last part that is a number goes with its dot ("root.json.7"); any other name stays.
Function un.FridayDropNumber
  Push $R0
  Push $R2
  Push $R3
  StrLen $R0 "$R1"
  friday_number_back:
    ${If} $R0 == 0
      Goto friday_number_done
    ${EndIf}
    IntOp $R0 $R0 - 1
    StrCpy $R2 "$R1" 1 $R0
    StrCmp $R2 "." friday_number_dot friday_number_back
  friday_number_dot:
  IntOp $R3 $R0 + 1
  StrCpy $R2 "$R1" "" $R3
  IntOp $R3 $R2 + 0
  ${If} $R3 == "$R2"
  ${AndIf} $R0 != 0
    StrCpy $R1 "$R1" $R0
  ${EndIf}
  friday_number_done:
  Pop $R3
  Pop $R2
  Pop $R0
FunctionEnd

; In and out: $R1 a name (the caller's). The ending of a copy goes, so "root.json.bak" reads "root.json"; any other name stays.
Function un.FridayBareName
  Push $R0
  Push $R2
  Push $R3
  StrLen $R0 "$R1"
  friday_bare_back:
    ${If} $R0 == 0
      Goto friday_bare_done
    ${EndIf}
    IntOp $R0 $R0 - 1
    StrCpy $R2 "$R1" 1 $R0
    StrCmp $R2 "." friday_bare_dot friday_bare_back
  friday_bare_dot:
  StrCpy $R2 "$R1" "" $R0
  StrCpy $R3 "$R2" 9
  ${If} $R2 == ".bak"
  ${OrIf} $R2 == ".part"
  ${OrIf} $R2 == ".partial"
  ${OrIf} $R2 == ".tmp"
  ${OrIf} $R2 == ".stale"
  ${OrIf} $R2 == ".swap"
  ${OrIf} $R3 == ".corrupt-"
    ${If} $R0 != 0
      StrCpy $R1 "$R1" $R0
      ; "root.json.4120.7.tmp": the numbers of the program and of the write go too, at most two.
      Call un.FridayDropNumber
      Call un.FridayDropNumber
    ${EndIf}
  ${EndIf}
  friday_bare_done:
  Pop $R3
  Pop $R2
  Pop $R0
FunctionEnd

; Erase all of an owned folder that must not go whole (it holds files of the owner's he keeps, or FRIDAY Test): every entry at the
; top of it that is FRIDAY's own goes, and FRIDAY Test's data folder too unless FRIDAY Test is installed there (TestApp) or an
; update set its profile aside (profiles\.test-keep-*). Any other entry stays. The names are read first and removed after the
; list is closed: they wait on the NSIS stack above an empty marker. $FridayUnPath is saved and restored.
Function un.FridayEraseOwnData
  Push $R0
  Push $R1
  Push $R2
  Push $FridayUnPath
  StrCpy $R2 ""
  Push $R2
  FindFirst $R0 $R1 "$FridayUnRoot\*.*"
  friday_erase_next:
    StrCmp $R1 "" friday_erase_listed
    ${If} $R1 != "."
    ${AndIf} $R1 != ".."
    ${AndIf} $R1 != "App"
    ${AndIf} $R1 != "TestApp"
      StrCpy $FridayUnPath "$R1"
      Call un.FridayIsOwnName
      StrCpy $R2 "$FridayUnPath"
      ${If} $R1 == "profiles"
        ${If} ${FileExists} "$FridayUnRoot\TestApp\FRIDAY.exe"
        ${OrIf} $FridayUnTestKeep == "1"
          ; FRIDAY Test's profiles stay.
          StrCpy $R2 "0"
        ${EndIf}
      ${EndIf}
      ${If} $R2 == "1"
        Push $R1
      ${EndIf}
    ${EndIf}
    FindNext $R0 $R1
    Goto friday_erase_next
  friday_erase_listed:
  FindClose $R0
  friday_erase_one:
    Pop $FridayUnPath
    StrCmp $FridayUnPath "" friday_erase_done
    Call un.FridayEraseOne
    Goto friday_erase_one
  friday_erase_done:
  Pop $FridayUnPath
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

; After an owned folder was deleted: whatever is still in it, except the program folders (the sweeper takes App once this
; uninstaller has exited; TestApp and, with it, profiles belong to FRIDAY Test), is added to $FridayUnKept by name.
; In: $FridayUnRoot. Out: $FridayUnTestKeep "1" when <root>\profiles holds a .test-keep-* folder: FRIDAY Test's profile, set
; aside by an update that was cut off before it put it back. It is never deleted. Read only.
Function un.FridayHasTestKeep
  Push $R0
  Push $R1
  Push $R2
  StrCpy $FridayUnTestKeep "0"
  FindFirst $R0 $R1 "$FridayUnRoot\profiles\*.*"
  friday_keep_next:
    StrCmp $R1 "" friday_keep_done
    StrCpy $R2 "$R1" 11
    ${If} $R2 == ".test-keep-"
      StrCpy $FridayUnTestKeep "1"
    ${EndIf}
    FindNext $R0 $R1
    Goto friday_keep_next
  friday_keep_done:
  FindClose $R0
  Pop $R2
  Pop $R1
  Pop $R0
FunctionEnd

Function un.FridayRootLeftovers
  Push $R0
  Push $R1
  Push $FridayUnPath
  ${If} ${FileExists} "$FridayUnRoot\*.*"
    FindFirst $R0 $R1 "$FridayUnRoot\*.*"
    friday_left_next:
      StrCmp $R1 "" friday_left_done
      ${If} $R1 != "."
      ${AndIf} $R1 != ".."
      ${AndIf} $R1 != "App"
      ${AndIf} $R1 != "TestApp"
        StrCpy $FridayUnPath "$R1"
        Call un.FridayIsOwnName
        ${If} $FridayUnPath == "1"
          ; One of FRIDAY's own names that is still there: FRIDAY Test's profile stays by design, anything else was held open.
          StrCpy $FridayUnPath "1"
          ${If} $R1 == "profiles"
            ${If} ${FileExists} "$FridayUnRoot\TestApp\FRIDAY.exe"
            ${OrIf} $FridayUnTestKeep == "1"
              StrCpy $FridayUnPath "0"
            ${EndIf}
          ${EndIf}
          ${If} $FridayUnPath == "1"
            StrCpy $FridayUnKept "$FridayUnKept $R1 (still in use),"
            ; After a named erase the sweeper and the next sign-in take exactly these ("|" cannot stand in a Windows name). A
            ; whole folder goes as a whole, and one with a link that could not be removed is never handed on.
            ${If} $FridayUnWhole != "1"
            ${AndIf} $FridayUnLinkSafe == "1"
              ; NSIS cuts a text at 8192 characters, and a path that was cut short names another folder: what would not fit any
              ; more is only named to the owner, never handed on.
              StrLen $FridayUnPath "$FridayUnMoreLines"
              ${If} $FridayUnPath < 6000
                StrCpy $FridayUnMore "$FridayUnMore$FridayUnRoot\$R1|"
                ; Two steps: "$FridayUnMoreLinestree" would read as one longer variable name.
                StrCpy $FridayUnPath "tree|$FridayUnRoot\$R1$\r$\n"
                StrCpy $FridayUnMoreLines "$FridayUnMoreLines$FridayUnPath"
              ${EndIf}
            ${EndIf}
          ${EndIf}
        ${Else}
          ${If} $FridayUnWhole == "1"
            ; The whole folder was removed: what is still here was held open by a program, never left on purpose.
            StrCpy $FridayUnKept "$FridayUnKept $R1 (still in use),"
          ${Else}
            ; Not FRIDAY's: never deleted, always named.
            StrCpy $FridayUnKept "$FridayUnKept $R1 (not FRIDAY's),"
          ${EndIf}
        ${EndIf}
      ${EndIf}
      FindNext $R0 $R1
      Goto friday_left_next
    friday_left_done:
    FindClose $R0
  ${EndIf}
  Pop $FridayUnPath
  Pop $R1
  Pop $R0
FunctionEnd

Function un.FridayFolderStamp
  !insertmacro FridayFolderStampBody "$FridayUnStamp"
FunctionEnd

; In and out: $FridayUnSkel (FridayIsSkeletonBody).
Function un.FridayIsSkeleton
  !insertmacro FridayIsSkeletonBody "$FridayUnSkel"
FunctionEnd

; In: $FridayUnPath a folder. Out: $FridayUnPath "1" when Setup marked that folder as FRIDAY's own: the registry value OwnedRoot
; (written by customInstall) names it, both written the way Windows spells them; else "0". $R0 is saved and restored.
Function un.FridayIsMarkedRoot
  Push $R0
  Call un.FridayNormalizePath
  StrCpy $R0 "$FridayUnPath"
  ReadRegStr $FridayUnPath HKCU "Software\FRIDAY" "OwnedRoot"
  Call un.FridayNormalizePath
  ${If} $R0 != ""
  ${AndIf} $FridayUnPath == "$R0"
    StrCpy $FridayUnPath "1"
  ${Else}
    StrCpy $FridayUnPath "0"
  ${EndIf}
  Pop $R0
FunctionEnd

; In: $FridayUnPath a folder and $R0 the normalised FRIDAY folder (the caller's). Out: $FridayUnPath "1" when that folder,
; written the way Windows spells it, is the FRIDAY folder or lies inside it (a Documents folder moved into it), else "0". A
; folder Windows cannot place is never equal.
Function un.FridayIsRoot
  Push $R1
  Call un.FridayNormalizePath
  ${If} $FridayUnPath != ""
    StrLen $R1 "$R0\"
    StrCpy $R1 "$FridayUnPath\" $R1
    ${If} $R1 == "$R0\"
      StrCpy $FridayUnPath "1"
    ${Else}
      StrCpy $FridayUnPath "0"
    ${EndIf}
  ${Else}
    StrCpy $FridayUnPath "0"
  ${EndIf}
  Pop $R1
FunctionEnd

; In: $R0 the normalised FRIDAY folder (the caller's). Out: $FridayUnPath "1" when it is the root of a network share
; ("\\server\share", nothing below it) or lies inside the Windows folder, else "0".
Function un.FridayRootIsShareOrWindows
  Push $R1
  Push $R2
  Push $R3
  StrCpy $FridayUnPath "0"
  StrLen $R1 "$WINDIR\"
  StrCpy $R1 "$R0\" $R1
  ${If} $R1 == "$WINDIR\"
    StrCpy $FridayUnPath "1"
  ${EndIf}
  StrCpy $R1 "$R0" 2
  ${If} $R1 == "\\"
    ; One separator after the server's name: the share itself. A second one: a folder in it.
    StrCpy $R1 2
    StrCpy $R3 0
    friday_share_next:
      StrCpy $R2 "$R0" 1 $R1
      StrCmp $R2 "" friday_share_done
      IntOp $R1 $R1 + 1
      ${If} $R2 == "\"
        IntOp $R3 $R3 + 1
      ${EndIf}
      Goto friday_share_next
    friday_share_done:
    ${If} $R3 == 0
    ${OrIf} $R3 == 1
      StrCpy $FridayUnPath "1"
    ${EndIf}
  ${EndIf}
  Pop $R3
  Pop $R2
  Pop $R1
FunctionEnd

; In: $R0 the normalised FRIDAY folder (the caller's). Out: $FridayUnPath "1" when it is the user's profile, the folder
; that holds the profile, or the Documents, Desktop, Roaming or Local application data folder, the Downloads, Pictures,
; Music, Videos or OneDrive folder of the profile, or the ProgramData or Public folder, each compared after it
; is normalised too (so a junction that leads to one of them matches). $R1 is saved and restored.
Function un.FridayRootIsShellFolder
  Push $R1
  StrCpy $R1 "0"
  StrCpy $FridayUnPath "$PROFILE"
  Call un.FridayIsRoot
  ${If} $FridayUnPath == "1"
    StrCpy $R1 "1"
  ${EndIf}
  StrCpy $FridayUnPath "$PROFILE\.."
  Call un.FridayIsRoot
  ${If} $FridayUnPath == "1"
    StrCpy $R1 "1"
  ${EndIf}
  StrCpy $FridayUnPath "$DOCUMENTS"
  Call un.FridayIsRoot
  ${If} $FridayUnPath == "1"
    StrCpy $R1 "1"
  ${EndIf}
  StrCpy $FridayUnPath "$DESKTOP"
  Call un.FridayIsRoot
  ${If} $FridayUnPath == "1"
    StrCpy $R1 "1"
  ${EndIf}
  StrCpy $FridayUnPath "$APPDATA"
  Call un.FridayIsRoot
  ${If} $FridayUnPath == "1"
    StrCpy $R1 "1"
  ${EndIf}
  StrCpy $FridayUnPath "$LOCALAPPDATA"
  Call un.FridayIsRoot
  ${If} $FridayUnPath == "1"
    StrCpy $R1 "1"
  ${EndIf}
  StrCpy $FridayUnPath "$PROFILE\Downloads"
  Call un.FridayIsRoot
  ${If} $FridayUnPath == "1"
    StrCpy $R1 "1"
  ${EndIf}
  StrCpy $FridayUnPath "$PROFILE\Pictures"
  Call un.FridayIsRoot
  ${If} $FridayUnPath == "1"
    StrCpy $R1 "1"
  ${EndIf}
  StrCpy $FridayUnPath "$PROFILE\Music"
  Call un.FridayIsRoot
  ${If} $FridayUnPath == "1"
    StrCpy $R1 "1"
  ${EndIf}
  StrCpy $FridayUnPath "$PROFILE\Videos"
  Call un.FridayIsRoot
  ${If} $FridayUnPath == "1"
    StrCpy $R1 "1"
  ${EndIf}
  StrCpy $FridayUnPath "$PROFILE\OneDrive"
  Call un.FridayIsRoot
  ${If} $FridayUnPath == "1"
    StrCpy $R1 "1"
  ${EndIf}
  ReadEnvStr $FridayUnPath "ProgramData"
  Call un.FridayIsRoot
  ${If} $FridayUnPath == "1"
    StrCpy $R1 "1"
  ${EndIf}
  ReadEnvStr $FridayUnPath "PUBLIC"
  Call un.FridayIsRoot
  ${If} $FridayUnPath == "1"
    StrCpy $R1 "1"
  ${EndIf}
  StrCpy $FridayUnPath "$R1"
  Pop $R1
FunctionEnd

; The FRIDAY folder named by $FridayUnRoot is never one this uninstaller may release or delete when, written the way
; Windows really spells it (junctions followed), it is a whole drive, the user's profile, the Windows folder, a Program
; Files folder, or a folder that lies above the parent of the program folder (the program folder is "<root>\App", so the
; root can be that parent and nothing higher). It is then cleared to "": the program folder is still removed, the
; pointer is left for the owner to correct, and nothing outside it is touched. The profile, the folder that holds it and
; the Documents, Desktop and application data folders are refused the same way. A path Windows cannot place is kept in
; keep mode (the data guard counts an unknown path as inside and moves it out) and refused in delete mode. A stale or
; edited pointer to any other folder is judged by its mark, below. Runs in both modes, on the normalised pointer, so
; "D:\\", "D:\.", "\\?\D:\" and a junction
; to any of them read the same.
; In and out: $FridayUnRoot. Reads $FridayUnMode. The scratch registers $R0-$R3 are saved and restored.
; OWNERSHIP BY PROOF (out: $FridayUnProven). Setup and the build put runtime, models, logs and often a source checkout into the
; folder before the first install, so it is never empty and never marked OwnedRoot (an adopted folder), and Delete all then
; removed only the program folder. The folder is still FRIDAY's install folder when everything below holds: FRIDAY (not FRIDAY
; Test) is the program here, the folder, the registered pointer and the parent of THIS program folder are one folder, FRIDAY's
; program or its uninstaller is in that program folder, Setup's own record (AdoptedRoot or OwnedRoot) names the folder, and
; neither the folder nor the pointer nor the program folder's parent is a link. It is never a drive or a shell folder (refused by
; the caller before this runs). Proven is only the right to ASK: the folder goes whole only after the explicit confirmation
; (FridayUnConfirmRoot) that lists the files FRIDAY did not make. Keep data never reads this: it removes only App.
; In: $R0 the normalised FRIDAY folder and $R1 the normalised parent of the program folder (the caller's), $FridayUnOwned.
Function un.FridayProveRoot
  Push $R2
  Push $R3
  Push $FridayUnPath
  StrCpy $FridayUnProven "0"
  ${If} $FridayUnOwned != "1"
  ${AndIf} "${PRODUCT_NAME}" != "FRIDAY Test"
  ${AndIf} $R0 == "$R1"
    ReadRegStr $FridayUnPath HKCU "Software\FRIDAY" "WorkspacePath"
    Call un.FridayNormalizePath
    ${If} $FridayUnPath == "$R0"
      StrCpy $R2 "0"
      ReadRegStr $FridayUnPath HKCU "Software\FRIDAY" "AdoptedRoot"
      Call un.FridayNormalizePath
      ${If} $FridayUnPath == "$R0"
        StrCpy $R2 "1"
      ${EndIf}
      ReadRegStr $FridayUnPath HKCU "Software\FRIDAY" "OwnedRoot"
      Call un.FridayNormalizePath
      ${If} $FridayUnPath == "$R0"
        StrCpy $R2 "1"
      ${EndIf}
      ${If} $R2 == "1"
        ${If} ${FileExists} "$INSTDIR\FRIDAY.exe"
          StrCpy $FridayUnProven "1"
        ${EndIf}
        ${If} ${FileExists} "$INSTDIR\Uninstall ${PRODUCT_FILENAME}.exe"
          StrCpy $FridayUnProven "1"
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${EndIf}
  ${If} $FridayUnProven == "1"
    StrCpy $FridayUnPath "$FridayUnRoot"
    Call un.FridayIsLink
    StrCpy $R3 "$FridayUnPath"
    ReadRegStr $FridayUnPath HKCU "Software\FRIDAY" "WorkspacePath"
    Call un.FridayIsLink
    StrCpy $R3 "$R3$FridayUnPath"
    StrCpy $FridayUnPath "$INSTDIR\.."
    Call un.FridayIsLink
    StrCpy $R3 "$R3$FridayUnPath"
    ${If} $R3 != "000"
      DetailPrint "The FRIDAY folder:"
      DetailPrint "  $FridayUnRoot"
      DetailPrint "is reached through a junction or a symbolic link:"
      DetailPrint "it is never deleted as a whole."
      StrCpy $FridayUnProven "0"
    ${EndIf}
  ${EndIf}
  Pop $FridayUnPath
  Pop $R3
  Pop $R2
FunctionEnd

; Ownership (out: $FridayUnOwned): "1" when the folder is the one OwnedRoot names, the mark Setup writes for a folder it made or
; found to be FRIDAY's own, and the pointer and the parent of this program folder name it too, none of the four through a
; link. Delete mode removes the whole folder only then; any other folder (adopted, left by an older Setup, reached through a
; link) is not refused but loses only FRIDAY's own data folders, and the folder itself stays. A refused folder in delete mode
; sets $FridayUnRefused: nothing is deleted and the pointer is kept.
Function un.FridayRefuseUnsafeRoot
  StrCpy $FridayUnOwned "0"
  StrCpy $FridayUnProven "0"
  ${If} $FridayUnRoot != ""
    Push $R0
    Push $R1
    Push $R2
    Push $R3
    StrCpy $FridayUnPath "$FridayUnRoot"
    Call un.FridayNormalizePath
    StrCpy $R0 "$FridayUnPath"
    StrCpy $FridayUnPath "$INSTDIR\.."
    Call un.FridayNormalizePath
    StrCpy $R1 "$FridayUnPath"
    StrCpy $R3 ""
    ${If} $R0 == ""
      ${If} $FridayUnMode == "delete"
        StrCpy $R3 "a folder Windows cannot place"
      ${EndIf}
    ${Else}
      StrLen $R2 "$R0"
      ${If} $R2 == 1
      ${OrIf} $R2 == 2
      ${OrIf} $R2 == 3
      ${OrIf} $R0 == "$PROFILE"
      ${OrIf} $R0 == "$WINDIR"
      ${OrIf} $R0 == "$PROGRAMFILES"
      ${OrIf} $R0 == "$PROGRAMFILES64"
        StrCpy $R3 "a whole drive or a system folder"
      ${Else}
        Call un.FridayRootIsShareOrWindows
        ${If} $FridayUnPath == "1"
          StrCpy $R3 "a whole network share or a folder inside Windows"
        ${EndIf}
        Call un.FridayRootIsShellFolder
        ${If} $FridayUnPath == "1"
          StrCpy $R3 "the profile, the folder that holds it, or a Documents, Downloads, Pictures, Music, Videos, Desktop, OneDrive, ProgramData, Public or application data folder, or it holds one of them"
        ${Else}
          ${If} $R1 == ""
            ${If} $FridayUnMode == "delete"
              StrCpy $R3 "a folder whose place relative to the program folder Windows cannot tell"
            ${EndIf}
          ${Else}
            ; Delete mode erases the whole folder only when FRIDAY marked it as its own (Setup writes OwnedRoot for a
            ; folder it made, found empty or recognised as FRIDAY's). Being the parent of the program folder, or holding
            ; a database folder, is not a mark: Downloads, a project or a synced folder adopted as the root would have
            ; both after the first run. Without the mark the folder is kept; customUnInstall removes only FRIDAY's own
            ; data folders from it.
            ; The mark, the registered folder and the parent of THIS program folder must all be one folder: the app and the
            ; CMD script rewrite WorkspacePath without touching OwnedRoot, and an uninstaller that lives somewhere else
            ; is not the owner of that folder. Compared here, before $R1 is shortened below.
            StrCpy $FridayUnPath "$R0"
            Call un.FridayIsMarkedRoot
            ${If} $FridayUnPath == "1"
            ${AndIf} $R0 == "$R1"
              ReadRegStr $FridayUnPath HKCU "Software\FRIDAY" "WorkspacePath"
              Call un.FridayNormalizePath
              ${If} $FridayUnPath == "$R0"
                StrCpy $FridayUnOwned "1"
              ${EndIf}
            ${EndIf}
            ; The mark carries the folder's creation time, volume and file index (OwnedRootStamp, written with it). Where a stamp
            ; exists it is read and compared again here, and a folder that no longer matches it (made again, moved, restored
            ; from a backup) is not owned: the uninstall then removes only FRIDAY's named data folders, which fails closed.
            ${If} $FridayUnOwned == "1"
              ReadRegStr $R2 HKCU "Software\FRIDAY" "OwnedRootStamp"
              ${If} $R2 != ""
                StrCpy $FridayUnStamp "$R0"
                Call un.FridayFolderStamp
                ${If} $FridayUnStamp != "$R2"
                  DetailPrint "The FRIDAY folder:"
                  DetailPrint "  $FridayUnRoot"
                  DetailPrint "is not the folder Setup marked (its creation stamp"
                  DetailPrint "differs): it is never deleted as a whole."
                  StrCpy $FridayUnOwned "0"
                ${EndIf}
              ${EndIf}
            ${EndIf}
            ; A whole-folder delete never goes through a junction or a symbolic link. The four names above are compared as
            ; the folders they really are, so a link named D:\FRIDAY that leads to the owner's project reads as FRIDAY's own
            ; folder and the project would be erased. The pointer, the mark, the registered folder and the parent of this
            ; program folder must each be a plain folder, checked on the name as written. A link ABOVE them is fine: the
            ; folder itself is still the one Setup made.
            ${If} $FridayUnOwned == "1"
              StrCpy $FridayUnPath "$FridayUnRoot"
              Call un.FridayIsLink
              StrCpy $R2 "$FridayUnPath"
              ReadRegStr $FridayUnPath HKCU "Software\FRIDAY" "OwnedRoot"
              Call un.FridayIsLink
              StrCpy $R2 "$R2$FridayUnPath"
              ReadRegStr $FridayUnPath HKCU "Software\FRIDAY" "WorkspacePath"
              Call un.FridayIsLink
              StrCpy $R2 "$R2$FridayUnPath"
              StrCpy $FridayUnPath "$INSTDIR\.."
              Call un.FridayIsLink
              StrCpy $R2 "$R2$FridayUnPath"
              ${If} $R2 != "0000"
                DetailPrint "The FRIDAY folder:"
                DetailPrint "  $FridayUnRoot"
                DetailPrint "is reached through a junction or a symbolic link:"
                DetailPrint "it is never deleted as a whole."
                StrCpy $FridayUnOwned "0"
              ${EndIf}
            ${EndIf}
            ; Ownership by proof (see un.FridayProveRoot): sets $FridayUnProven; never replaces the mark.
            Call un.FridayProveRoot
            ; The root is above the parent of the program folder when that parent starts with "<root>\".
            StrLen $R2 "$R0\"
            StrCpy $R1 "$R1" $R2
            ${If} "$R1" == "$R0\"
              StrCpy $R3 "a folder above the parent of the program folder"
            ${EndIf}
          ${EndIf}
        ${EndIf}
      ${EndIf}
    ${EndIf}
    ${If} $R3 != ""
      DetailPrint "The registered FRIDAY folder:"
      DetailPrint "  $FridayUnRoot"
      DetailPrint "It is never deleted or released, because it is:"
      StrCpy $FridayUnWrap "$R3"
      Call un.FridayDetailWrap
      ${If} $FridayUnMode == "delete"
        StrCpy $FridayUnRefused "1"
      ${EndIf}
      StrCpy $FridayUnRoot ""
      StrCpy $FridayUnOwned "0"
    ${Else}
      ; Everything after this works on the folder as Windows spells it: no trailing backslash to break a quoted argument,
      ; no short name, no junction between the pointer and the folder that is really deleted.
      ${If} $R0 != ""
        StrCpy $FridayUnRoot "$R0"
      ${EndIf}
      ; A proven folder the owner confirmed whole (the question that listed the files FRIDAY did not make, or /DELETEROOT
      ; after the in-app confirmation) is owned for this uninstall: every later step already knows how to delete an owned folder.
      ${If} $FridayUnProven == "1"
      ${AndIf} $FridayUnConfirmRoot == "1"
      ${AndIf} $FridayUnMode == "delete"
        StrCpy $FridayUnOwned "1"
      ${EndIf}
    ${EndIf}
    Pop $R3
    Pop $R2
    Pop $R1
    Pop $R0
  ${EndIf}
FunctionEnd

; The ownership customUnInstall will find for $FridayUnRoot (the same test, un.FridayRefuseUnsafeRoot, run as for a delete), so
; the uninstall page says what will really happen. Out: $FridayUnOwned. $FridayUnRoot, $FridayUnMode and $FridayUnRefused stay
; exactly as they were.
Function un.FridayProbeOwned
  Push $FridayUnRoot
  Push $FridayUnMode
  Push $FridayUnRefused
  StrCpy $FridayUnMode "delete"
  StrCpy $FridayUnRefused "0"
  Call un.FridayRefuseUnsafeRoot
  StrCpy $FridayUnProbeRefused "$FridayUnRefused"
  Pop $FridayUnRefused
  Pop $FridayUnMode
  Pop $FridayUnRoot
FunctionEnd
!endif

; One step of the search for a free name for the folder that takes the data out of the program folder: when the name
; chosen so far is already taken (by a folder or a file), the next candidate is tried. Called in order, so the data
; never goes into, over or beside-and-merged with a folder that exists.
!macro FridayPreservedProbe Suffix
  ${If} ${FileExists} "$4"
    StrCpy $4 "$PROFILE\FRIDAY${Suffix}"
  ${EndIf}
!macroend

; Delete mode in a folder FRIDAY did not mark: one of FRIDAY's own data folders, removed by name. The folder itself and
; everything else in it stay. A folder that was already there when the owner adopted the root (AdoptedPreexisting, written by
; Setup) is the owner's and stays, and a folder that is a junction or a symbolic link is never followed or deleted through
; (GetFileAttributesW, bit 0x400; a folder that does not exist reads as -1 and is skipped too).
!macro FridayUnOwnFolder Name
  StrCpy $FridayUnPath "${Name}"
  Call un.FridayRemoveOwnFolder
!macroend

; Programs and models outside the FRIDAY folder that FRIDAY finds and uses where they are (RUNTIMES[].outside in
; electron/friday-contract.cjs, held equal by core/__tests__/uninstall-contract.test.ts). Other programs may use them: an erase
; never touches them, and names the ones that are there.
!macro FridayUnOutsidePrograms Action
  !insertmacro ${Action} "$LOCALAPPDATA\Programs\Python" "Python"
  !insertmacro ${Action} "$PROGRAMFILES64\nodejs" "Node.js"
  !insertmacro ${Action} "$LOCALAPPDATA\Microsoft\WinGet" "FFmpeg"
  !insertmacro ${Action} "$LOCALAPPDATA\ms-playwright" "Browser for web tasks"
  !insertmacro ${Action} "$PROFILE\.ollama\models" "Models of Ollama"
  !insertmacro ${Action} "$PROFILE\.cache\huggingface" "Models from Hugging Face"
  !insertmacro ${Action} "$LOCALAPPDATA\Programs\Ollama" "Ollama"
  !insertmacro ${Action} "$PROGRAMFILES64\Tesseract-OCR" "Tesseract"
  !insertmacro ${Action} "$PROGRAMFILES64\Git" "Git"
  !insertmacro ${Action} "$APPDATA\npm" "Tools installed with npm"
!macroend

!macro FridayUnNameOutside Folder Label
  ${If} ${FileExists} "${Folder}\*.*"
    DetailPrint "Not FRIDAY's, so it stays: ${Label}"
    DetailPrint "  ${Folder}"
  ${EndIf}
!macroend

; The footer of both wizards shows the four-part public version, as Apps & Features does (the stock line has the npm SemVer).
!macro customHeader
  BrandingText "${PRODUCT_NAME} ${FRIDAY_DISPLAY_VERSION}"
!macroend

!macro customUnInit
  ; THE PROGRAM FOLDER IS CHECKED FIRST. electron-builder removes "$INSTDIR" with RMDir /r, and this script removes
  ; "$INSTDIR\runtime" and "$INSTDIR\resources\app.asar.unpacked" before that. None of it runs for a folder that is not a
  ; FRIDAY program folder: $INSTDIR must end in \App (\TestApp for FRIDAY Test) and hold FRIDAY.exe or the uninstaller, which also rules out an
  ; empty value, a whole drive and a user folder. A refusal ends the uninstall with exit code 2 and removes nothing.
  StrCpy $0 "$INSTDIR" "" ${FRIDAY_APP_TAIL}
  ${If} $INSTDIR == ""
  ${OrIf} $0 != "\${FRIDAY_APP_DIR}"
    StrCpy $0 "bad"
  ${Else}
    ; A broken installation (an antivirus took FRIDAY.exe) must still be removable: the program or the uninstaller itself
    ; proves the folder, and electron-builder reads an exit code of 2 from the old uninstaller as a failed update.
    StrCpy $0 "bad"
    ${If} ${FileExists} "$INSTDIR\FRIDAY.exe"
    ${OrIf} ${FileExists} "$INSTDIR\Uninstall ${PRODUCT_FILENAME}.exe"
      StrCpy $0 "ok"
    ${EndIf}
  ${EndIf}
  ${If} $0 == "bad"
    MessageBox MB_ICONSTOP "FRIDAY could not confirm that this is its own program folder:$\r$\n$INSTDIR$\r$\n$\r$\nIt must end in \${FRIDAY_APP_DIR} and hold FRIDAY.exe or its uninstaller. The uninstall was stopped and nothing was removed." /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
  ; Default for every path, including a silent uninstall and the uninstaller
  ; that a reinstall/upgrade runs first: KEEP the data.
  StrCpy $FridayUnMode "keep"
  StrCpy $FridayUnWipeSource "0"
  StrCpy $FridayUnOwned "0"
  StrCpy $FridayUnProven "0"
  StrCpy $FridayUnConfirmRoot "0"
  StrCpy $FridayUnKeepOthers "1"
  StrCpy $FridayUnRefused "0"
  StrCpy $FridayUnLinkSafe "1"
  ReadRegStr $FridayUnRoot HKCU "Software\FRIDAY" "WorkspacePath"
  ; A pointer that names the program's own files (<root>\App\resources) is corrected to <root> before anything reads it.
  Call un.FridayRepairPointer
  ${If} ${Silent}
    ; /DELETEROOT: the whole folder of a proven FRIDAY install, confirmed in the app. Honoured only when the registry proves
    ; the folder (un.FridayProveRoot), and only for FRIDAY. It is read first so the plain /DELETEDATA test below stays as it was.
    Call un.FridayDetectRootSwitch
    ${If} $R2 == "1"
    ${AndIf} "${PRODUCT_NAME}" != "FRIDAY Test"
      StrCpy $FridayUnMode "delete"
      StrCpy $FridayUnConfirmRoot "1"
      DetailPrint "Silent uninstall with /DELETEROOT - deleting the whole"
      DetailPrint "FRIDAY folder (when it is provably FRIDAY's):"
      DetailPrint "  $FridayUnRoot"
    ${EndIf}
    Call un.FridayDetectDeleteSwitch
    ${If} $R2 == "1"
    ${AndIf} "${PRODUCT_NAME}" != "FRIDAY Test"
      StrCpy $FridayUnMode "delete"
      DetailPrint "Silent uninstall with /DELETEDATA - deleting all"
      DetailPrint "FRIDAY data:"
      DetailPrint "  $FridayUnRoot"
    ${Else}
      ${If} $FridayUnMode != "delete"
        DetailPrint "Silent uninstall - keeping the FRIDAY data folder:"
        DetailPrint "  $FridayUnRoot"
      ${EndIf}
    ${EndIf}
    ; Two answers the in-app uninstall hands over after a question of their own each. Without them a silent erase keeps the source
    ; code of a source folder, and the files and folders FRIDAY did not make.
    ${If} $FridayUnMode == "delete"
      StrCpy $FridayUnPath "/DELETESOURCE"
      Call un.FridayHasSwitch
      ${If} $FridayUnPath == "1"
        StrCpy $FridayUnWipeSource "1"
      ${EndIf}
      StrCpy $FridayUnPath "/DELETEOTHERS"
      Call un.FridayHasSwitch
      ${If} $FridayUnPath == "1"
        StrCpy $FridayUnKeepOthers "0"
      ${EndIf}
    ${EndIf}
  ${EndIf}
!macroend

!macro customUnInstall
  ; $DOCUMENTS, $DESKTOP and $APPDATA below are the user's own, whatever mode the stock uninstaller left the shell in.
  SetShellVarContext current
  ; electron-builder's uninstaller closes the app only in the wizard (a silent uninstall skips the check), so a silent
  ; uninstall of a running FRIDAY removed what it could, then dropped the Apps & Features entry with files still in use. The
  ; same check now runs first: FRIDAY is closed, or the uninstall ends with exit code 2 before anything is removed. An
  ; update's old uninstaller is not asked: Setup closed FRIDAY before it started that uninstaller.
  ${If} ${Silent}
  ${AndIfNot} ${isUpdated}
    Call un.checkAppRunning
  ${EndIf}
  StrCpy $FridayUnOwned "0"
  StrCpy $FridayUnRefused "0"
  ; Re-read the pointer: a custom page may not have run (silent/upgrade path).
  ${If} $FridayUnRoot == ""
    ReadRegStr $FridayUnRoot HKCU "Software\FRIDAY" "WorkspacePath"
  ${EndIf}
  ; ONE ROOT MODEL: the program folder is "<root>\App". When the pointer is
  ; missing (registry wiped by hand) the root is still recoverable from the
  ; folder the uninstaller is running from — never guessed anywhere else.
  ${If} $FridayUnRoot == ""
    StrCpy $0 "$INSTDIR" "" ${FRIDAY_APP_TAIL}
    ${If} $0 == "\${FRIDAY_APP_DIR}"
      StrCpy $FridayUnRoot "$INSTDIR" ${FRIDAY_APP_TAIL}
    ${EndIf}
  ${EndIf}
  ; The same one-root rule for a pointer that names the program's own files (<root>\App\resources, or App itself without
  ; data in it): it is corrected to <root> here too (a silent run never showed the page), before the refusal tests, the
  ; keep guard and every delete read it.
  StrCpy $FridayUnLinkSafe "1"
  StrCpy $FridayUnGone "0"
  StrCpy $FridayUnMore ""
  StrCpy $FridayUnMoreLines ""
  StrCpy $FridayUnForget ""
  Call un.FridayRepairPointer

  ; A whole drive ("D:\", "D:") is never a FRIDAY folder to release or delete, whatever an old pointer says: that
  ; would empty the drive. The program folder is still removed; the pointer is left for the owner to correct.
  StrLen $0 "$FridayUnRoot"
  ${If} $0 == 1
  ${OrIf} $0 == 2
  ${OrIf} $0 == 3
    DetailPrint "The registered FRIDAY folder:"
    DetailPrint "  $FridayUnRoot"
    DetailPrint "is a whole drive: it is never deleted or released."
    ${If} $FridayUnMode == "delete"
      StrCpy $FridayUnRefused "1"
    ${EndIf}
    StrCpy $FridayUnRoot ""
  ${EndIf}
  ; The same test on the pointer as Windows really spells it (junctions followed, "D:\\", "D:\." and "\\?\D:\" read as
  ; the drive they are), plus the profile, the Windows and Program Files folders and any folder above the program
  ; folder's parent. In both modes, before anything is stopped, moved or deleted.
  Call un.FridayRefuseUnsafeRoot

  ; electron-builder's own --delete-app-data switch removes %APPDATA%\<product> after this macro, with no check of its own.
  ; When that folder is (or holds, or is reached through a link to) the FRIDAY folder, the uninstall stops here, before
  ; anything is stopped, moved or deleted, with exit code 2. Elsewhere the switch removes only that app-data folder.
  Call un.FridayHasDeleteAppData
  ${If} $FridayUnPath == "1"
  ${AndIf} ${FileExists} "$APPDATA\${PRODUCT_FILENAME}\*.*"
    StrCpy $FridayUnPath "$APPDATA\${PRODUCT_FILENAME}"
    Call un.FridayMaySweep
    ${If} $FridayUnPath != "1"
      MessageBox MB_ICONSTOP "--delete-app-data would delete $APPDATA\${PRODUCT_FILENAME}, which is or holds your FRIDAY folder. Nothing was removed.$\r$\nRun the uninstaller again without --delete-app-data." /SD IDOK
      SetErrorLevel 2
      Abort
    ${EndIf}
  ${EndIf}

  ${If} $FridayUnMode != "delete"
    StrCpy $FridayUnMode "keep"
  ${EndIf}

  ; A registered folder that is the program folder or lies inside it (an older build or a silent install wrote such a
  ; pointer) is never deleted as FRIDAY's folder: the stock uninstaller's RMDir /r $INSTDIR would erase it anyway and leave
  ; the pointer naming a folder that is gone. Delete all is refused for it, and the keep guard below moves its data out
  ; and points WorkspacePath at the new place, exactly as a keep-uninstall does.
  ${If} $FridayUnMode == "delete"
  ${AndIf} $FridayUnRoot != ""
    StrCpy $FridayUnPath "$FridayUnRoot"
    Call un.FridayNormalizePath
    StrCpy $5 "$FridayUnPath"
    StrCpy $FridayUnPath "$INSTDIR"
    Call un.FridayNormalizePath
    StrCpy $6 "$FridayUnPath"
    ${If} $5 != ""
    ${AndIf} $6 != ""
      StrLen $2 "$6\"
      StrCpy $3 "$5" $2
      ${If} "$5" == "$6"
      ${OrIf} "$3" == "$6\"
        DetailPrint "The registered FRIDAY folder:"
        DetailPrint "  $FridayUnRoot"
        DetailPrint "is inside the program folder: it is not deleted,"
        DetailPrint "its data is moved out and kept."
        StrCpy $FridayUnRefused "1"
        StrCpy $FridayUnMode "keep"
      ${EndIf}
    ${EndIf}
  ${EndIf}

  ; KEEP MODE CONTRACT: a keep-uninstall removes $INSTDIR (= <root>\App) and, at the very end, empties FRIDAY's caches and
  ; scratch folders (cache, .cache, temporary), which FRIDAY makes again. Every other sibling under <root> — database, memory,
  ; models, agents, skills, plugins, workflows, config, credentials — is left byte-for-byte untouched.

  ; NOTHING MAY START FRIDAY AGAIN WHILE SHE IS REMOVED. Scheduled tasks, services, sign-in entries and Startup shortcuts that
  ; point into the program folder are stopped and removed first; when an owned folder is erased, also those that point at
  ; FRIDAY's own folders in it. FRIDAY makes only a sign-in entry herself: the others are what a tool or the owner made for her.
  ; What needs administrator rights is named in the log. Then, for a keep, the programs FRIDAY runs out of the folder (her
  ; Python, engines and model runners) are closed too; an erase closes everything in the folder further down.
  ${IfNot} ${isUpdated}
  ${AndIf} ${FileExists} "$INSTDIR\resources\installer\build\uninstall-steps.ps1"
    DetailPrint "Removing FRIDAY's start-up entries, scheduled tasks"
    DetailPrint "and services, if there are any..."
    ${If} $FridayUnMode == "delete"
    ${AndIf} $FridayUnOwned == "1"
      nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\installer\build\uninstall-steps.ps1" -Step autostart -AppDir "$INSTDIR" -Root "$FridayUnRoot"'
    ${Else}
      nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\installer\build\uninstall-steps.ps1" -Step autostart -AppDir "$INSTDIR"'
    ${EndIf}
    Pop $0
    ${If} $0 != 0
      DetailPrint "Not all of them could be removed (code $0): what is"
      DetailPrint "left is named above."
    ${EndIf}
  ${EndIf}
  ${IfNot} ${isUpdated}
  ${AndIf} $FridayUnMode == "keep"
  ${AndIf} $FridayUnRoot != ""
  ${AndIf} "${PRODUCT_NAME}" != "FRIDAY Test"
  ${AndIf} ${FileExists} "$INSTDIR\resources\installer\build\close-friday.ps1"
    nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\installer\build\close-friday.ps1" -InstallDir "$INSTDIR" -ServiceRoot "$FridayUnRoot"'
    Pop $0
    ${If} $0 != 0
      DetailPrint "WARNING: a program of FRIDAY's still runs (code $0,"
      DetailPrint "named above). Your data is not touched."
    ${EndIf}
  ${EndIf}

  ; LAST-LINE DATA GUARD (keep mode only).
  ; electron-builder's uninstall section always ends with an unconditional
  ; `RMDir /r $INSTDIR`. Setup normally refuses a data folder inside the program
  ; folder, but that check only runs on the interactive folder page — an upgrade,
  ; a silent install or a pointer written by an older build can still leave the
  ; FRIDAY root inside $INSTDIR. In that state a "keep" uninstall used to erase
  ; every model, memory and credential together with the program. Move the data
  ; out of harm's way first and re-point WorkspacePath at its new home, so
  ; "keep" really keeps and a later Setup reuses exactly the same data.
  ${If} $FridayUnMode == "keep"
  ${AndIf} $FridayUnRoot != ""
    ; Both folders are written the way Windows spells them before they are compared (slashes, "." and ".." segments,
    ; doubled and trailing separators, 8.3 short names): the same folder spelled two ways must not read as two folders,
    ; or the program folder's removal would take the data with it. A path Windows cannot normalise is unknown, and
    ; unknown counts as inside: the careful branch below moves the data out and stops when it cannot.
    StrCpy $FridayUnPath "$FridayUnRoot"
    Call un.FridayNormalizePath
    StrCpy $5 "$FridayUnPath"
    StrCpy $FridayUnPath "$INSTDIR"
    Call un.FridayNormalizePath
    StrCpy $6 "$FridayUnPath"
    StrCpy $7 "1"
    ${If} $5 != ""
    ${AndIf} $6 != ""
      ; "Inside the program folder" means the program folder itself or a path under "$6": compared with the trailing
      ; separator, so a sibling such as "App-data" next to "App" is never taken for a folder inside it.
      StrCpy $7 "0"
      StrLen $2 "$6\"
      StrCpy $3 "$5" $2
      ${If} "$5" == "$6"
      ${OrIf} "$3" == "$6\"
        StrCpy $7 "1"
      ${EndIf}
    ${EndIf}
    ${If} $7 == "1"
      ${If} $5 != ""
        StrCpy $FridayUnRoot "$5"
      ${EndIf}
      ; The folder that takes the data is one that does not exist yet: a folder that is already there (the owner's own
      ; FRIDAY folder in the profile, or an earlier preserved copy) is never merged into, moved into or replaced. The
      ; names tried, in order: FRIDAY, FRIDAY-preserved, FRIDAY-preserved-2 ... -9. Because the folder is new, the data
      ; lands exactly there, and that is the folder WorkspacePath is pointed at below.
      StrCpy $4 "$PROFILE\FRIDAY"
      !insertmacro FridayPreservedProbe "-preserved"
      !insertmacro FridayPreservedProbe "-preserved-2"
      !insertmacro FridayPreservedProbe "-preserved-3"
      !insertmacro FridayPreservedProbe "-preserved-4"
      !insertmacro FridayPreservedProbe "-preserved-5"
      !insertmacro FridayPreservedProbe "-preserved-6"
      !insertmacro FridayPreservedProbe "-preserved-7"
      !insertmacro FridayPreservedProbe "-preserved-8"
      !insertmacro FridayPreservedProbe "-preserved-9"
      ${If} ${FileExists} "$4"
        WriteRegStr HKCU "Software\FRIDAY" "DataMoveFrom" "$FridayUnRoot"
        WriteRegStr HKCU "Software\FRIDAY" "DataMoveNote" "Uninstall stopped, nothing removed. Data: $FridayUnRoot (no free FRIDAY-preserved name in $PROFILE)"
        DetailPrint "No free name for the data folder in:"
        DetailPrint "  $PROFILE"
        DetailPrint "(FRIDAY-preserved ... -9 are taken). The data stays in:"
        DetailPrint "  $FridayUnRoot"
        MessageBox MB_OK|MB_ICONSTOP "FRIDAY could not move your data out of its program folder: every folder name FRIDAY-preserved ... FRIDAY-preserved-9 in $PROFILE is already taken, so the uninstall was stopped and nothing was removed.$\r$\n$\r$\nYour data is still in: $FridayUnRoot$\r$\n$\r$\nMove or rename one of those folders, then run the uninstaller again." /SD IDOK
        Abort
      ${EndIf}
      ; Written before the move and removed when the move is proven, so a run that stops, or is cut off, leaves a note
      ; (read by Setup & Doctor) that names both folders even when nobody watched: a silent update, or a move to another
      ; drive that ran out of room.
      ; DataMoveFrom names the folder the note is about: a new installation drops the note only when that folder no
      ; longer holds data, and a FRIDAY Test installation never drops it.
      WriteRegStr HKCU "Software\FRIDAY" "DataMoveFrom" "$FridayUnRoot"
      WriteRegStr HKCU "Software\FRIDAY" "DataMoveNote" "The FRIDAY data folder was being moved out of the program folder. Data: $FridayUnRoot. Moving to: $4"
      DetailPrint "Moving the FRIDAY data folder out of the program"
      DetailPrint "folder to keep it:"
      DetailPrint "  $4"
      ; The name was free when it was chosen. It is looked at once more right before the move, because a move into a
      ; folder that exists goes inside it: the data would be nested in whatever appeared in the meantime.
      ${If} ${FileExists} "$4"
        DetailPrint "The data stays in:"
        DetailPrint "  $FridayUnRoot"
        DetailPrint "because this folder appeared while the uninstall was"
        DetailPrint "getting ready to move the data:"
        DetailPrint "  $4"
        MessageBox MB_OK|MB_ICONSTOP "FRIDAY could not move your data out of its program folder: the folder $4 appeared in the meantime, so the uninstall was stopped and nothing was removed.$\r$\n$\r$\nYour data is still in: $FridayUnRoot$\r$\n$\r$\nRun the uninstaller again." /SD IDOK
        Abort
      ${EndIf}
      StrCpy $0 ""
      ClearErrors
      Rename "$FridayUnRoot" "$4"
      ${If} ${Errors}
        ; Different volume or a locked handle. The two folders travel in the environment of the helper, not in its
        ; command line: an apostrophe in a folder or user name would end the PowerShell quote and break the move, or
        ; inject a command into it. The helper is all or nothing. It refuses a different volume before touching
        ; anything (the roots of the two full paths differ: exit 4), because the data is never copied across drives
        ; and never moved child by child (Move-Item moves files across drives but not folders, which splits the
        ; data). On one volume it moves with one call that fails when the destination exists, however late it
        ; appeared (Directory.Move), so the data is never nested in a folder that turned up after the check. A
        ; failure is "not moved" (exit 3), and the proof below reads the folder, not the exit code.
        System::Call 'Kernel32::SetEnvironmentVariable(t "FRIDAY_UN_FROM", t "$FridayUnRoot")'
        System::Call 'Kernel32::SetEnvironmentVariable(t "FRIDAY_UN_TO", t "$4")'
        nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$f = $$env:FRIDAY_UN_FROM; $$t = $$env:FRIDAY_UN_TO; try { if ([System.IO.Path]::GetPathRoot([System.IO.Path]::GetFullPath($$f)) -ne [System.IO.Path]::GetPathRoot([System.IO.Path]::GetFullPath($$t))) { exit 4 }; [System.IO.Directory]::Move($$f, $$t) } catch { exit 3 }"'
        Pop $0
      ${EndIf}
      ; PROOF BEFORE ANYTHING IS REMOVED: the program folder is deleted right after this macro, so the data folder
      ; must be gone from it. A rename that failed, and a move helper that moved only part of the data (a locked file),
      ; both leave data here: stop now, leave the program folder, the data and the pointer exactly as they are, and say
      ; so. /SD IDOK keeps a silent uninstall (the update path) from waiting for a click; it still stops, and the note
      ; written above stays in the registry.
      ${If} ${FileExists} "$FridayUnRoot\*.*"
        ; The helper's exit 4: the only free folder is on another drive. Closing programs cannot help then, so the message
        ; does not ask for it; it says what the owner can do instead.
        ${If} $0 == "4"
          DetailPrint "Could not move the FRIDAY data folder out of the"
          DetailPrint "program folder: data is never copied to another drive,"
          DetailPrint "and the only free folder is on another drive:"
          DetailPrint "  $4"
          MessageBox MB_OK|MB_ICONSTOP "FRIDAY could not move your data out of its program folder: the only place it can keep it, $4, is on a different drive than your data, and FRIDAY never copies your data to another drive. The uninstall was stopped and nothing was removed.$\r$\n$\r$\nYour data is still in: $FridayUnRoot$\r$\n$\r$\nMove that folder out of the program folder yourself (to a folder on the same drive), then run the uninstaller again." /SD IDOK
          Abort
        ${EndIf}
        DetailPrint "Could not move the FRIDAY data folder out of the"
        DetailPrint "program folder:"
        DetailPrint "  $FridayUnRoot"
        DetailPrint "Any part already moved is in:"
        DetailPrint "  $4"
        DetailPrint "Data is never copied to another drive: when the two"
        DetailPrint "folders are on different drives it stays where it is."
        MessageBox MB_OK|MB_ICONSTOP "FRIDAY could not move your data out of its program folder, so the uninstall was stopped and nothing was removed.$\r$\n$\r$\nYour data is still in: $FridayUnRoot$\r$\nAny part that was already moved is in: $4$\r$\n$\r$\nClose FRIDAY and any program using that folder, then run the uninstaller again. Your data is never copied to another drive: if $4 is on a different drive than your data, the data stays where it is and nothing was changed." /SD IDOK
        Abort
      ${EndIf}
      ${If} ${FileExists} "$4\*.*"
        StrCpy $FridayUnRoot "$4"
        WriteRegStr HKCU "Software\FRIDAY" "WorkspacePath" "$4"
        DeleteRegValue HKCU "Software\FRIDAY" "DataMoveNote"
        DeleteRegValue HKCU "Software\FRIDAY" "DataMoveFrom"
        DetailPrint "FRIDAY data preserved at:"
        DetailPrint "  $4"
        DetailPrint "A new installation will reuse it."
      ${EndIf}
    ${EndIf}
  ${EndIf}



  ; TEST is a separate installed product but deliberately shares the root's
  ; immutable resources. Removing TEST must never offer to erase production.
  ${If} "${PRODUCT_NAME}" == "FRIDAY Test"
    DetailPrint "Keeping the shared FRIDAY data folder while removing"
    DetailPrint "FRIDAY Test:"
    DetailPrint "  $FridayUnRoot"
    ; FRIDAY Test's own profile follows the same keep or erase choice as FRIDAY: it goes only on "Delete all FRIDAY data"
    ; and never in the old uninstaller an in-place update runs first. FRIDAY Test has no erase choice today (no data page,
    ; and /DELETEDATA is ignored for it), so its profile stays; it goes with the folder (by hand, or FRIDAY's Delete all).
    ${If} $FridayUnRoot != ""
    ${AndIf} $FridayUnMode == "delete"
      ${IfNot} ${isUpdated}
        StrCpy $FridayUnPath "$FridayUnRoot\profiles\test"
        Call un.FridayUnlinkNested
        ${If} $FridayUnLinkSafe == "1"
          RMDir /r "$FridayUnRoot\profiles\test"
        ${EndIf}
      ${EndIf}
    ${EndIf}
    ; The product's own key (never the FRIDAY key, which holds the shared folder's pointer): the values Setup wrote are
    ; removed first, and an update keeps where Setup was started from, as it does for FRIDAY.
    ${If} ${isUpdated}
      DeleteRegValue HKCU "Software\FRIDAY Test" "InstallPath"
      DeleteRegValue HKCU "Software\FRIDAY Test" "PythonSetupPending"
      DeleteRegValue HKCU "Software\FRIDAY Test" "LastInstallMode"
      DeleteRegKey /ifempty HKCU "Software\FRIDAY Test"
    ${Else}
      DeleteRegValue HKCU "Software\FRIDAY Test" "InstallSourceDir"
      DeleteRegKey HKCU "Software\FRIDAY Test"
    ${EndIf}
  ${Else}
    ${If} $FridayUnMode == "delete"
      StrCpy $FridayUnKept ""
      ${If} $FridayUnRoot != ""
        Call un.FridayDetectSource
        ${If} $FridayUnSource == "1"
        ${AndIf} $FridayUnWipeSource != "1"
        ${AndIf} $FridayUnOwned == "1"
          ; The FRIDAY folder is a source checkout this uninstaller owns, and the owner chose to keep the code: remove FRIDAY's
          ; own data and leave the code, Git history and build output where they are (installer/build/remove-source-root-data.ps1
          ; refuses anything else). Without that choice (a silent uninstall) the checkout is always kept. A checkout FRIDAY
          ; does not own never reaches this broad cleaner: it takes the named-folder way below, like any adopted folder.
          DetailPrint "The FRIDAY folder is a source checkout - removing only"
          DetailPrint "FRIDAY's own data (explicitly requested) from:"
          DetailPrint "  $FridayUnRoot"
          ; FRIDAY's own helpers that work on files in the checkout (the kernel's Python, a model server or runner, a FRIDAY
          ; started from a build in it) hold its database, memory and model files open, and a held file silently stays.
          ; They are stopped first (-HelperRoot); the owner's shells, editors and Node tools in the checkout are left alone.
          ${If} ${FileExists} "$INSTDIR\resources\installer\build\close-friday.ps1"
            nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\installer\build\close-friday.ps1" -InstallDir "$INSTDIR" -HelperRoot "$FridayUnRoot"'
            Pop $0
            ${If} $0 != 0
              DetailPrint "WARNING: a FRIDAY program still uses the checkout"
              DetailPrint "(code $0, named above). What it holds is named below."
            ${EndIf}
          ${EndIf}
          nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\installer\build\remove-source-root-data.ps1" -Root "$FridayUnRoot"'
          Pop $0
          DetailPrint "Source checkout cleanup finished with code $0"
          DetailPrint "(your source files were not touched)."
          ${If} $0 != 0
            StrCpy $FridayUnKept " FRIDAY's data (the clean-up helper stopped with code $0)"
          ${EndIf}
        ${Else}
          ; Stop everything that runs from the FRIDAY folder or stands in it (a runner, Ollama started by FRIDAY, a
          ; leftover Python): a program whose current directory is inside the folder keeps it alive, and Windows then
          ; answers "try again" even after every file is gone. Shells and editors of the owner are left alone.
          ; Reached for a normal FRIDAY folder, and for a source checkout only when the owner ticked "complete removal"
          ; and confirmed it: then the code, Git history and build output go with the folder.
          DetailPrint "Stopping everything that uses:"
          DetailPrint "  $FridayUnRoot"
          ${If} ${FileExists} "$INSTDIR\resources\installer\build\close-friday.ps1"
            ; -ReleaseRoot whenever the whole folder goes (owned, or proven and confirmed): the kernel, a runner, a model server, a
            ; portable FRIDAY of this install and anything standing in the folder are stopped, not only what runs from App.
            ${If} $FridayUnOwned == "1"
              nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\installer\build\close-friday.ps1" -InstallDir "$INSTDIR" -ReleaseRoot "$FridayUnRoot"'
            ${Else}
              ; A folder FRIDAY did not prove may hold the owner's own programs: only FRIDAY's own are stopped.
              nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\installer\build\close-friday.ps1" -InstallDir "$INSTDIR"'
            ${EndIf}
            Pop $0
            ${If} $0 == 0
              DetailPrint "Stopped the programs using the FRIDAY folder"
              DetailPrint "(code $0)."
            ${Else}
              DetailPrint "WARNING: a program still uses the FRIDAY folder"
              DetailPrint "(code $0, named above). It is retried below and by the"
              DetailPrint "helper that finishes after this window closes."
            ${EndIf}
          ${Else}
            DetailPrint "WARNING: the helper that stops programs using the"
            DetailPrint "folder is missing, so none was stopped; the delete"
            DetailPrint "is retried by the helper that finishes afterwards."
          ${EndIf}
          ${If} $FridayUnOwned == "1"
            DetailPrint "Deleting all FRIDAY data (explicitly requested) in:"
            DetailPrint "  $FridayUnRoot"
            ; A folder this uninstaller owns is removed WHOLE: RMDir /r here, the sweeper for what a program still held. For a
            ; source folder that is only so after the owner's yes to the question about the code (WipeSource). Two things keep the
            ; folder: files and folders no class of the contract knows, unless the owner said yes to the question that names them
            ; (FridayUnKeepOthers "0"), and FRIDAY Test installed in the same folder (TestApp) or a FRIDAY Test profile an update
            ; set aside (profiles\.test-keep-*). Then only FRIDAY's own names go (un.FridayEraseOwnData). Adopted folders FRIDAY
            ; cannot prove never reach this branch (see the Else below), nor does a source folder whose code stays (above).
            StrCpy $FridayUnWhole "1"
            Call un.FridayHasTestKeep
            ${If} ${FileExists} "$FridayUnRoot\TestApp\FRIDAY.exe"
            ${OrIf} $FridayUnTestKeep == "1"
              StrCpy $FridayUnWhole "0"
            ${EndIf}
            ; Looked at again now, not only on the page: a file put there meanwhile, and a silent run, count too.
            ${If} $FridayUnKeepOthers != "0"
              Call un.FridayListForeign
              ${If} $FridayUnForeignNote != ""
                StrCpy $FridayUnWhole "0"
                DetailPrint "These are not FRIDAY's, so they stay with the folder:"
                StrCpy $FridayUnWrap "$FridayUnForeignNote"
                Call un.FridayDetailWrap
              ${EndIf}
            ${EndIf}
            ; NSIS cannot remove its own current directory, and this uninstaller runs from <root>\App: stand in the temp folder.
            SetOutPath "$TEMP"
            ${If} $FridayUnWhole == "1"
              ; Every junction and symbolic link inside the folder goes first, as a link: RMDir /r would otherwise walk into
              ; it and delete the folder it points to, outside the FRIDAY folder. A link that cannot be removed stops the
              ; recursive delete (the folder stays, and what is in it is named below).
              StrCpy $FridayUnPath "$FridayUnRoot"
              Call un.FridayUnlinkNested
              ; /REBOOTOK only asks; this uninstaller runs without administrator rights, so Windows cannot delete at the
              ; next restart. What a program (antivirus, the indexer) still holds is retried by the sweeper, and at the
              ; next sign-in (the cleanup FRIDAY registers before it starts the sweeper).
              ${If} $FridayUnLinkSafe == "1"
                ; No restart is offered on the last page for it: the restart would not delete anything (see above).
                RMDir /r /REBOOTOK "$FridayUnRoot"
                SetRebootFlag false
              ${EndIf}
            ${Else}
              Call un.FridayEraseOwnData
            ${EndIf}
            ${If} $FridayUnLinkSafe != "1"
              StrCpy $FridayUnKept "$FridayUnKept a junction or link FRIDAY could not remove (so nothing was deleted through it),"
            ${EndIf}
            ${If} ${FileExists} "$FridayUnRoot\TestApp\FRIDAY.exe"
              StrCpy $FridayUnKept "$FridayUnKept FRIDAY Test (TestApp and profiles\test),"
            ${Else}
              ${If} $FridayUnTestKeep == "1"
                StrCpy $FridayUnKept "$FridayUnKept FRIDAY Test's profile an update set aside (profiles\.test-keep-*),"
              ${EndIf}
            ${EndIf}
            ; What a program still held (a locked file) and what is the owner's own is named, and then the pointer and the key stay.
            Call un.FridayRootLeftovers
            ; FRIDAY is gone when nothing is left but the owner's own files and what a program still holds: a link that could not
            ; be removed, and FRIDAY Test in the folder, are the two cases in which FRIDAY herself stays.
            ${If} $FridayUnLinkSafe == "1"
            ${AndIf} $FridayUnTestKeep != "1"
            ${AndIfNot} ${FileExists} "$FridayUnRoot\TestApp\FRIDAY.exe"
              StrCpy $FridayUnGone "1"
            ${EndIf}
          ${Else}
            ; Not this uninstaller's own folder (adopted, left by an older Setup, a pointer rewritten to a checkout or a
            ; project, or reached through a link), a source checkout too. Never RMDir /r the folder and never the broad
            ; cleaner: only FRIDAY's own data folders that Setup's adoption record shows were not there before go, one by one.
            DetailPrint "This folder is not FRIDAY's own:"
            DetailPrint "  $FridayUnRoot"
            DetailPrint "Removing only FRIDAY's own data folders from it"
            DetailPrint "(explicitly requested)..."
            StrCpy $FridayUnList ""
            !insertmacro FridayUnOwnFolder "memory"
            !insertmacro FridayUnOwnFolder "conversations"
            !insertmacro FridayUnOwnFolder "brain-data"
            !insertmacro FridayUnOwnFolder "database"
            !insertmacro FridayUnOwnFolder "security"
            !insertmacro FridayUnOwnFolder "voices"
            !insertmacro FridayUnOwnFolder "models"
            !insertmacro FridayUnOwnFolder "runtime"
            ; Up to 1.3.5.7 a source folder held a .gitkeep in every data folder: never RMDir /r there. The helper empties the
            ; listed folders, keeps the placeholders, and in models removes only downloaded weights (it held source then).
            ${If} $FridayUnList != ""
              DetailPrint "The folder is a source checkout - emptying FRIDAY's own"
              DetailPrint "data folders and keeping what Git tracks:"
              DetailPrint "  $FridayUnList"
              nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\installer\build\remove-source-root-data.ps1" -Root "$FridayUnRoot" -Folders "$FridayUnList"'
              Pop $0
              ${If} $0 != 0
                StrCpy $FridayUnKept "$FridayUnKept FRIDAY's data (the clean-up helper stopped with code $0),"
              ${EndIf}
            ${EndIf}
            ; FRIDAY's own install log (logs\setup.log, written only by Setup) and the empty safety-copy folder (backup) are
            ; not data folders, so they would stay in the owner's folder after Delete all. The log file goes by name and its
            ; folder goes only when empty (RMDir without /r), the backup folder likewise: the owner's other files are never touched.
            ${If} $FridayUnSource != "1"
              Delete "$FridayUnRoot\logs\setup.log"
              RMDir "$FridayUnRoot\logs"
              RMDir "$FridayUnRoot\backup"
            ${EndIf}
            ; The folder itself always stays, with the owner's files and FRIDAY's settings: what is in it is named below.
            StrCpy $FridayUnKept "$FridayUnKept your other files and FRIDAY's settings"
          ${EndIf}
        ${EndIf}
      ${EndIf}
      ; Every other trace FRIDAY can leave behind, so the next installation is
      ; a genuinely fresh install with no leftovers anywhere on the PC. When the registered folder was refused, or when
      ; something of FRIDAY stays in it, the pointer to it ("HKCU\Software\FRIDAY") and FRIDAY's own user data stay, so
      ; nothing is lost or orphaned and the owner can still find it.
      ; Every app-data folder is also checked first (un.FridayMaySweep): never a link, and never one that is or holds the
      ; FRIDAY folder, whatever the pointer says.
      ; A delete that left only what a program still held, and what is the owner's own, is a complete removal too: FRIDAY's
      ; things go (the sweeper retries them), so the app data goes now and does not outlive them.
      StrCpy $0 "0"
      ${If} $FridayUnKept == ""
        StrCpy $0 "1"
      ${EndIf}
      ${If} $FridayUnGone == "1"
        StrCpy $0 "1"
      ${EndIf}
      ${If} $FridayUnRefused != "1"
      ${AndIf} $0 == "1"
        StrCpy $FridayUnPath "$APPDATA\FRIDAY"
        Call un.FridayMaySweep
        ${If} $FridayUnPath == "1"
          RMDir /r "$APPDATA\FRIDAY"
        ${EndIf}
        StrCpy $FridayUnPath "$LOCALAPPDATA\FRIDAY"
        Call un.FridayMaySweep
        ${If} $FridayUnPath == "1"
          RMDir /r "$LOCALAPPDATA\FRIDAY"
        ${EndIf}
        StrCpy $FridayUnPath "$LOCALAPPDATA\Programs\FRIDAY"
        Call un.FridayMaySweep
        ${If} $FridayUnPath == "1"
          RMDir /r "$LOCALAPPDATA\Programs\FRIDAY"
        ${EndIf}
        StrCpy $FridayUnPath "$APPDATA\FRIDAY Test"
        Call un.FridayMaySweep
        ${If} $FridayUnPath == "1"
          RMDir /r "$APPDATA\FRIDAY Test"
        ${EndIf}
        StrCpy $FridayUnPath "$LOCALAPPDATA\FRIDAY Test"
        Call un.FridayMaySweep
        ${If} $FridayUnPath == "1"
          RMDir /r "$LOCALAPPDATA\FRIDAY Test"
        ${EndIf}
      ${EndIf}
      StrCpy $FridayUnPath "$LOCALAPPDATA\friday-cache"
      Call un.FridayMaySweep
      ${If} $FridayUnPath == "1"
        RMDir /r "$LOCALAPPDATA\friday-cache"
      ${EndIf}
      StrCpy $FridayUnPath "$LOCALAPPDATA\friday-updater"
      Call un.FridayMaySweep
      ${If} $FridayUnPath == "1"
        RMDir /r "$LOCALAPPDATA\friday-updater"
      ${EndIf}
      Delete "$TEMP\friday-runtime-status.txt"
      ; An older setup wrote TESSDATA_PREFIX (user variable) into FRIDAY's own per-user folder: once that folder is gone, the
      ; variable would point at nothing and make every Tesseract on this PC list no language. Only a value inside a folder
      ; FRIDAY owns, and only when that folder no longer exists, is cleared; the owner's own value is never touched.
      ReadRegStr $0 HKCU "Environment" "TESSDATA_PREFIX"
      ${If} $0 != ""
        StrCpy $1 "$LOCALAPPDATA\FRIDAY\"
        StrLen $2 $1
        StrCpy $3 $0 $2
        ${If} $3 == $1
        ${AndIfNot} ${FileExists} "$0\*.*"
          DeleteRegValue HKCU "Environment" "TESSDATA_PREFIX"
          SendMessage 0xFFFF 0x001A 0 "STR:Environment" /TIMEOUT=5000
        ${EndIf}
      ${EndIf}
      StrCpy $FridayUnPath "$TEMP\friday-bootstrap"
      Call un.FridayMaySweep
      ${If} $FridayUnPath == "1"
        RMDir /r "$TEMP\friday-bootstrap"
      ${EndIf}
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "FRIDAY"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "dev.friday.desk"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "FRIDAY"
      DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "dev.friday.desk"
      ; FRIDAY Test's key goes only when FRIDAY Test is not installed (its program is not where its key says).
      ReadRegStr $0 HKCU "Software\FRIDAY Test" "InstallPath"
      ${If} $0 == ""
        DeleteRegKey HKCU "Software\FRIDAY Test"
      ${Else}
        ${IfNot} ${FileExists} "$0\FRIDAY.exe"
          DeleteRegKey HKCU "Software\FRIDAY Test"
        ${EndIf}
      ${EndIf}
      ${If} $FridayUnRefused == "1"
        ReadRegStr $0 HKCU "Software\FRIDAY" "WorkspacePath"
        DetailPrint "The FRIDAY folder was refused and not deleted;"
        DetailPrint "its pointer is kept:"
        DetailPrint "  $0"
        MessageBox MB_OK|MB_ICONEXCLAMATION "FRIDAY removed its program, but not its data folder:$\r$\n$0$\r$\n$\r$\nThat folder is a drive, a system or user folder, or one Windows cannot place, so FRIDAY will never delete it. Nothing in it was touched and FRIDAY's pointer to it was kept. Remove FRIDAY's data folders there by hand if you want them gone." /SD IDOK
      ${Else}
        ${If} $FridayUnKept != ""
        ${AndIf} $FridayUnGone == "1"
        ${AndIf} $FridayUnWhole != "1"
        ${AndIf} $FridayUnMore == ""
          ; Everything of FRIDAY's is gone; only what the owner chose to keep is there. No pointer to the folder is needed any more.
          DeleteRegKey HKCU "Software\FRIDAY"
          DetailPrint "FRIDAY was removed completely. Your own files stay in:"
          DetailPrint "  $FridayUnRoot"
          Call un.FridayPrintKept
          MessageBox MB_OK|MB_ICONINFORMATION "FRIDAY and all her data were removed.$\r$\n$\r$\nThese files and folders are not FRIDAY's, so they stay in:$\r$\n$FridayUnRoot$\r$\n$\r$\n$FridayUnForeignNote" /SD IDOK
        ${ElseIf} $FridayUnKept != ""
          ; Something of FRIDAY stays in the folder: never orphan it. The pointer (WorkspacePath) and the adoption record
          ; stay, so a new installation finds the folder and knows what was the owner's; only the program's own values go.
          DeleteRegValue HKCU "Software\FRIDAY" "InstallPath"
          DeleteRegValue HKCU "Software\FRIDAY" "PythonSetupPending"
          DeleteRegValue HKCU "Software\FRIDAY" "LastInstallMode"
          DeleteRegValue HKCU "Software\FRIDAY" "InstallSourceDir"
          DetailPrint "Kept in:"
          DetailPrint "  $FridayUnRoot"
          Call un.FridayPrintKept
          DetailPrint "FRIDAY's pointer to the folder was kept."
          ; An owned folder keeps only what FRIDAY Test needs or what a program still held; any other folder keeps what was
          ; not FRIDAY's own.
          StrCpy $FridayUnWhy "FRIDAY removes only what it is sure is its own from a folder it did not make."
          ${If} $FridayUnOwned == "1"
            StrCpy $FridayUnWhy "What is listed is yours (FRIDAY Test is installed in this folder, so only FRIDAY's own folders and files went, by name), belongs to FRIDAY Test, or was still in use (a program held it open), so it stayed."
            ${If} $FridayUnWhole == "1"
              StrCpy $FridayUnWhy "What is listed was still in use (a program held it open), so it could not be deleted now. FRIDAY keeps trying for a few minutes after this window closes, and once more at your next sign-in; or close that program and delete the folder by hand."
            ${ElseIf} $FridayUnGone == "1"
              StrCpy $FridayUnWhy "What is marked as still in use was held open by a program. FRIDAY keeps trying to remove it for a few minutes after this window closes, and once more at your next sign-in. What is marked as yours stays."
            ${EndIf}
            ; A source checkout whose code stays: FRIDAY Test is not the reason, the clean-up helper is.
            ${If} $FridayUnSource == "1"
            ${AndIf} $FridayUnWipeSource != "1"
              StrCpy $FridayUnWhy "FRIDAY's clean-up could not remove all of its own data from your source checkout: a program still held a file (the install log names it). Your code was not touched. Close that program and delete what is listed by hand."
            ${EndIf}
          ${EndIf}
          MessageBox MB_OK|MB_ICONEXCLAMATION "FRIDAY removed its program, but not everything in its folder:$\r$\n$FridayUnRoot$\r$\n$\r$\nKept in it:$FridayUnKept.$\r$\n$\r$\n$FridayUnWhy Its pointer to the folder was kept, so a new installation finds it; delete what you do not want there by hand." /SD IDOK
        ${Else}
          DeleteRegKey HKCU "Software\FRIDAY"
          DetailPrint "FRIDAY was removed completely."
          DetailPrint "Nothing of FRIDAY is left on this PC."
        ${EndIf}
      ${EndIf}
      !insertmacro FridayUnOutsidePrograms FridayUnNameOutside
    ${Else}
      DetailPrint "Keeping the FRIDAY data folder and its pointer:"
      DetailPrint "  $FridayUnRoot"
      ; Explicitly preserved in this mode: $FridayUnRoot and
      ; HKCU\Software\FRIDAY\WorkspacePath, so a later install reuses it.
      ; An update (the old uninstaller a new Setup runs first) keeps them: when that uninstaller fails, the program and its
      ; Apps & Features entry stay, and the pointers to them must stay too. The new Setup rewrites all three.
      ${IfNot} ${isUpdated}
        DeleteRegValue HKCU "Software\FRIDAY" "InstallPath"
        DeleteRegValue HKCU "Software\FRIDAY" "PythonSetupPending"
        DeleteRegValue HKCU "Software\FRIDAY" "LastInstallMode"
      ${EndIf}
      ; The stamp of the marked folder is written again now, while this program is still in it (the stock uninstaller
      ; removes it after this macro): the folder is provably FRIDAY's, so a mark an older Setup wrote (no stamp, or the
      ; creation time alone) gets the current stamp and the next install into this same folder keeps it FRIDAY's own.
      ${If} $FridayUnRoot != ""
      ${AndIf} ${FileExists} "$INSTDIR\FRIDAY.exe"
        StrCpy $FridayUnPath "$FridayUnRoot"
        Call un.FridayIsMarkedRoot
        ${If} $FridayUnPath == "1"
          StrCpy $FridayUnStamp "$FridayUnRoot"
          Call un.FridayFolderStamp
          ${If} $FridayUnStamp != ""
            WriteRegStr HKCU "Software\FRIDAY" "OwnedRootStamp" "$FridayUnStamp"
          ${EndIf}
        ${EndIf}
      ${EndIf}
      ; A move note of an earlier stopped uninstall is dropped when the folder it names holds no data any more.
      ReadRegStr $0 HKCU "Software\FRIDAY" "DataMoveFrom"
      ${If} $0 != ""
      ${AndIf} ${FileExists} "$0\*.*"
        DetailPrint "The move note stays: this folder still holds FRIDAY data:"
        DetailPrint "  $0"
      ${Else}
        DeleteRegValue HKCU "Software\FRIDAY" "DataMoveNote"
        DeleteRegValue HKCU "Software\FRIDAY" "DataMoveFrom"
      ${EndIf}
      ; "Start FRIDAY when I sign in" lives in the Run key, outside the FRIDAY folder. A real uninstall must not
      ; leave it pointing at a program that is gone (Windows then reports the missing file at every sign-in). An
      ; upgrade keeps it, and the new version sets it again at its first start from the owner's saved setting. The
      ; folder Setup was started from goes with a real uninstall and stays through an update, which runs this
      ; uninstaller first.
      ${IfNot} ${isUpdated}
        DeleteRegValue HKCU "Software\FRIDAY" "InstallSourceDir"
        DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "FRIDAY"
        DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "dev.friday.desk"
        DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "FRIDAY"
        DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "dev.friday.desk"
      ${EndIf}
      ; Every value of the key is removed BEFORE the key is tried: "/ifempty" removes the key only when nothing is left
      ; in it, so a value deleted after it would leave an empty key behind. WorkspacePath stays (the data pointer), so
      ; a keep-uninstall leaves the key with the data version beside it (written at install), and the key is empty, and so
      ; removed, only for an install old enough to have written neither.
      DeleteRegKey /ifempty HKCU "Software\FRIDAY"
    ${EndIf}
  ${EndIf}

  ; Application-only leftovers: removed by BOTH modes, never user content.
  ; The "High performance" graphics choice FRIDAY set for its own program (Windows Graphics settings).
  ; Only the value FRIDAY itself writes ("GpuPreference=2;"): a choice the owner made in Windows, such as Power
  ; saving, is theirs and stays, also across an update (which runs this uninstaller first).
  ReadRegStr $0 HKCU "Software\Microsoft\DirectX\UserGpuPreferences" "$INSTDIR\FRIDAY.exe"
  ${If} $0 == "GpuPreference=2;"
    DeleteRegValue HKCU "Software\Microsoft\DirectX\UserGpuPreferences" "$INSTDIR\FRIDAY.exe"
  ${EndIf}
  StrCpy $FridayUnPath "$LOCALAPPDATA\friday-cache"
  Call un.FridayMaySweep
  ${If} $FridayUnPath == "1"
    RMDir /r "$LOCALAPPDATA\friday-cache"
  ${EndIf}
  StrCpy $FridayUnPath "$LOCALAPPDATA\friday-updater"
  Call un.FridayMaySweep
  ${If} $FridayUnPath == "1"
    RMDir /r "$LOCALAPPDATA\friday-updater"
  ${EndIf}
  ; Run markers of the copy being removed, kept in the app's user-data folder: a software-drawing fallback decided
  ; for an old graphics driver or Electron build, and the process ids of the last run. A fresh install, and an
  ; upgrade (which runs this uninstaller first), start without them: the graphics card gets another try and no
  ; stale process id can be mistaken for FRIDAY's own.
  Delete "$APPDATA\${PRODUCT_NAME}\gpu-fallback.json"
  Delete "$APPDATA\${PRODUCT_NAME}\lifecycle.json"
  Delete "$APPDATA\${PRODUCT_NAME}\owned-pids.json"
  ; The isolated Python runtime is created by Setup inside the program folder,
  ; so it is removed with the program. User data lives in the FRIDAY folder. The old uninstaller an update runs first
  ; leaves both to electron-builder's own move of the program folder, which puts everything back when a file is busy:
  ; deleting them here first would reopen the old FRIDAY without them after a failed update.
  ; A junction or link inside the program folder is removed as a link first (nothing FRIDAY makes, but RMDir /r below and
  ; electron-builder's RMDir /r $INSTDIR would walk into it). When one cannot be removed, the program folder is not
  ; deleted recursively (customRemoveFiles says so and ends with exit code 2).
  StrCpy $FridayUnAppSafe "1"
  ${IfNot} ${isUpdated}
    Push $FridayUnLinkSafe
    StrCpy $FridayUnLinkSafe "1"
    StrCpy $FridayUnPath "$INSTDIR"
    Call un.FridayUnlinkNested
    StrCpy $FridayUnAppSafe "$FridayUnLinkSafe"
    Pop $FridayUnLinkSafe
    ${If} $FridayUnAppSafe == "1"
      RMDir /r "$INSTDIR\resources\app.asar.unpacked"
      RMDir /r "$INSTDIR\runtime"
    ${EndIf}
  ${EndIf}
  ; The Start-menu "Uninstall" link customInstall made goes with the program (an update's old uninstaller leaves it: the new
  ; Setup writes it again).
  ${IfNot} ${isUpdated}
    Delete "$SMPROGRAMS\${MENU_FILENAME}\Uninstall ${PRODUCT_NAME}.lnk"
  ${EndIf}
  StrCpy $FridayUnSweep ""
  StrCpy $FridayUnSweepEmpty ""
  ${If} $FridayUnMode == "delete"
    ; The uninstaller is still running from "<root>\App", so the very last
    ; leftovers — the program folder AND the root that now contains only it —
    ; are swept by a detached helper that waits for this process to exit.
    ; Nothing of FRIDAY survives a "delete" uninstall. (Of a folder this uninstaller owns: any other folder is never swept,
    ; and what stays in it was named to the owner above.)
    ; It retries for about a minute and a half: right after a run, Windows
    ; Defender or the indexer may still hold a file, and .NET's Directory.Delete with the \\?\ prefix
    ; also removes paths longer than 260 characters that Remove-Item cannot. No path ever goes to cmd.exe: it would
    ; split a folder such as D:\R&D at the "&" and run the delete on D:\R, another folder.
    ; The helper must not stand inside the folder it deletes: a process whose
    ; current directory is the program folder keeps that folder alive (this left an
    ; empty "<root>\App" behind on a real runner). SetOutPath moves this process, and
    ; the child inherits the new directory; the helper moves itself again to be sure.
    ; A source checkout the owner chose to keep is never swept: only the program folder is. The data was already
    ; removed by installer/build/remove-source-root-data.ps1 above, and the sweeper below skips an empty entry.
    ; When the owner chose complete removal, the sweeper also removes whatever the uninstaller could not.
    Call un.FridayDetectSource
    ${If} $FridayUnSource == "1"
    ${AndIf} $FridayUnWipeSource != "1"
      StrCpy $FridayUnRoot ""
    ${EndIf}
    ; A folder FRIDAY did not mark is never swept as a whole: only the program folder is. Nor is one where something
    ; was kept (a locked file, FRIDAY Test): its pointer stays, so the folder must stay too.
    ; A whole delete that left something behind (a file a program still held) is the case the sweeper is for: it keeps
    ; retrying the root, and only then forgets the pointer.
    ${If} $FridayUnOwned != "1"
      StrCpy $FridayUnRoot ""
    ${EndIf}
    ; Nor one that holds a junction or link the uninstaller could not remove: a recursive delete would walk into it.
    ${If} $FridayUnLinkSafe != "1"
      StrCpy $FridayUnRoot ""
    ${EndIf}
    ; After a named erase that left only the owner's files or held names of FRIDAY's, the folder goes later if it is empty by then.
    ${If} $FridayUnKept != ""
    ${AndIf} $FridayUnWhole != "1"
    ${AndIf} $FridayUnGone != "1"
      StrCpy $FridayUnRoot ""
    ${EndIf}
    ; The whole folder goes recursively when Delete all removed an owned folder whole ($FridayUnWhole: the page said the
    ; folder and everything in it goes), a source checkout's included. An owned folder that still holds FRIDAY Test or files of
    ; the owner's is removed only when it is empty once FRIDAY's own names and the program folder are gone.
    ${If} $FridayUnWhole == "1"
      StrCpy $FridayUnSweep "$FridayUnRoot"
    ${Else}
      StrCpy $FridayUnSweepEmpty "$FridayUnRoot"
    ${EndIf}
  ${EndIf}
  ; The same detached sweeper also runs after a normal (keep) uninstall, for the program folder only: the stock
  ; RMDir /r has no retry, so a file Defender or the indexer still holds left a half-removed <root>\App with the
  ; Apps & Features entry already gone. An update keeps its folder (the new files go into it). The data root is never
  ; passed in keep mode.
  ${If} $FridayUnMode != "delete"
  ${AndIf} ${isUpdated}
    ; (nothing: the new Setup puts its files into this program folder)
  ${Else}
    ; The two folders travel in the environment of the helper, not in its command line: a folder name with an
    ; apostrophe, a percent sign or an ampersand would break the quoting and the sweep would silently do nothing.
    ; What the sweeper may still have to do is also written down for the next sign-in, before it starts (a restart or a
    ; sign-out ends the sweeper); the sweeper takes the entry back once nothing is left.
    ; A delete that left something of FRIDAY's behind: the pointer and the key are forgotten only when that is gone.
    ${If} $FridayUnWhole == "1"
    ${AndIf} $FridayUnKept != ""
    ${AndIf} $FridayUnSweep != ""
      StrCpy $FridayUnForget "1"
    ${EndIf}
    ${If} $FridayUnGone == "1"
    ${AndIf} $FridayUnMore != ""
      StrCpy $FridayUnForget "1"
    ${EndIf}
    Call un.FridayWriteCleanup
    System::Call 'Kernel32::SetEnvironmentVariable(t "FRIDAY_SWEEP_APP", t "$INSTDIR")'
    System::Call 'Kernel32::SetEnvironmentVariable(t "FRIDAY_SWEEP_ROOT", t "$FridayUnSweep")'
    System::Call 'Kernel32::SetEnvironmentVariable(t "FRIDAY_SWEEP_EMPTY", t "$FridayUnSweepEmpty")'
    System::Call 'Kernel32::SetEnvironmentVariable(t "FRIDAY_SWEEP_FORGET", t "$FridayUnForget")'
    ; The names of FRIDAY's a program still held in a folder that stays ("<path>|<path>|").
    ${If} $FridayUnMore != ""
      System::Call 'Kernel32::SetEnvironmentVariable(t "FRIDAY_SWEEP_MORE", t "$FridayUnMore")'
    ${EndIf}
    SetOutPath "$TEMP"
    nsExec::Exec 'cmd.exe /c start "" /min "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -Command "Set-Location -LiteralPath $$env:TEMP; [Environment]::CurrentDirectory = $$env:TEMP; Start-Sleep -Seconds 6; function Remove-FridayLinks($$q) { foreach ($$i in @(Get-ChildItem -LiteralPath $$q -Force -ErrorAction SilentlyContinue)) { if ($$i.Attributes -band [IO.FileAttributes]::ReparsePoint) { try { $$i.Delete() } catch { }; if ([IO.Directory]::Exists($$i.FullName) -or [IO.File]::Exists($$i.FullName)) { $$script:held = $$true } } elseif ($$i.PSIsContainer) { Remove-FridayLinks $$i.FullName } elseif ($$i.Attributes -band [IO.FileAttributes]::ReadOnly) { try { $$i.Attributes = $$i.Attributes -band (-bnot [IO.FileAttributes]::ReadOnly) } catch { } } } }; $$t = @($$env:FRIDAY_SWEEP_APP, $$env:FRIDAY_SWEEP_ROOT) | Where-Object { $$_ }; $$t = @($$t) + @(([string]$$env:FRIDAY_SWEEP_MORE).Split([char]124) | Where-Object { $$_ }); for ($$n = 0; $$n -lt 150; $$n++) { $$k = Get-ItemProperty -LiteralPath $\'HKCU:\Software\${PRODUCT_NAME}$\' -Name InstallPath -ErrorAction SilentlyContinue; if ($$k -and $$k.InstallPath) { break }; foreach ($$p in $$t) { if (Test-Path -LiteralPath $$p) { $$script:held = $$false; Remove-FridayLinks $$p; try { [IO.Directory]::Delete($\'\\?\$\' + $$p, $$true) } catch { }; if (-not $$held) { Remove-Item -LiteralPath $$p -Recurse -Force -ErrorAction SilentlyContinue } } }; if ($$env:FRIDAY_SWEEP_EMPTY -and -not (Test-Path -LiteralPath $$env:FRIDAY_SWEEP_APP) -and (Test-Path -LiteralPath $$env:FRIDAY_SWEEP_EMPTY)) { try { [IO.Directory]::Delete($\'\\?\$\' + $$env:FRIDAY_SWEEP_EMPTY, $$false) } catch { } }; if (-not ($$t | Where-Object { Test-Path -LiteralPath $$_ })) { break }; Start-Sleep -Seconds 2 }; $$left = @($$t | Where-Object { Test-Path -LiteralPath $$_ }); $$note = if ($$left) { $\'FRIDAY could not remove: $\' + ($$left -join $\', $\') + $\'. A program still holds it: close that program and delete it by hand. FRIDAY tries again at your next sign-in.$\' } else { $\'FRIDAY was removed completely.$\' }; Set-Content -LiteralPath (Join-Path $$env:TEMP $\'friday-uninstall-result.txt$\') -Value $$note -ErrorAction SilentlyContinue; if ($$env:FRIDAY_SWEEP_FORGET -eq $\'1$\' -and -not $$left) { $$k = Get-ItemProperty -LiteralPath $\'HKCU:\Software\${PRODUCT_NAME}$\' -Name InstallPath -ErrorAction SilentlyContinue; if (-not ($$k -and $$k.InstallPath)) { Remove-Item -LiteralPath $\'HKCU:\Software\${PRODUCT_NAME}$\' -Recurse -Force -ErrorAction SilentlyContinue } }; if (-not $$left -or ($$k -and $$k.InstallPath)) { Remove-ItemProperty -LiteralPath $\'HKCU:\Software\Microsoft\Windows\CurrentVersion\RunOnce$\' -Name $\'${PRODUCT_NAME}-cleanup$\' -ErrorAction SilentlyContinue; Remove-Item -LiteralPath (Join-Path $$env:LOCALAPPDATA $\'${PRODUCT_NAME}-cleanup$\') -Recurse -Force -ErrorAction SilentlyContinue }"'
    Pop $0
  ${EndIf}
  ; A keep-uninstall leaves no empty safety-copy folder behind either (RMDir without /r: FRIDAY's own backups stay).
  ${If} $FridayUnMode != "delete"
  ${AndIf} $FridayUnRoot != ""
    RMDir "$FridayUnRoot\backup"
    ; What FRIDAY makes again by herself goes with the program: the contents of cache, .cache and temporary (uninstall-steps.ps1,
    ; its two lists held equal to the contract's uninstall-keep table by a test; downloaded speech models and Python packages in
    ; cache stay). Only in a folder that is provably FRIDAY's, never in an update, and never through a link.
    ${IfNot} ${isUpdated}
    ${AndIf} "${PRODUCT_NAME}" != "FRIDAY Test"
    ${AndIf} ${FileExists} "$INSTDIR\resources\installer\build\uninstall-steps.ps1"
      StrCpy $0 "$FridayUnOwned$FridayUnProven"
      ${If} $0 != "00"
        DetailPrint "Emptying FRIDAY's caches; your data stays..."
        nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\resources\installer\build\uninstall-steps.ps1" -Step clear -AppDir "$INSTDIR" -Root "$FridayUnRoot"'
        Pop $0
      ${EndIf}
    ${EndIf}
  ${EndIf}

!macroend

; The uninstall welcome page carries the one and only data decision:
;   [ ] Delete all FRIDAY data too - complete removal of <root> (older notes call it "Delete all FRIDAY data and resources")
; It is unchecked by default, so a normal uninstall removes the application and
; leaves every chat, memory, setting, credential, model, runtime, voice and tool
; exactly where it is. Ticking it asks for one final confirmation.
;
; electron-builder compiles this script twice. The FIRST pass (BUILD_UNINSTALLER
; defined) is the only one that calls WriteUninstaller; the SECOND pass packs the
; already-built uninstaller with File. Any "un." function left visible in that
; second pass is uninstaller code in a script that never calls WriteUninstaller,
; which is NSIS warning 6020 — and electron-builder treats warnings as errors,
; so no uninstaller was produced at all. Keep every "un." symbol inside the
; uninstaller pass; the macros above stay defined for both passes because
; electron-builder only inserts them where they belong.
!ifdef BUILD_UNINSTALLER

Var FridayUnDeleteData
; The FRIDAY folder as a checkbox shows it (un.FridayShownRoot).
Var FridayUnShown
; Source checkout only: the box "keep my source code" under the delete box.
Var FridayUnKeepSource

!macro customUnWelcomePage
  UninstPage custom un.FridayDataPagePre un.FridayDataPageLeave
!macroend

; Out: $FridayUnShown the FRIDAY folder with every "&" doubled, for the label of a checkbox. $R0-$R1 are saved and restored.
Function un.FridayShownRoot
  Push $R0
  Push $R1
  StrCpy $FridayUnShown ""
  StrCpy $R0 0
  friday_shown_next:
    StrCpy $R1 "$FridayUnRoot" 1 $R0
    StrCmp $R1 "" friday_shown_done
    ${If} $R1 == "&"
      StrCpy $R1 "&&"
    ${EndIf}
    StrCpy $FridayUnShown "$FridayUnShown$R1"
    IntOp $R0 $R0 + 1
    Goto friday_shown_next
  friday_shown_done:
  Pop $R1
  Pop $R0
FunctionEnd

Function un.FridayDataPagePre
  ; NSIS still calls the Pre function of a page in a silent uninstall. Without
  ; this exit the code below would reset the mode that customUnInit took from
  ; /DELETEDATA back to "keep", so a scripted "Delete all FRIDAY data" kept
  ; everything. A silent uninstall has no page: its decision is already made.
  ${If} ${Silent}
    Abort
  ${EndIf}
  ; Authoritative read of the data root for the whole uninstall, with a pointer to the program's own files corrected to
  ; the FRIDAY folder first, so the page names the real folder and offers what the uninstall will really do.
  ReadRegStr $FridayUnRoot HKCU "Software\FRIDAY" "WorkspacePath"
  Call un.FridayRepairPointer
  StrCpy $FridayUnMode "keep"
  StrCpy $FridayUnWipeSource "0"
  ${If} "${PRODUCT_NAME}" == "FRIDAY Test"
    Abort
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "Uninstall FRIDAY" "Choose what happens to your FRIDAY data."
  nsDialogs::Create 1018
  Pop $0
  ${If} $0 == error
    Abort
  ${EndIf}

  ; What each choice removes and what it leaves, before he chooses: the uninstall-keep and uninstall-erase columns of the
  ; contract's table (phaseTable in electron/friday-contract.cjs) in plain words, held to it by uninstall-contract.test.ts.
  ${NSD_CreateLabel} 0 0 100% 33u "KEEP MY DATA (as long as the box is not ticked). Removed: the program ($INSTDIR), caches and start-up entries. Kept: chats, memory, settings, keys, projects, your agents and skills, models, downloads, installations and safety copies. FRIDAY installed into this folder again finds and uses them."
  Pop $1
  ; 128 = SS_NOPREFIX: a "&" in a folder name is shown as it is, not taken for a shortcut key.
  ${NSD_AddStyle} $1 128

  Call un.FridayDetectSource
  ; The box says what it will really do: the same ownership test customUnInstall makes.
  Call un.FridayProbeOwned
  ${If} $FridayUnRoot != ""
    ${NSD_CreateLabel} 0 35u 100% 17u "FRIDAY folder: $FridayUnRoot"
    Pop $1
    ${NSD_AddStyle} $1 128
    ; A checkbox has no such style: there a "&" is written twice.
    Call un.FridayShownRoot
    ${If} $FridayUnOwned != "1"
    ${AndIf} $FridayUnProven != "1"
      ; FRIDAY did not make this folder and cannot prove it is its install folder (or this program is not in it, or it is
      ; reached through a link): the box removes only FRIDAY's own data folders, and the folder stays. A folder FRIDAY proves is
      ; its install folder (Setup adopted it and put its own files in it first) takes the branches below: the whole folder,
      ; after the question that lists what is in it.
      ${NSD_CreateCheckbox} 0 52u 100% 20u "Delete FRIDAY's own data folders too - the folder and your other files stay (cannot be undone)"
      Pop $FridayUnDeleteData
      ${NSD_SetState} $FridayUnDeleteData ${BST_UNCHECKED}
    ${ElseIf} $FridayUnSource == "1"
      ; The folder is the Git checkout FRIDAY was built from. The box means complete removal, as everywhere else; the
      ; second box below it is the way to keep the code (it is only read when the first box is ticked).
      ${NSD_CreateCheckbox} 0 52u 100% 20u "Delete all FRIDAY data too - complete removal of $FridayUnShown (cannot be undone)"
      Pop $FridayUnDeleteData
      ${NSD_SetState} $FridayUnDeleteData ${BST_UNCHECKED}
      ${NSD_CreateCheckbox} 12u 73u 96% 18u "This is also FRIDAY's source folder (package.json): the source code and its Git history go too. Tick here to keep the code."
      Pop $FridayUnKeepSource
      ${NSD_SetState} $FridayUnKeepSource ${BST_UNCHECKED}
    ${Else}
      ; FRIDAY Test installed in the same folder (or a profile an update set aside) keeps its files: the box then says the
      ; folder stays, exactly as the question after it does.
      Call un.FridayHasTestKeep
      ${If} ${FileExists} "$FridayUnRoot\TestApp\FRIDAY.exe"
      ${OrIf} $FridayUnTestKeep == "1"
        ${NSD_CreateCheckbox} 0 52u 100% 20u "Delete all FRIDAY data too - FRIDAY's own program and data folders in $FridayUnShown; FRIDAY Test and your other files stay (cannot be undone)"
      ${Else}
        ${NSD_CreateCheckbox} 0 52u 100% 20u "Delete all FRIDAY data too - the whole folder $FridayUnShown (cannot be undone)"
      ${EndIf}
      Pop $FridayUnDeleteData
      ${NSD_SetState} $FridayUnDeleteData ${BST_UNCHECKED}
    ${EndIf}
    ; A folder the uninstall refuses to delete (a drive, a user or system folder): the box stays visible but cannot be
    ; ticked, so the page never offers what the uninstall would not do.
    ${If} $FridayUnProbeRefused == "1"
      EnableWindow $FridayUnDeleteData 0
    ${EndIf}
    ${If} $FridayUnOwned == "1"
    ${OrIf} $FridayUnProven == "1"
      ${NSD_CreateLabel} 0 93u 100% 47u "IF YOU ERASE: every program, service, scheduled task and start-up entry of FRIDAY is stopped first. Then everything of FRIDAY's goes, and the folder itself. Files FRIDAY did not make are named and go only after a yes of their own. What a program still holds is named and removed at your next sign-in. Python, Ollama and other programs elsewhere on this PC stay."
      Pop $1
    ${EndIf}

  ${Else}
    StrCpy $FridayUnDeleteData ""
    ${NSD_CreateLabel} 0 28u 100% 20u "No FRIDAY data folder is registered on this PC - only the application will be removed."
    Pop $1
  ${EndIf}

  nsDialogs::Show
FunctionEnd

Function un.FridayDataPageLeave
  StrCpy $FridayUnMode "keep"
  StrCpy $FridayUnWipeSource "0"
  StrCpy $FridayUnConfirmRoot "0"
  StrCpy $FridayUnForeignNote ""
  StrCpy $FridayUnKeepOthers "1"
  ${If} $FridayUnDeleteData != ""
    ${NSD_GetState} $FridayUnDeleteData $0
    ${If} $0 == ${BST_CHECKED}
      ; The question says what the uninstall will really do: the same ownership test customUnInstall makes (the mark, the
      ; registered folder and the parent of this program folder are one folder, none of them through a link). Any other
      ; folder loses only FRIDAY's own data folders.
      StrCpy $FridayUnTestNote ""
      StrCpy $FridayUnFolderLine "FRIDAY and every program running from that folder are stopped first, then the folder itself is removed. Close any command window or editor that is open inside it first."
      Call un.FridayHasTestKeep
      ${If} $FridayUnTestKeep == "1"
        StrCpy $FridayUnTestNote "$\r$\n(A FRIDAY Test profile an update set aside is here too: it stays.)"
      ${EndIf}
      ${If} ${FileExists} "$FridayUnRoot\TestApp\FRIDAY.exe"
        StrCpy $FridayUnTestNote "$\r$\n(FRIDAY Test is installed here too: its program and its own data stay.)"
      ${EndIf}
      ${If} $FridayUnTestNote != ""
        StrCpy $FridayUnFolderLine "FRIDAY and every program running from that folder are stopped first; the folder itself stays, with FRIDAY Test's files in it."
      ${EndIf}
      Call un.FridayProbeOwned
      ${If} $FridayUnOwned != "1"
      ${AndIf} $FridayUnProven != "1"
        MessageBox MB_YESNO|MB_ICONSTOP|MB_DEFBUTTON2 \
          "FRIDAY did not make this folder, or this program is not in it:$\r$\n$FridayUnRoot$\r$\n$\r$\nOnly FRIDAY's own data folders in it that FRIDAY knows were not there before it came (memory, conversations, brain-data, database, security, voices, models, runtime) are permanently deleted. The folder and your other files stay, and FRIDAY tells you what is left in it.$\r$\nThis cannot be undone. Delete FRIDAY's data folders?" \
          /SD IDNO IDYES friday_confirm_delete
        Abort
      ${EndIf}
      Call un.FridayDetectSource
      ${If} $FridayUnSource == "1"
        ${NSD_GetState} $FridayUnKeepSource $1
        ${If} $1 == ${BST_CHECKED}
          MessageBox MB_YESNO|MB_ICONSTOP|MB_DEFBUTTON2 \
            "This permanently deletes FRIDAY's data in:$\r$\n$FridayUnRoot$FridayUnTestNote$\r$\n$\r$\nChats, memory, settings, credentials, models, runtimes and voices.$\r$\nYour source code and Git history in that folder are not touched.$\r$\nThis cannot be undone. Delete FRIDAY's data?" \
            /SD IDNO IDYES friday_confirm_delete
        ${Else}
          MessageBox MB_YESNO|MB_ICONSTOP|MB_DEFBUTTON2 \
            "This permanently deletes FRIDAY, all her data AND her source code in:$\r$\n$FridayUnRoot$FridayUnTestNote$\r$\n$\r$\nThis folder is also the folder of FRIDAY's source code (package.json is in it). Chats, memory, settings, keys, projects, your agents and skills, models, downloads, installations and safety copies go, and the source code, Git history and build output go too.$\r$\n$FridayUnFolderLine$\r$\nThis cannot be undone. Delete all of it?" \
            /SD IDNO IDYES friday_confirm_wipe
        ${EndIf}
      ${Else}
        ${If} $FridayUnTestNote != ""
          MessageBox MB_YESNO|MB_ICONSTOP|MB_DEFBUTTON2 \
            "This permanently deletes FRIDAY's own program and data folders in:$\r$\n$FridayUnRoot$FridayUnTestNote$\r$\n$\r$\nChats, memory, settings, credentials, models, runtimes and voices. Files and folders of yours in it that FRIDAY did not make stay.$\r$\n$FridayUnFolderLine$\r$\nThis cannot be undone. Delete all FRIDAY data?" \
            /SD IDNO IDYES friday_confirm_delete
        ${Else}
          MessageBox MB_YESNO|MB_ICONSTOP|MB_DEFBUTTON2 \
            "This permanently deletes FRIDAY and all her data in:$\r$\n$FridayUnRoot$\r$\n$\r$\nChats, memory, settings, keys, projects, your agents and skills, models, downloads, installations and safety copies go, and the folder itself. If it holds files FRIDAY did not make, they are named next and you decide about them.$\r$\n$FridayUnFolderLine$\r$\nThis cannot be undone. Delete all FRIDAY data?" \
            /SD IDNO IDYES friday_confirm_delete
        ${EndIf}
      ${EndIf}
      Abort
      friday_confirm_wipe:
      StrCpy $FridayUnWipeSource "1"
      friday_confirm_delete:
      ; What no class of the contract knows is his. It is named, and only a yes of its own takes it; No keeps it with the folder
      ; around it, Cancel goes back to the page. In a source folder whose code stays, every other file stays anyway.
      ${If} $FridayUnOwned == "1"
      ${OrIf} $FridayUnProven == "1"
        ${If} $FridayUnSource != "1"
        ${OrIf} $FridayUnWipeSource == "1"
          Call un.FridayListForeign
        ${EndIf}
      ${EndIf}
      ${If} $FridayUnForeignNote != ""
        MessageBox MB_YESNOCANCEL|MB_ICONEXCLAMATION|MB_DEFBUTTON2 \
          "FRIDAY did not make these files and folders in:$\r$\n$FridayUnRoot$\r$\n$\r$\n$FridayUnForeignNote$\r$\n$\r$\nDelete them too?$\r$\n$\r$\nYes: they are deleted with the folder. This cannot be undone.$\r$\nNo: they stay where they are, and so does the folder around them. Everything of FRIDAY's goes." \
          /SD IDNO IDNO friday_others_stay IDCANCEL friday_others_cancel
        StrCpy $FridayUnKeepOthers "0"
        Goto friday_others_stay
        friday_others_cancel:
        StrCpy $FridayUnWipeSource "0"
        Abort
        friday_others_stay:
      ${EndIf}
      StrCpy $FridayUnMode "delete"
      ; The YES above was the explicit confirmation of a proven folder: customUnInstall treats it as owned from here on.
      ${If} $FridayUnProven == "1"
        StrCpy $FridayUnConfirmRoot "1"
      ${EndIf}
    ${EndIf}
  ${EndIf}
FunctionEnd

!endif

; electron-builder's removal of the program folder, kept as it is and then checked. The stock section removes "$INSTDIR" with
; RMDir /r (an update moves the files aside first, so a busy file puts the old program back) and reports success whatever is
; left: a file an antivirus, the indexer or an unseen FRIDAY process still held left the program folder behind, the Apps &
; Features entry gone and the uninstaller exiting 0. Now a program folder that is still there after the removal is retried
; (and at the next sign-in, by the cleanup customUnInstall registers), written to the install log, shown to the owner and
; ends the uninstall with exit code 2. The detached sweeper customUnInstall started keeps retrying for about a minute and a half on its own.
!macro customRemoveFiles
  ${If} ${isUpdated}
    CreateDirectory "$PLUGINSDIR\old-install"

    Push ""
    Call un.atomicRMDir
    Pop $R0

    ${If} $R0 != 0
      DetailPrint "File is busy, aborting: $R0"

      ; Attempt to restore previous directory
      Push ""
      Call un.restoreFiles
      Pop $R0

      Abort `Can't rename "$INSTDIR" to "$PLUGINSDIR\old-install".`
    ${EndIf}
  ${EndIf}

  ; Move out of $INSTDIR so it can be removed
  SetOutPath $TEMP
  ; Remove all files (or remaining shallow directories from the block above). A program folder that still holds a junction
  ; or link customUnInstall could not remove is not walked (RMDir /r would delete what the link points to).
  ${If} $FridayUnAppSafe != "0"
    RMDir /r $INSTDIR
  ${EndIf}
  ${IfNot} ${isUpdated}
  ${AndIf} ${FileExists} "$INSTDIR\FRIDAY.exe"
  ${AndIf} $FridayUnAppSafe != "0"
    ; Still there: something holds it. /REBOOTOK only asks (this uninstaller has no administrator rights, so Windows
    ; cannot delete at the next restart): the sweeper keeps retrying, and FRIDAY tries again at the next sign-in. No restart
    ; is offered on the last page for it.
    RMDir /r /REBOOTOK $INSTDIR
    SetRebootFlag false
  ${EndIf}
  ; The erased FRIDAY folder held only the program by now: it goes at once when it is empty (RMDir without /r), and the sweeper
  ; retries it. Both are "" for a keep, for a folder that is not FRIDAY's, and for an update.
  ${If} $FridayUnSweep != ""
    RMDir "$FridayUnSweep"
  ${EndIf}
  ${If} $FridayUnSweepEmpty != ""
    RMDir "$FridayUnSweepEmpty"
  ${EndIf}
  ${IfNot} ${isUpdated}
  ${AndIf} ${FileExists} "$INSTDIR\FRIDAY.exe"
    DetailPrint "The program folder could not be removed:"
    DetailPrint "  $INSTDIR"
    DetailPrint "A program still holds a file in it."
    ${If} $FridayUnRoot != ""
    ${AndIf} ${FileExists} "$FridayUnRoot\logs\*.*"
      ClearErrors
      FileOpen $R7 "$FridayUnRoot\logs\setup.log" a
      ${IfNot} ${Errors}
        FileSeek $R7 0 END
        FileWrite $R7 "${PRODUCT_NAME} ${FRIDAY_DISPLAY_VERSION} uninstall: the program folder could not be removed, a program still holds a file in it.$\r$\n"
        FileClose $R7
      ${EndIf}
      ClearErrors
    ${EndIf}
    MessageBox MB_OK|MB_ICONEXCLAMATION "FRIDAY could not remove its program folder:$\r$\n$INSTDIR$\r$\n$\r$\nA program (an antivirus, the indexer or a FRIDAY process) still holds a file in it, or it holds a link FRIDAY could not remove. Close that program, then delete the folder by hand; FRIDAY also tries again for a few minutes and at your next sign-in." /SD IDOK
    SetErrorLevel 2
  ${EndIf}
!macroend

; electron-builder's hooks for the old uninstaller's result (FridayOldUninstallCheck above), one for each key it checks; the
; CurrentUser one is for the all-users mode FRIDAY never uses (customInstallMode). Kept last, after customUnInstall, whose
; name starts the same way. Setup's pass only: installUtil.nsh, which inserts them, belongs to Setup.
!ifndef BUILD_UNINSTALLER
!macro customUnInstallCheck
  !insertmacro FridayOldUninstallCheck
!macroend

!macro customUnInstallCheckCurrentUser
  !insertmacro FridayOldUninstallCheck
!macroend
!endif
