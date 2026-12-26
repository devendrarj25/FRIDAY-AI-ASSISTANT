param(
  [Parameter(Mandatory = $true)]
  [string]$InstallDir,
  # Delete-everything uninstall: the whole FRIDAY folder. Anything that runs from it, or has it as its current
  # directory, is stopped too, so the folder can really be removed afterwards.
  [string]$ReleaseRoot = '',
  # Delete FRIDAY's data from a source checkout and keep the code: only FRIDAY's own helpers that work on files in that
  # folder are stopped (the kernel's Python, a model server or runner, a FRIDAY started from a build in it). The owner's
  # shells, editors, Node tools and anything that merely stands in the folder are left alone.
  [string]$HelperRoot = '',
  # Uninstall that keeps the data: the FRIDAY folder. Only programs FRIDAY runs out of its runtime, engines, training and .venv
  # folders, and model servers that serve a file from its models folder, are stopped. Anything else of the owner's stays open.
  [string]$ServiceRoot = '',
  [int]$GraceSeconds = 10,
  [int]$ForceSeconds = 20
)

# Exit codes: 0 FRIDAY is closed and its files are free; 3 a FRIDAY process is still running (each is named on a
# "Still running:" line). Any other code means this script itself could not run (an execution policy set by Group
# Policy, a blocked script), so the caller can fall back to its own simpler closer instead of refusing forever.
$ErrorActionPreference = 'SilentlyContinue'

# Setup is a 32-bit program, so the PowerShell it starts from System32 is the 32-bit one, which cannot read the
# current directory of a 64-bit process. Run this same script again in the 64-bit PowerShell and return its result.
if ([Environment]::Is64BitOperatingSystem -and -not [Environment]::Is64BitProcess) {
  $native = Join-Path $env:SystemRoot 'sysnative\WindowsPowerShell\v1.0\powershell.exe'
  if (Test-Path -LiteralPath $native -PathType Leaf) {
    $again = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $PSCommandPath,
      '-InstallDir', $InstallDir, '-GraceSeconds', [string]$GraceSeconds, '-ForceSeconds', [string]$ForceSeconds)
    if ($ReleaseRoot) { $again += @('-ReleaseRoot', $ReleaseRoot) }
    if ($HelperRoot) { $again += @('-HelperRoot', $HelperRoot) }
    if ($ServiceRoot) { $again += @('-ServiceRoot', $ServiceRoot) }
    & $native @again
    exit $LASTEXITCODE
  }
}

$installRoot = [IO.Path]::GetFullPath($InstallDir).TrimEnd('\')
$fridayExe = Join-Path $installRoot 'FRIDAY.exe'
$roots = @($installRoot)
if ($ReleaseRoot) {
  $extra = [IO.Path]::GetFullPath($ReleaseRoot).TrimEnd('\')
  if ($extra -and ($roots -notcontains $extra)) { $roots += $extra }
}
$helperRoots = @()
if ($HelperRoot) {
  $extra = [IO.Path]::GetFullPath($HelperRoot).TrimEnd('\')
  if ($extra) { $helperRoots += $extra }
}
$serviceRoots = @()
$modelRoots = @()
if ($ServiceRoot) {
  $extra = [IO.Path]::GetFullPath($ServiceRoot).TrimEnd('\')
  if ($extra) {
    foreach ($name in @('runtime', 'engines', 'training', '.venv')) { $serviceRoots += "$extra\$name" }
    $modelRoots += "$extra\models"
  }
}

# FRIDAY Test installed in the same FRIDAY folder (<root>\TestApp) is a separate program that this uninstall keeps: it is
# never stopped because the folder around it is released. Only when FRIDAY Test itself is the program being closed does
# its folder count.
function Get-TestAppSkips {
  $found = @()
  foreach ($extra in @($roots + $helperRoots)) {
    if ([string]::Equals($extra, $installRoot, [StringComparison]::OrdinalIgnoreCase)) { continue }
    $testApp = "$extra\TestApp"
    if ([string]::Equals($testApp, $installRoot, [StringComparison]::OrdinalIgnoreCase)) { continue }
    if (Test-Path -LiteralPath "$testApp\FRIDAY.exe" -PathType Leaf) { $found += "$testApp\" }
  }
  return $found
}
$skips = @(Get-TestAppSkips)

# Setup or the uninstaller started this script, so it and every process above it are never selected.
function Get-AncestorIds {
  $ids = @{}
  $id = $PID
  for ($i = 0; $i -lt 8 -and $id; $i++) {
    $ids[[int]$id] = $true
    $row = Get-CimInstance Win32_Process -Filter "ProcessId=$id" | Select-Object -First 1
    if (-not $row) { break }
    $id = [int]$row.ParentProcessId
    if ($ids.ContainsKey($id)) { break }
  }
  return $ids
}
$ancestors = Get-AncestorIds
$programPrefix = "$installRoot\"
# Interpreters FRIDAY starts on its own files. Their executable can live outside the program folder (a system
# Python or Node), but their command line names a file inside it, and they start with the program folder as their
# current directory, which keeps an empty "<root>\App" alive after an uninstall.
$workerNames = @('python', 'pythonw', 'node')
# Helpers a whole-root release also stops (a prefix of the executable's name): FRIDAY starts them with files under the root.
$helperPrefixes = @('llama', 'whisper', 'ollama', 'piper', 'kokoro', 'ffmpeg', 'sherpa', 'vosk', 'openwakeword', 'tesseract')

# A program FRIDAY started and left running (Ollama, a runner, a terminal tool) inherits FRIDAY's current directory,
# which is the program folder, and keeps that folder (and the FRIDAY folder around it) from being deleted: Windows
# answers "try again" even when every file inside is gone. Its current directory is read from the process itself.
# Shells, file managers, editors and Git clients are never stopped for that: they belong to the owner.
$ownerNames = @(
  'cmd', 'powershell', 'pwsh', 'conhost', 'openconsole', 'windowsterminal', 'wt', 'explorer', 'code', 'devenv',
  'notepad', 'notepad++', 'sublime_text', 'bash', 'mintty', 'wsl', 'wslhost', 'git-bash', 'rider64', 'idea64',
  'pycharm64', 'taskmgr', 'procexp', 'procexp64', 'searchindexer', 'msedge', 'chrome', 'firefox',
  'git', 'nvim', 'vim', 'gvim', 'cursor', 'zed', 'lazygit', 'tortoisegitproc', 'githubdesktop', '7zfm', 'totalcmd',
  'totalcmd64'
)
$cwdReader = $false
try {
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FridayCwd {
  [StructLayout(LayoutKind.Sequential)]
  struct ProcessBasicInformation {
    public IntPtr ExitStatus; public IntPtr PebBaseAddress; public IntPtr AffinityMask;
    public IntPtr BasePriority; public IntPtr UniqueProcessId; public IntPtr InheritedFromUniqueProcessId;
  }
  [DllImport("ntdll.dll")]
  static extern int NtQueryInformationProcess(IntPtr process, int infoClass, ref ProcessBasicInformation info, int size, out int returned);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("kernel32.dll", SetLastError = true)]
  static extern bool ReadProcessMemory(IntPtr process, IntPtr address, byte[] buffer, IntPtr size, out IntPtr read);
  [DllImport("kernel32.dll")]
  static extern bool CloseHandle(IntPtr handle);
  // x64 layout: PEB.ProcessParameters at 0x20, RTL_USER_PROCESS_PARAMETERS.CurrentDirectory.DosPath at 0x38.
  public static string Get(int pid) {
    if (IntPtr.Size != 8) return null;
    IntPtr handle = OpenProcess(0x0410, false, pid);
    if (handle == IntPtr.Zero) return null;
    try {
      ProcessBasicInformation info = new ProcessBasicInformation();
      int returned;
      if (NtQueryInformationProcess(handle, 0, ref info, Marshal.SizeOf(typeof(ProcessBasicInformation)), out returned) != 0) return null;
      if (info.PebBaseAddress == IntPtr.Zero) return null;
      byte[] pointer = new byte[8];
      IntPtr read;
      if (!ReadProcessMemory(handle, IntPtr.Add(info.PebBaseAddress, 0x20), pointer, (IntPtr)8, out read)) return null;
      IntPtr parameters = (IntPtr)BitConverter.ToInt64(pointer, 0);
      if (parameters == IntPtr.Zero) return null;
      byte[] unicode = new byte[16];
      if (!ReadProcessMemory(handle, IntPtr.Add(parameters, 0x38), unicode, (IntPtr)16, out read)) return null;
      int length = BitConverter.ToUInt16(unicode, 0);
      IntPtr buffer = (IntPtr)BitConverter.ToInt64(unicode, 8);
      if (length <= 0 || length > 8192 || buffer == IntPtr.Zero) return null;
      byte[] text = new byte[length];
      if (!ReadProcessMemory(handle, buffer, text, (IntPtr)length, out read)) return null;
      return System.Text.Encoding.Unicode.GetString(text);
    } catch { return null; } finally { CloseHandle(handle); }
  }
}
'@
  $cwdReader = $true
} catch {
  $cwdReader = $false
}
# One read per process and scan. The cache is emptied at the start of every scan (Get-FridayProcesses): Windows reuses a
# freed process id quickly, and a stale entry would select an unrelated program that got the id of a stopped one.
$cwdCache = @{}

# A path or a command line position inside FRIDAY Test's program folder, when that folder is kept ($skips).
function Test-SkippedPath([string]$Full) {
  foreach ($skip in $skips) {
    if ($Full.StartsWith($skip, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    if ([string]::Equals($Full, $skip.TrimEnd('\'), [StringComparison]::OrdinalIgnoreCase)) { return $true }
  }
  return $false
}

function Test-PathUnder([string]$Path, $List) {
  if (-not $Path) { return $false }
  try { $full = [IO.Path]::GetFullPath($Path).TrimEnd('\') } catch { return $false }
  if (Test-SkippedPath $full) { return $false }
  foreach ($root in $List) {
    if ([string]::Equals($full, $root, [StringComparison]::OrdinalIgnoreCase)) { return $true }
    if ($full.StartsWith("$root\", [StringComparison]::OrdinalIgnoreCase)) { return $true }
  }
  return $false
}

function Test-UnderRoots([string]$Path) {
  return (Test-PathUnder $Path $roots)
}

function Test-CwdHolder($Process) {
  if (-not $cwdReader) { return $false }
  $id = [int]$Process.ProcessId
  if ($id -le 4 -or $ancestors.ContainsKey($id)) { return $false }
  $base = [IO.Path]::GetFileNameWithoutExtension([string]$Process.Name).ToLowerInvariant()
  if ($ownerNames -contains $base) { return $false }
  if (-not $cwdCache.ContainsKey($id)) { $cwdCache[$id] = [FridayCwd]::Get($id) }
  return (Test-UnderRoots $cwdCache[$id])
}

# Every place the command line names a file under one of the folders counts, except a file in a kept FRIDAY Test.
function Test-CommandLineUnder([string]$CommandLine, $List) {
  if (-not $CommandLine) { return $false }
  foreach ($root in $List) {
    $at = $CommandLine.IndexOf("$root\", [StringComparison]::OrdinalIgnoreCase)
    while ($at -ge 0) {
      $kept = $false
      foreach ($skip in $skips) {
        if ($CommandLine.Substring($at).StartsWith($skip, [StringComparison]::OrdinalIgnoreCase)) { $kept = $true; break }
      }
      if (-not $kept) { return $true }
      $at = $CommandLine.IndexOf("$root\", $at + 1, [StringComparison]::OrdinalIgnoreCase)
    }
  }
  return $false
}

function Test-CommandLineUnderRoots([string]$CommandLine) {
  return (Test-CommandLineUnder $CommandLine $roots)
}

# Interpreters and helpers FRIDAY starts on its own files: the kernel (python in <root>\runtime or <root>\App), a model
# server or runner (llama, whisper, ollama, started by FRIDAY with a model under <root>), node tools. Their executable can
# live outside the folder and their current directory in %TEMP%, but their command line names a file inside it. When only the
# program folder is released a worker must run on a file under that folder; when the whole root is released, any file in it.
function Test-FridayWorker($Process) {
  if (-not $Process.CommandLine) { return $false }
  if ($ancestors.ContainsKey([int]$Process.ProcessId)) { return $false }
  $base = [IO.Path]::GetFileNameWithoutExtension([string]$Process.Name).ToLowerInvariant()
  if ($ownerNames -contains $base) { return $false }
  if ($workerNames -contains $base) {
    return (Test-CommandLineUnderRoots $Process.CommandLine)
  }
  if ($ReleaseRoot) {
    foreach ($prefix in $helperPrefixes) {
      if ($base.StartsWith($prefix, [StringComparison]::Ordinal)) { return (Test-CommandLineUnderRoots $Process.CommandLine) }
    }
  }
  return $false
}

# A portable FRIDAY of this install runs from a copy the portable launcher unpacked into the temp folder, so its program is
# under neither folder. It is this install's own only when its command line points into the released root (its data folder or
# an argument under the root); one that cannot be tied to the root is another FRIDAY and is left alone.
function Test-PortableFriday($Process) {
  if (-not $ReleaseRoot) { return $false }
  if ($ancestors.ContainsKey([int]$Process.ProcessId)) { return $false }
  $name = [IO.Path]::GetFileName([string]$Process.Name).ToLowerInvariant()
  if (-not $name.StartsWith('friday') -or -not $name.EndsWith('.exe')) { return $false }
  return (Test-CommandLineUnderRoots $Process.CommandLine)
}

# -HelperRoot (FRIDAY's data leaves a source checkout, the code stays): only FRIDAY's own programs that work on files in the
# checkout are selected. That is the kernel's Python, a model server or runner (helperPrefixes), and a FRIDAY started from a
# build in the checkout or tied to it by its command line. Node, the owner's tools and current-directory holders are never
# selected for this folder: the checkout and everything the owner runs in it stay.
function Test-HelperRootProcess($Process) {
  if ($helperRoots.Count -eq 0) { return $false }
  if ($ancestors.ContainsKey([int]$Process.ProcessId)) { return $false }
  $name = [IO.Path]::GetFileName([string]$Process.Name).ToLowerInvariant()
  $base = [IO.Path]::GetFileNameWithoutExtension($name)
  if ($ownerNames -contains $base) { return $false }
  if ($name.StartsWith('friday') -and $name.EndsWith('.exe')) {
    if (Test-PathUnder $Process.ExecutablePath $helperRoots) { return $true }
    return (Test-CommandLineUnder $Process.CommandLine $helperRoots)
  }
  if ($base -eq 'python' -or $base -eq 'pythonw') { return (Test-CommandLineUnder $Process.CommandLine $helperRoots) }
  foreach ($prefix in $helperPrefixes) {
    if ($base.StartsWith($prefix, [StringComparison]::Ordinal)) { return (Test-CommandLineUnder $Process.CommandLine $helperRoots) }
  }
  return $false
}

# -ServiceRoot (the program leaves, the data stays): a program that runs out of FRIDAY's own installations in the folder, an
# interpreter started on a file in them, and a model server that names one of FRIDAY's model files.
function Test-ServiceProcess($Process) {
  if ($serviceRoots.Count -eq 0) { return $false }
  if ($ancestors.ContainsKey([int]$Process.ProcessId)) { return $false }
  $base = [IO.Path]::GetFileNameWithoutExtension([string]$Process.Name).ToLowerInvariant()
  if ($ownerNames -contains $base) { return $false }
  if (Test-PathUnder $Process.ExecutablePath $serviceRoots) { return $true }
  if ($workerNames -contains $base) { return (Test-CommandLineUnder $Process.CommandLine $serviceRoots) }
  foreach ($prefix in $helperPrefixes) {
    if ($base.StartsWith($prefix, [StringComparison]::Ordinal)) {
      return (Test-CommandLineUnder $Process.CommandLine ($serviceRoots + $modelRoots))
    }
  }
  return $false
}

function Get-FridayProcesses {
  $cwdCache.Clear()
  @(Get-CimInstance Win32_Process | Where-Object {
    if ($ancestors.ContainsKey([int]$_.ProcessId)) { return $false }
    ($_.ExecutablePath -and
    ([string]::Equals([IO.Path]::GetFullPath($_.ExecutablePath), $fridayExe, [StringComparison]::OrdinalIgnoreCase) -or
      (Test-UnderRoots $_.ExecutablePath))) -or
    (Test-FridayWorker $_) -or
    (Test-PortableFriday $_) -or
    (Test-HelperRootProcess $_) -or
    (Test-ServiceProcess $_) -or
    (Test-CwdHolder $_)
  })
}

# The installed FRIDAY.exe can be an ancestor of this script: an in-app update starts the update launcher, which starts
# Setup, which starts this script. It quits on its own; if its quit hangs it is still holding FRIDAY.exe, so after the grace
# period it alone is ended, never with /T: its tree is the launcher, Setup and this script.
function Get-FridayAncestors {
  $found = @()
  foreach ($id in @($ancestors.Keys)) {
    if ([int]$id -eq $PID -or [int]$id -le 4) { continue }
    $row = Get-CimInstance Win32_Process -Filter "ProcessId=$id" | Select-Object -First 1
    if (-not $row -or -not $row.ExecutablePath) { continue }
    if ([string]::Equals([IO.Path]::GetFullPath($row.ExecutablePath), $fridayExe, [StringComparison]::OrdinalIgnoreCase)) {
      $found += $row
    }
  }
  return $found
}

function Stop-FridayTrees([bool]$Force) {
  foreach ($process in Get-FridayProcesses) {
    $arguments = @('/PID', [string]$process.ProcessId, '/T')
    if ($Force) { $arguments += '/F' }
    Start-Process -FilePath "$env:SystemRoot\System32\taskkill.exe" -ArgumentList $arguments -WindowStyle Hidden -Wait | Out-Null
  }
  if ($Force) {
    foreach ($process in @(Get-FridayAncestors)) {
      $arguments = @('/PID', [string]$process.ProcessId, '/F')
      Start-Process -FilePath "$env:SystemRoot\System32\taskkill.exe" -ArgumentList $arguments -WindowStyle Hidden -Wait | Out-Null
    }
  }
}

function Test-ExclusiveFile([string]$Path) {
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $true }
  try {
    $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
    $stream.Dispose()
    return $true
  } catch {
    return $false
  }
}

function Test-FilesFree {
  $lockTargets = @(
    $fridayExe,
    (Join-Path $installRoot 'resources\app.asar'),
    (Join-Path $installRoot 'resources\electron.asar')
  )
  foreach ($target in $lockTargets) {
    if (-not (Test-ExclusiveFile $target)) { return $false }
  }
  return $true
}

function Test-FridayReleased {
  if (@(Get-FridayProcesses).Count -gt 0) { return $false }
  if (@(Get-FridayAncestors).Count -gt 0) { return $false }
  return (Test-FilesFree)
}

# A FRIDAY started "Run as administrator" cannot be read or stopped from Setup, which runs without elevation: Windows hides its
# path and command line, so no rule above can see it. It is looked for by its name only while the program's files are still
# held, so an antivirus or indexer hold on its own never counts.
# Read from the same process list as every other rule, so a process already named above is never named twice.
function Get-HiddenFriday($Named) {
  $name = [IO.Path]::GetFileName($fridayExe).Replace("'", "''")
  $known = @($Named | ForEach-Object { [int]$_.ProcessId })
  @(Get-CimInstance Win32_Process -Filter "Name='$name'" | Where-Object {
    -not $_.ExecutablePath -and [int]$_.ProcessId -ne $PID -and -not $ancestors.ContainsKey([int]$_.ProcessId) -and
    ($known -notcontains [int]$_.ProcessId)
  })
}

Stop-FridayTrees $false
$deadline = (Get-Date).AddSeconds($GraceSeconds)
while ((Get-Date) -lt $deadline) {
  if (Test-FridayReleased) { exit 0 }
  Start-Sleep -Milliseconds 250
}

# Only trees rooted at the installed FRIDAY.exe, Python or Node started on a file inside the program folder, programs
# that run from the folders being released and programs that stand in them are forced; unrelated Electron, Python,
# Node and browser processes, and the owner's shells and editors, are never selected by this script. An installed
# FRIDAY.exe that started this script and did not quit in the grace period is ended on its own, without its tree.
Stop-FridayTrees $true
$deadline = (Get-Date).AddSeconds($ForceSeconds)
while ((Get-Date) -lt $deadline) {
  if (Test-FridayReleased) { exit 0 }
  Start-Sleep -Milliseconds 250
}

# Final verdict is based on processes. A lingering exclusive-open failure
# (antivirus / indexer scanning the folder) must not block Setup or Uninstall
# once every FRIDAY process is gone. A holder that remains is named, so the uninstaller log shows what still uses the folder.
$remaining = @(Get-FridayProcesses) + @(Get-FridayAncestors)
$hidden = @()
if (-not (Test-FilesFree)) { $hidden = @(Get-HiddenFriday $remaining) }
if ($remaining.Count -eq 0 -and $hidden.Count -eq 0) { exit 0 }
foreach ($process in $remaining) {
  Write-Output ("Still running: {0} (process {1})" -f $process.Name, $process.ProcessId)
}
foreach ($process in $hidden) {
  Write-Output ("Still running: {0} (process {1}) - it runs as administrator; close it from its tray icon or Task Manager" -f $process.Name, $process.ProcessId)
}
exit 3
