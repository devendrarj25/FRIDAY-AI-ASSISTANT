param(
  # Only the PC-level toolchain (Node.js, Python, Git, PowerShell, npm, FFmpeg,
  # Tesseract, the Visual C++ runtime). `npm run doctor` and the build use this to
  # repair the toolchain without repeating the whole setup.
  [switch]$ToolchainOnly,
  # Owner switches of the setup plan (the plan itself follows this PC's checkup). The environment variable of the same
  # name does the same without the switch:
  # -Candidates (FRIDAY_SETUP_CANDIDATES=1) also fetches the evaluation weights that are not part of any PC's plan;
  # -Training (FRIDAY_SETUP_TRAINING=1) forces the Full training kit (step 10; without it each environment is built on
  # the PC that qualifies for it and the Lite kit everywhere; FRIDAY_SETUP_TRAINING=0 turns the Full kit off).
  [switch]$Candidates,
  [switch]$Training,
  # `-QuickEdit off` switches the text selection (QuickEdit) of THIS console off and `-QuickEdit restore` puts it back; no
  # setup work is done and the exit code is 0. scripts\build-windows.cmd and `npm run doctor` call it around their run.
  [ValidateSet('off', 'restore')][string]$QuickEdit = '',
  # `-UpdateNode` installs, repairs or updates ONLY Node.js (scripts\update-node.cmd starts it; it needs no Node.js and no npm): the
  # newest LTS of the line this app is built on, from the official MSI after its SHA-256 and signature were checked, as one
  # Windows Installer upgrade, with node and npm asked afterwards what they answer and the old copy put back when they do not.
  # `-NodeUpgradeState <file>` is the visible helper window that setup starts when it ends (the file holds what to do).
  [switch]$UpdateNode,
  [string]$NodeUpgradeState = ''
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# A 32-bit host (a 32-bit file manager, launcher or IDE) starts the 32-bit PowerShell, where System32, Program Files and
# HKLM are redirected to their 32-bit views (the x64 Visual C++ runtime, the x64 Node.js and their registry keys are not
# seen). Setup runs itself again in the 64-bit PowerShell, with the same switches, and ends with its exit code.
if ((-not [Environment]::Is64BitProcess) -and [Environment]::Is64BitOperatingSystem) {
  $native64 = Join-Path $env:WINDIR 'Sysnative\WindowsPowerShell\v1.0\powershell.exe'
  if (Test-Path -LiteralPath $native64) {
    $relaunch = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $PSCommandPath)
    foreach ($key in @($PSBoundParameters.Keys)) {
      $value = $PSBoundParameters[$key]
      if ($value -is [System.Management.Automation.SwitchParameter]) {
        if ($value.IsPresent) { $relaunch += "-$key" }
      } elseif ("$value") {
        $relaunch += "-$key"
        $relaunch += "$value"
      }
    }
    & $native64 @relaunch
    exit $LASTEXITCODE
  }
}
# The switches become the environment variables every child process (the plan, the phases, the training step) reads.
if ($Candidates) { $env:FRIDAY_SETUP_CANDIDATES = '1' }
if ($Training) { $env:FRIDAY_SETUP_TRAINING = '1' }
# Windows PowerShell 5.1 on an older .NET offers only TLS 1.0/1.1 by default, which nodejs.org, python.org and
# GitHub refuse. TLS 1.2 (and 1.3 where this .NET has it) is added; nothing the system already allows is removed.
try {
  $tls12 = [Net.ServicePointManager]::SecurityProtocol -bor 3072
  try { [Net.ServicePointManager]::SecurityProtocol = $tls12 -bor 12288 } catch { [Net.ServicePointManager]::SecurityProtocol = $tls12 }
} catch { }
# npm redraws a spinner on a console, which blinks; pip prints one summary line instead of a line per package.
if (-not $env:npm_config_progress) { $env:npm_config_progress = 'false' }
if (-not $env:PIP_PROGRESS_BAR) { $env:PIP_PROGRESS_BAR = 'off' }
# Only npm's errors are printed: its deprecation notices name packages inside electron-builder that FRIDAY cannot change.
if (-not $env:npm_config_loglevel) { $env:npm_config_loglevel = 'error' }
# package-lock.json carries the integrity of every tarball, so one npm already holds in its cache is not asked for again; npm waits
# 10 s before its first retry of a failed fetch, so it waits 1 s and tries once more (npm never retries a name that does not resolve:
# the download steps wait for the name first, scripts\net-env.cjs --wait).
if (-not $env:npm_config_prefer_offline) { $env:npm_config_prefer_offline = 'true' }
if (-not $env:npm_config_fetch_retries) { $env:npm_config_fetch_retries = '4' }
if (-not $env:npm_config_fetch_retry_mintimeout) { $env:npm_config_fetch_retry_mintimeout = '1000' }
# Behind a company proxy that re-signs HTTPS, the certificate it uses is in the Windows store, not in Node.js's own list:
# Node.js (the build scripts) is told to read the Windows store, unless the user has chosen. Node.js reads it at start.
# A CA choice of the user's own (a --use-*-ca flag in NODE_OPTIONS, an extra CA file) is kept: Node.js refuses to start
# (exit 9) when two CA sources are asked for. The same rule as scripts\net-env.cjs useSystemCa.
if ((-not $env:NODE_USE_SYSTEM_CA) -and (-not $env:NODE_EXTRA_CA_CERTS) -and ("$env:NODE_OPTIONS" -notmatch '--use-(openssl|system|bundled)-ca\b')) { $env:NODE_USE_SYSTEM_CA = '1' }
# Windows PowerShell 5.1 uses the Internet Options proxy but sends no proxy credentials: the signed-in Windows user's
# are given to it, so a proxy that wants single sign-on answers the downloads of this script too.
try {
  $webProxy = [Net.WebRequest]::GetSystemWebProxy()
  $webProxy.Credentials = [Net.CredentialCache]::DefaultNetworkCredentials
  [Net.WebRequest]::DefaultWebProxy = $webProxy
} catch { }

# The longest line this script prints: one less than the console (FRIDAY_COLUMNS, else the window, else 80), never under 60 and
# never over 80 - the line width of scripts\console-table.cjs, so setup, Doctor and the build print one table width.
function Get-LineWidth {
  $columns = 0
  if ("$env:FRIDAY_COLUMNS" -match '^\d+$') { $columns = [int]$env:FRIDAY_COLUMNS }
  if ($columns -le 0) { try { $columns = [int]$Host.UI.RawUI.WindowSize.Width } catch { $columns = 0 } }
  if ($columns -le 0) { $columns = 80 }
  return [Math]::Min(80, [Math]::Max(60, $columns - 1))
}

# The text broken at spaces into lines of at most $Width columns: the first line starts with $Prefix, every later line with
# $Hang spaces (the width of the prefix when none is given). A word longer than a line stays whole (a path is never cut), and a
# two-space gap inside a line (`name  size`) is kept.
function Format-Wrapped([string]$Prefix, [string]$Text, [int]$Width, [int]$Hang = -1) {
  if ($Hang -lt 0) { $Hang = $Prefix.Length }
  $lines = New-Object System.Collections.Generic.List[string]
  $line = $Prefix
  $parts = [regex]::Split("$Text".Trim(), '(\s+)')
  for ($at = 0; $at -lt $parts.Length; $at += 2) {
    $word = $parts[$at]
    if (-not $word) { continue }
    $gap = if ($at -gt 0 -and $parts[$at - 1].Length -ge 2) { '  ' } else { ' ' }
    if ($line -eq $Prefix -or $line.Trim() -eq '') {
      $line = $line + $word
    } elseif (($line.Length + $gap.Length + $word.Length) -gt $Width) {
      $lines.Add($line)
      $line = (' ' * $Hang) + $word
    } else {
      $line = $line + $gap + $word
    }
  }
  $lines.Add($line)
  return $lines.ToArray()
}

# The registry ProxyServer value is 'host:port' or 'http=host:port;https=host:port;ftp=...'; Node.js, npm, pip, git and
# curl read HTTPS_PROXY instead. Only an HTTP proxy URL comes out ('' for a SOCKS proxy or an empty value).
function ConvertTo-ProxyUrl([string]$Server) {
  $text = "$Server".Trim()
  if (-not $text) { return '' }
  $pick = ''
  if ($text.Contains('=')) {
    $byScheme = @{}
    foreach ($part in ($text -split ';')) {
      $pair = $part.Trim() -split '=', 2
      if ($pair.Count -eq 2 -and $pair[1].Trim()) { $byScheme[$pair[0].Trim().ToLowerInvariant()] = $pair[1].Trim() }
    }
    if ($byScheme.ContainsKey('https')) { $pick = $byScheme['https'] } elseif ($byScheme.ContainsKey('http')) { $pick = $byScheme['http'] }
  } else {
    # 'h:80;h2:80' (or a space-separated list) is one proxy per entry: the first one is used.
    $pick = @($text -split '[;\s]+' | Where-Object { $_ })[0]
  }
  if (-not $pick -or $pick -match '^socks') { return '' }
  if ($pick -notmatch '^[A-Za-z][A-Za-z0-9+.-]*://') { $pick = "http://$pick" }
  return $pick
}

# What the Windows proxy settings become as environment variables: HTTPS_PROXY, and NO_PROXY with the local addresses
# first (the kernel and Ollama on this PC never go through the proxy) plus the ProxyOverride list.
function Get-WindowsProxyEnv([bool]$Enabled, [string]$Server, [string]$Override) {
  $result = @{ Https = ''; NoProxy = '' }
  if (-not $Enabled) { return $result }
  $url = ConvertTo-ProxyUrl $Server
  if (-not $url) { return $result }
  $skip = New-Object System.Collections.Generic.List[string]
  foreach ($local in @('localhost', '127.0.0.1', '::1')) { $skip.Add($local) }
  foreach ($item in ("$Override" -split ';')) {
    $entry = $item.Trim()
    if (-not $entry -or $entry -eq '<local>' -or $entry.Contains('<')) { continue }
    $entry = $entry.TrimStart('*')
    if ($entry -and -not $entry.Contains('*') -and -not $skip.Contains($entry)) { $skip.Add($entry) }
  }
  $result.Https = $url
  $result.NoProxy = ($skip -join ',')
  return $result
}

# The proxy Windows itself picks (PAC script or WPAD) for the package registry, shaped like Get-WindowsProxyEnv. Empty when
# the answer is the address itself (a direct connection) or a SOCKS or unreadable one; nothing here ever throws.
function Get-PacProxyEnv([string]$Override) {
  $none = @{ Https = ''; NoProxy = '' }
  try {
    $target = [uri]'https://registry.npmjs.org/'
    $system = [Net.WebRequest]::GetSystemWebProxy()
    $system.Credentials = [Net.CredentialCache]::DefaultNetworkCredentials
    $picked = $system.GetProxy($target)
    if (-not $picked -or $picked.AbsoluteUri -eq $target.AbsoluteUri -or $picked.Host -eq $target.Host) { return $none }
    return (Get-WindowsProxyEnv $true ('{0}:{1}' -f $picked.Host, $picked.Port) $Override)
  } catch { return $none }
}

# Does the proxy accept a connection (2.5 s)? A proxy setting left over from another network (an office, a home router) is
# still switched on in Windows after the PC moves to a phone hotspot, and exporting it as HTTPS_PROXY makes every download
# fail although the line itself works. A refused, silent or unresolvable proxy is not used; a proxy URL that cannot be read
# keeps the old behaviour.
function Test-ProxyAnswers([string]$Url) {
  try {
    $uri = [uri]$Url
    $port = if ($uri.Port -gt 0) { $uri.Port } else { 80 }
    $client = New-Object System.Net.Sockets.TcpClient
    try {
      $pending = $client.BeginConnect($uri.Host, $port, $null, $null)
      return ($pending.AsyncWaitHandle.WaitOne(2500, $false) -and $client.Connected)
    } finally { $client.Close() }
  } catch { return $true }
}

# A proxy the user already exported always wins. Otherwise the one in Windows (Settings, Network, Proxy) is exported for
# this setup and the tools it starts; a PAC script or WPAD alone (no fixed ProxyServer) is resolved through the Windows proxy for the registry.
function Set-ProxyEnvFromWindows {
  if ($QuickEdit) { return }
  foreach ($name in @('HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy')) {
    if ([Environment]::GetEnvironmentVariable($name)) { return }
  }
  try {
    $settings = Get-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Internet Settings' -ErrorAction Stop
    $found = Get-WindowsProxyEnv ([bool]($settings.ProxyEnable -eq 1)) "$($settings.ProxyServer)" "$($settings.ProxyOverride)"
    if (-not $found.Https -and -not ($settings.ProxyEnable -eq 1 -and "$($settings.ProxyServer)".Trim())) {
      # No fixed proxy: a PAC script (AutoConfigURL) or WPAD auto-detect may still name one. Windows answers it for the
      # package registry; Node.js, npm and pip cannot read a PAC script, so the answer is exported as HTTPS_PROXY.
      $found = Get-PacProxyEnv ([string]$settings.ProxyOverride)
    }
    if (-not $found.Https) { return }
    if (-not (Test-ProxyAnswers $found.Https)) {
      foreach ($part in (Format-Wrapped '[FRIDAY] ' "the web proxy in the Windows settings ($($found.Https -replace '://[^/@]*@', '://')) does not answer, so downloads go direct (a proxy left over from another network); set HTTPS_PROXY yourself to use it anyway" (Get-LineWidth))) { Write-Host $part -ForegroundColor Yellow }
      return
    }
    $env:HTTPS_PROXY = $found.Https
    if (-not $env:NO_PROXY -and -not $env:no_proxy) { $env:NO_PROXY = $found.NoProxy }
    foreach ($part in (Format-Wrapped '[FRIDAY] ' "web proxy from the Windows settings: $($found.Https -replace '://[^/@]*@', '://') (set HTTPS_PROXY yourself to use another)" (Get-LineWidth))) { Write-Host $part -ForegroundColor DarkGray }
  } catch { }
}
Set-ProxyEnvFromWindows

# FRIDAY - idempotent Windows setup.
#
# Policy: the versions in config/toolchain-versions.json are compatibility
# FLOORS, not installation targets.
#   * installed >= minimum  -> reuse it, never downgrade, never reinstall
#   * missing / too old     -> install the LATEST stable release from the
#                              official source, using multiple official
#                              methods with automatic fallback
# Every method is verified against the real executable and its version, and
# the actual failure reason of each method is printed.
#
# Everything the setup installs is wanted, but only what the build cannot run
# without stops the setup: Node.js, npm, Python, the dependency install and the
# Electron binary. A tool that cannot be installed by any official method (Git,
# PowerShell 7, FFmpeg, Tesseract, the Visual C++ runtime, the agent tools, the
# packs for the EXE) is a yellow NOTICE with the way to finish it: setup carries
# on, ends SETUP PASS, and lists every notice again in one block at the end.
# FRIDAY_SETUP_STRICT=1 turns each notice back into a stop for a PC that must be
# complete. Run `npm run doctor` to repair and check again.

$Root = Split-Path -Parent $PSScriptRoot
try {
  $Versions = Get-Content -LiteralPath (Join-Path $Root 'config\toolchain-versions.json') -Raw | ConvertFrom-Json
} catch {
  foreach ($part in (Format-Wrapped '[FRIDAY] SETUP FAIL - ' "config\toolchain-versions.json cannot be read: $($_.Exception.Message)" (Get-LineWidth) 9)) { Write-Host $part -ForegroundColor Red }
  exit 1
}

function Write-Step([string]$Message) {
  foreach ($line in (Format-Wrapped '[FRIDAY] ' $Message (Get-LineWidth))) { Write-Host $line -ForegroundColor Cyan }
}

# A real console gets colour, solid bars and the live line of scripts\live-console.cjs; a log file, CI or NO_COLOR gets
# the same words in plain text.
function Test-LiveConsole {
  if ([Console]::IsOutputRedirected) { return $false }
  if ($env:NO_COLOR -or $env:FRIDAY_ACTIVITY -eq '0' -or $env:TERM -eq 'dumb') { return $false }
  return $true
}

# The head of one of the eleven stages of setup: its number, a solid bar of how far setup is, and its name. The bar takes what
# the line has left after the words (24 cells at most, 4 at least), so the head is never wider than the console; a console too
# narrow for that prints the words and the percent alone, wrapped. The number is also put in FRIDAY_STEP, so a Ctrl+C in a child
# (scripts\live-console.cjs) says where `npm run setup` continues.
$script:StageTotal = 11
function Write-Stage([int]$Number, [string]$Name) {
  # The build runs the toolchain step alone (-ToolchainOnly) and numbers its own phases: no "Step 1 of 11" there.
  if ($ToolchainOnly) { return }
  $script:CurrentStage = $Number
  $env:FRIDAY_STEP = "$Number"
  $live = Test-LiveConsole
  $percent = [int][math]::Round(100 * $Number / $script:StageTotal)
  $head = '[FRIDAY] Step {0} of {1} ' -f $Number, $script:StageTotal
  # Every step bar is 24 cells when the words in front of it fit; the length of the step's name never shortens it (a long name wraps).
  $words = if ($live) { ' {0,3}%  ' -f $percent } else { '] {0}%  ' -f $percent }
  $cells = [math]::Min(24, (Get-LineWidth) - $head.Length - $words.Length - $(if ($live) { 0 } else { 1 }))
  Write-Host ''
  if ($cells -lt 4) {
    foreach ($line in (Format-Wrapped $head ('{0}%  {1}' -f $percent, $Name) (Get-LineWidth))) { Write-Host $line -ForegroundColor Cyan }
    return
  }
  $lit = [int][math]::Round($cells * $Number / $script:StageTotal)
  # The name goes after the bar and wraps under the head when it does not fit the line (the head line is never wider than the console);
  # a first word that does not fit leaves the name for the lines below.
  $front = $head + $(if ($live) { '' } else { '[' }) + ('#' * $cells) + $words
  $rows = @(Format-Wrapped $front $Name (Get-LineWidth) $head.Length)
  if ($rows[0].Length -le (Get-LineWidth)) {
    $first = $rows[0].Substring($front.Length)
    $more = @($rows | Select-Object -Skip 1)
  } else {
    $first = ''
    $more = @(Format-Wrapped (' ' * $head.Length) $Name (Get-LineWidth))
  }
  if ($live) {
    # A small rectangle (U+25AC): thicker than a line, far thinner than a full block, which merged two bars into one slab.
    $block = [string][char]0x25AC
    Write-Host $head -NoNewline -ForegroundColor White
    Write-Host ($block * $lit) -NoNewline -ForegroundColor Green
    Write-Host ($block * ($cells - $lit)) -NoNewline -ForegroundColor DarkGray
    Write-Host (' {0,3}%  ' -f $percent) -NoNewline -ForegroundColor White
    Write-Host $first -ForegroundColor Cyan
  } else {
    Write-Host ($head + '[' + ('#' * $lit) + ('-' * ($cells - $lit)) + $words + $first)
  }
  foreach ($line in $more) { Write-Host $line -ForegroundColor Cyan }
}

function Write-MethodFailure([string]$Label, [string]$Reason) {
  foreach ($line in (Format-Wrapped '[FRIDAY] method failed: ' "$Label - $Reason" (Get-LineWidth) 9)) { Write-Host $line -ForegroundColor Yellow }
}

# Things setup could not finish by itself (a newer Node.js that is running this very setup, a tool whose update
# did not take effect). They are collected and repeated in one block at the very end, where they are not lost
# in the middle of a long log.
$script:FollowUps = New-Object System.Collections.Generic.List[string]
function Add-FollowUp([string]$Text) { $script:FollowUps.Add($Text) | Out-Null }
# How many notices this run raised, and how many tools it installed or kept: a stage whose count did not move is verified
# clean (Save-StageStamp), and the closing table of setup counts the tools.
$script:NoticeCount = 0
$script:ToolsInstalled = 0
$script:ToolsKept = 0
# Bytes of the files this script downloaded itself (Write-DownloadDone, measured on disk): the toolchain tally's bytes. A winget
# install is not measured and counts 0.
$script:DownloadedBytes = [long]0

# A step that did not finish and does not block the build is a NOTICE: one yellow line now, the same text again in the
# closing block (Add-FollowUp), and setup carries on. FRIDAY_SETUP_STRICT=1 (or the older FRIDAY_PREFETCH_STRICT=1 and
# FRIDAY_PREFETCH_TOOLKIT_STRICT=1, the same three names scripts\setup-notices.cjs reads) is the opt-in that stops instead.
$script:SetupStrict = ("$env:FRIDAY_SETUP_STRICT".Trim() -eq '1') -or ("$env:FRIDAY_PREFETCH_STRICT".Trim() -eq '1') -or ("$env:FRIDAY_PREFETCH_TOOLKIT_STRICT".Trim() -eq '1')

# The record behind a notice: <FRIDAY_ROOT>\runtime\setup-notices.json, written by scripts\setup-notices.cjs (the one
# writer; Doctor and the download steps use it too). Best effort and never a stop: no node.exe on PATH yet, a missing
# script or any error means the notice is only printed. $LASTEXITCODE is put back, because callers read it after a step.
function Invoke-NoticeCli([string[]]$CliArgs) {
  $saved = $global:LASTEXITCODE
  # $script:NoticeCliRan says whether the record was really written (no node.exe yet means it was not).
  $script:NoticeCliRan = $false
  try {
    if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) { return }
    $cli = Join-Path $PSScriptRoot 'setup-notices.cjs'
    if (-not (Test-Path -LiteralPath $cli)) { return }
    & node.exe $cli @CliArgs 2>&1 | Out-Null
    $script:NoticeCliRan = ($LASTEXITCODE -eq 0)
  } catch { } finally { $global:LASTEXITCODE = $saved }
}

# The notice id of a tool or step, in the same '<kind>:<id>' scheme as Doctor (noticeIdOf in scripts\doctor-probes.cjs):
# a later Doctor or setup pass that finds the item clears exactly the line this run recorded.
function Get-NoticeId([string]$Label) {
  switch -Regex ($Label) {
    '^FFmpeg$' { return 'tool:FFmpeg' }
    '^Tesseract OCR$' { return 'tool:Tesseract OCR' }
    '^Tesseract Hindi data' { return 'tool:tesseract-language-pack-hindi-hin' }
    '^Git$' { return 'tool:git' }
    '^PowerShell' { return 'tool:powershell' }
    '^Visual C\+\+' { return 'tool:visual-c-2015-2022-redistributable' }
    '^agent toolkit$' { return 'tool:agent-toolkit' }
    '^packs$' { return 'pack:doctor-packs-that-ship-inside-the-exe' }
    '^low disk$' { return 'runtime:low-disk' }
  }
  return ('tool:' + (($Label.ToLowerInvariant() -replace '[^a-z0-9]+', '-').Trim('-')))
}

# $State (failed, skipped, needs-you, notice) and $Stage (1 to 11) tell the closing table where the item belongs; $Repair is the
# command that finishes it.
function Record-Notice([string]$Id, [string]$Label, [string]$Reason, [string]$Install = '', [string]$State = '', [int]$Stage = 0, [string]$Repair = 'npm run doctor') {
  if (-not $Id) { return }
  $kind = $Id.Split(':')[0]
  $cliArgs = @('record', '--id', $Id, '--kind', $kind, '--label', $Label, '--reason', $Reason, '--repair', $Repair)
  if ($Install) { $cliArgs += @('--install-manager-id', $Install) }
  if ($State) { $cliArgs += @('--state', $State) }
  if ($Stage -gt 0) { $cliArgs += @('--stage', "$Stage") }
  Invoke-NoticeCli $cliArgs
}

function Clear-Notice([string]$Id) {
  if ($Id) { Invoke-NoticeCli @('clear', '--id', $Id) }
}

# The user PATH with one entry appended, or '' when it already lists it (compared in any case, as written and as
# expanded). $Raw is the registry text with its %VARS% unexpanded, so nothing the owner wrote is flattened.
function Get-PathWithEntry([string]$Raw, [string]$Entry) {
  $items = @("$Raw" -split ';' | Where-Object { $_ })
  foreach ($item in $items) {
    $expanded = [Environment]::ExpandEnvironmentVariables($item)
    if ($item.TrimEnd('\') -ieq $Entry.TrimEnd('\') -or $expanded.TrimEnd('\') -ieq $Entry.TrimEnd('\')) { return '' }
  }
  return (($items + $Entry) -join ';')
}

# Adds a folder to the user PATH, read and written as the registry holds it (the value kind stays REG_EXPAND_SZ when
# it was, so %USERPROFILE% entries are not turned into fixed paths); the change is announced to running programs.
function Add-UserPathEntry([string]$Entry) {
  $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
  if (-not $key) { $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment') }
  try {
    $raw = [string]$key.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    $kind = [Microsoft.Win32.RegistryValueKind]::ExpandString
    try { $kind = $key.GetValueKind('Path') } catch { }
    $next = Get-PathWithEntry $raw $Entry
    if (-not $next) { return }
    $key.SetValue('Path', $next, $kind)
  } finally { $key.Close() }
  # Writing the registry does not tell running programs; setting and clearing a throwaway variable does.
  [Environment]::SetEnvironmentVariable('FRIDAY_PATH_CHANGED', '1', 'User')
  [Environment]::SetEnvironmentVariable('FRIDAY_PATH_CHANGED', $null, 'User')
}

# The folder to write into the user TESSDATA_PREFIX: only when it is unset or already ours; '' keeps the owner's.
function Get-TessdataPrefixToWrite([string]$Current, [string]$Folder) {
  if (-not "$Current".Trim()) { return $Folder }
  if ("$Current".TrimEnd('\') -ieq "$Folder".TrimEnd('\')) { return $Folder }
  return ''
}

# Copies every *.traineddata and the configs folders of the source folders into $Folder (the first source wins, an
# existing file is kept), because TESSDATA_PREFIX replaces the whole folder: no language the owner had may vanish.
function Merge-TessdataFolder([string[]]$Sources, [string]$Folder) {
  New-Item -ItemType Directory -Force -Path $Folder | Out-Null
  foreach ($source in $Sources) {
    if (-not $source -or -not (Test-Path -LiteralPath $source -PathType Container)) { continue }
    foreach ($data in @(Get-ChildItem -LiteralPath $source -Filter '*.traineddata' -File -ErrorAction SilentlyContinue)) {
      $target = Join-Path $Folder $data.Name
      if (-not (Test-Path -LiteralPath $target)) { Copy-Item -LiteralPath $data.FullName -Destination $target -Force }
    }
    # The tsv and other output configs live in tessdata\configs: without them `tesseract ... tsv` fails.
    foreach ($sub in @('configs', 'tessconfigs')) {
      $from = Join-Path $source $sub
      if ((Test-Path -LiteralPath $from) -and -not (Test-Path -LiteralPath (Join-Path $Folder $sub))) {
        Copy-Item -LiteralPath $from -Destination (Join-Path $Folder $sub) -Recurse -Force
      }
    }
  }
}

function Write-Notice([string]$Text, [string]$Finish = '', [string]$Id = '', [string]$Label = '', [string]$Install = '', [int]$Stage = 0) {
  $line = if ($Finish) { "$Text $Finish" } else { $Text }
  foreach ($part in (Format-Wrapped '[FRIDAY] NOTICE - ' $line (Get-LineWidth) 9)) { Write-Host $part -ForegroundColor Yellow }
  $script:NoticeCount++
  # A notice with an id is in the record, and scripts\setup-notices.cjs --result setup lists it once at the end; only a
  # notice nobody could record (no id, or no node.exe yet) is repeated by Write-FollowUps.
  $recorded = $false
  if ($Id) {
    # $Stage (1 to 11) says which step the item belongs to, so its place in the closing table never depends on the id text.
    Record-Notice $Id $(if ($Label) { $Label } else { $Id }) $line $Install '' $Stage
    $recorded = $script:NoticeCliRan
  }
  if (-not $recorded) { Add-FollowUp $line }
}
function Stop-OrNotice([string]$Text, [string]$Finish = '', [string]$Id = '', [string]$Label = '', [string]$Install = '', [int]$Stage = 0) {
  # A child that answered 130 was stopped with Ctrl+C: that ends setup, it is never turned into a notice.
  if ($global:LASTEXITCODE -eq 130) { throw 'stopped with Ctrl+C' }
  if ($script:SetupStrict) { throw $(if ($Finish) { "$Text $Finish" } else { $Text }) }
  Write-Notice $Text $Finish $Id $Label $Install $Stage
}

# A step of the notice tier (the engines, the chat models, the voice parts) whose script ends with an error is recorded as a
# FAILED notice of its stage, and setup goes on with the next step: the closing table names it with the command that finishes
# it. Ctrl+C (exit 130) still ends setup, and FRIDAY_SETUP_STRICT=1 turns the failure back into a stop.
function Stop-OrFailed([string]$Text, [string]$Id, [string]$Label) {
  $code = $global:LASTEXITCODE
  if ($code -eq 130) { throw 'stopped with Ctrl+C' }
  if ($script:SetupStrict) { throw $Text }
  $line = "$Text (exit code $code)"
  foreach ($part in (Format-Wrapped '[FRIDAY] FAILED - ' $line (Get-LineWidth) 9)) { Write-Host $part -ForegroundColor Yellow }
  $script:NoticeCount++
  Record-Notice $Id $Label $line '' 'failed' $script:CurrentStage 'npm run setup'
  $global:LASTEXITCODE = 0
}

function Write-FollowUps {
  # Only what no notice record holds (the closing table of setup lists the recorded ones once).
  if ($script:FollowUps.Count -eq 0) { return }
  Write-Host ''
  foreach ($part in (Format-Wrapped '[FRIDAY] ' 'To do yourself (FRIDAY cannot finish these from here); then run npm run doctor once:' (Get-LineWidth))) { Write-Host $part -ForegroundColor Yellow }
  foreach ($line in $script:FollowUps) {
    foreach ($part in (Format-Wrapped '[FRIDAY]   - ' $line (Get-LineWidth))) { Write-Host $part -ForegroundColor Yellow }
  }
}

# One command, one owner of the closing blocks: setup says so for every step it starts (each prints "N item(s) open" and
# leaves the list to the end), stamps its start so the closing table counts only this run, and shares one temp record of
# the list that was already printed. The build runs the toolchain alone and keeps its own owner.
function Initialize-SetupRun {
  # The step that was stopped by Ctrl+C writes this file when it has said where setup continues (scripts\live-console.cjs), so the
  # line is printed once even when the signal reached both processes.
  $script:StopNoteFile = Join-Path ([IO.Path]::GetTempPath()) ('friday-stop-note-setup-{0}.txt' -f $PID)
  Remove-Item -LiteralPath $script:StopNoteFile -Force -ErrorAction SilentlyContinue
  $env:FRIDAY_STOP_NOTE_FILE = $script:StopNoteFile
  if ($ToolchainOnly) { return }
  $env:FRIDAY_SUMMARY_OWNER = 'setup'
  $env:FRIDAY_RUN_STARTED = (Get-Date).ToUniversalTime().ToString('yyyy-MM-dd\THH:mm:ss.fff\Z', [Globalization.CultureInfo]::InvariantCulture)
  $script:NoticeListFile = Join-Path ([IO.Path]::GetTempPath()) ('friday-notice-list-setup-{0}.json' -f $PID)
  Remove-Item -LiteralPath $script:NoticeListFile -Force -ErrorAction SilentlyContinue
  $env:FRIDAY_NOTICE_LIST_FILE = $script:NoticeListFile
}

# The stages that leave a verified stamp, by stage number: a stage that failed or raised a notice drops its OLDER stamp, so
# nothing prints "verified a short while ago" for work that did not finish clean (only a clean pass is stamped).
$script:CurrentStage = 0
$script:StampOfStage = @{ 1 = 'node-deps'; 2 = 'toolchain'; 9 = 'exe-packs' }
function Clear-StageStamp([string]$Name) {
  $saved = $global:LASTEXITCODE
  try {
    if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) { return }
    $cli = Join-Path $PSScriptRoot 'verified-stamp.cjs'
    if (-not (Test-Path -LiteralPath $cli)) { return }
    & node.exe $cli clear $Name 2>&1 | Out-Null
  } catch { } finally { $global:LASTEXITCODE = $saved }
}

# When setup stops, the result table and the one list of what could not be finished still print (every step printed only
# "N item(s) open"): scripts\setup-notices.cjs reads this run's stamps and the notice record. Best effort; the build
# (-ToolchainOnly) owns its own summary.
function Write-FailureResult([string]$Message = '') {
  if ($ToolchainOnly) { return }
  $saved = $global:LASTEXITCODE
  try {
    if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) { return }
    $cli = Join-Path $PSScriptRoot 'setup-notices.cjs'
    if (-not (Test-Path -LiteralPath $cli)) { return }
    Write-Host ''
    # The table says which step setup stopped at and why; every step after it reads "not reached".
    & node.exe $cli --result setup --stopped-at ([math]::Max(1, [int]$script:CurrentStage)) --failure "$Message"
  } catch { } finally { $global:LASTEXITCODE = $saved }
}

# One run id for setup, Doctor and the build (scripts\run-state.cjs, <FRIDAY_ROOT>\runtime\run-state.json): setup begins it right
# after the Node.js check (or joins the one the build's cmd made), and marks itself done or failed at its end. Best effort:
# no node.exe or any error means no run record; $LASTEXITCODE is put back. The toolchain-only run of the build keeps out.
function Start-RunState {
  if ($ToolchainOnly) { return }
  $saved = $global:LASTEXITCODE
  try {
    if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) { return }
    if (-not (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'run-state.cjs'))) { return }
    $id = (& node.exe scripts\run-state.cjs begin --by setup 2>$null | Out-String).Trim()
    if ($id -match '^[a-z]+-[A-Za-z0-9-]{4,80}$') {
      $env:FRIDAY_RUN_ID = $id
      if (-not $env:FRIDAY_RUN_BY) { $env:FRIDAY_RUN_BY = 'setup' }
      & node.exe scripts\run-state.cjs mark setup --state running 2>&1 | Out-Null
    }
  } catch { } finally { $global:LASTEXITCODE = $saved }
}

# $Ready (1 or 0), $Blockers and $Later are the readiness verdict (scripts\setup-readiness.cjs), kept in the run record so Doctor
# and the build can tell "setup done and ready" from "setup done with required items open".
function Set-RunState([string]$State, [int]$Code, [int]$Ready = -1, [int]$Blockers = -1, [int]$Later = -1) {
  if ($ToolchainOnly -or -not $env:FRIDAY_RUN_ID) { return }
  $saved = $global:LASTEXITCODE
  try {
    if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) { return }
    $markArgs = @('scripts\run-state.cjs', 'mark', 'setup', '--state', $State, '--exit', "$Code")
    if ($Ready -ge 0) { $markArgs += @('--ready', "$Ready") }
    if ($Blockers -ge 0) { $markArgs += @('--blockers', "$Blockers") }
    if ($Later -ge 0) { $markArgs += @('--later', "$Later") }
    & node.exe @markArgs 2>&1 | Out-Null
  } catch { } finally { $global:LASTEXITCODE = $saved }
}

# A stage that finished clean leaves its verified stamp (scripts\verified-stamp.cjs, <FRIDAY_ROOT>\runtime\verified-stamps.json),
# so Doctor and the build print one line instead of the same block again. A notice raised in the stage means it was not
# clean: no stamp. Best effort: no node.exe or any error means no stamp, and $LASTEXITCODE is put back.
function Save-StageStamp([string]$Name, [int]$NoticesBefore, [int]$Installed = -1, [int]$Kept = -1) {
  if ($script:NoticeCount -ne $NoticesBefore) { Clear-StageStamp $Name; return }
  $saved = $global:LASTEXITCODE
  try {
    if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) { return }
    $cli = Join-Path $PSScriptRoot 'verified-stamp.cjs'
    if (-not (Test-Path -LiteralPath $cli)) { return }
    $by = if ($env:FRIDAY_SUMMARY_OWNER) { "$env:FRIDAY_SUMMARY_OWNER" } else { 'setup' }
    $cliArgs = @('record', $Name, '--by', $by)
    if ($Installed -ge 0) { $cliArgs += @('--installed', "$Installed") }
    if ($Kept -ge 0) { $cliArgs += @('--kept', "$Kept") }
    & node.exe $cli @cliArgs 2>&1 | Out-Null
  } catch { } finally { $global:LASTEXITCODE = $saved }
}

# The run tally of a stage (scripts\verified-stamp.cjs --tally): written whether the stage passed or not, so the closing table
# shows what the stage really did. Unlike a stamp it is not a clean-pass mark. Best effort; $LASTEXITCODE is put back.
function Write-StageTally([string]$Name, [int]$Installed, [int]$Kept, [int]$Skipped = 0, [long]$Bytes = -1, [string[]]$SkipRows = @(), [int]$Failed = 0, [long]$Unpacked = -1) {
  if ($ToolchainOnly) { return }
  $saved = $global:LASTEXITCODE
  try {
    if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) { return }
    $cli = Join-Path $PSScriptRoot 'verified-stamp.cjs'
    if (-not (Test-Path -LiteralPath $cli)) { return }
    $cliArgs = @('--tally', $Name, '--installed', "$Installed", '--kept', "$Kept", '--skipped', "$Skipped")
    if ($Bytes -ge 0) { $cliArgs += @('--bytes', "$Bytes") }
    if ($Unpacked -ge 0) { $cliArgs += @('--unpacked', "$Unpacked") }
    if ($Failed -gt 0) { $cliArgs += @('--failed', "$Failed") }
    foreach ($row in $SkipRows) { $cliArgs += @('--skip', "$row") }
    & node.exe $cli @cliArgs 2>&1 | Out-Null
  } catch { } finally { $global:LASTEXITCODE = $saved }
}

# Bytes written under the folders since $Since (electron\activity.cjs dirSize, walking for at most 20 s per folder): the
# measured size of what a stage downloaded and unpacked, for the closing line "Downloaded this run". Best effort: 0 when it
# cannot be measured. $LASTEXITCODE is put back.
function Get-GrownBytes([string[]]$Folders, [datetime]$Since) {
  if ($ToolchainOnly) { return [long]0 }
  $saved = $global:LASTEXITCODE
  $grown = [long]0
  try {
    if (Get-Command node.exe -ErrorAction SilentlyContinue) {
      $env:FRIDAY_MEASURE_DIRS = ($Folders -join '|')
      $env:FRIDAY_MEASURE_SINCE = "$(([DateTimeOffset]$Since).ToUnixTimeMilliseconds())"
      $measure = "const a = require('./scripts/electron-module.cjs').load('activity.cjs'); console.log(process.env.FRIDAY_MEASURE_DIRS.split('|').reduce((n, d) => n + a.dirSize(d, { budgetMs: 20000, since: Number(process.env.FRIDAY_MEASURE_SINCE) }), 0))"
      $text = (& node.exe -e $measure 2>$null | Out-String).Trim()
      if ($text -match '^\d+$') { $grown = [long]$text }
    }
  } catch { } finally {
    Remove-Item Env:FRIDAY_MEASURE_DIRS, Env:FRIDAY_MEASURE_SINCE -ErrorAction SilentlyContinue
    $global:LASTEXITCODE = $saved
  }
  return $grown
}

# True (and one line printed) when the stage was verified a short while ago on this PC (FRIDAY_VERIFIED_MINUTES, default
# 360), the folders it fills are not empty and, for the packs, every pack file is whole; FRIDAY_FORCE=1 runs the stage in
# full. Best effort: no node.exe or any error means "not fresh".
function Test-StageFresh([string]$Name, [string[]]$NeedFolders = @(), [switch]$PacksWhole) {
  $saved = $global:LASTEXITCODE
  try {
    if ("$env:FRIDAY_FORCE".Trim() -eq '1') { return $false }
    if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) { return $false }
    $cli = Join-Path $PSScriptRoot 'verified-stamp.cjs'
    if (-not (Test-Path -LiteralPath $cli)) { return $false }
    foreach ($folder in $NeedFolders) {
      $first = Get-ChildItem -LiteralPath (Join-Path $Root $folder) -File -Recurse -ErrorAction SilentlyContinue | Select-Object -First 1
      if (-not $first) { return $false }
    }
    if ($PacksWhole) {
      # Every bundled pack must sit whole in .cache\toolchain (pinned name and size), not just "some file".
      $null = & node.exe (Join-Path $PSScriptRoot 'stage-toolchain.cjs') --cache-complete 2>$null
      if ($LASTEXITCODE -ne 0) { return $false }
    }
    $minutes = 360
    $asked = 0
    if ([int]::TryParse("$env:FRIDAY_VERIFIED_MINUTES", [ref]$asked) -and $asked -gt 0) { $minutes = $asked }
    $said = & node.exe $cli fresh $Name $minutes 2>$null
    if ($LASTEXITCODE -ne 0) { return $false }
    foreach ($row in @($said)) { if ("$row".Trim()) { Write-Host "$row" } }
    return $true
  } catch { return $false } finally { $global:LASTEXITCODE = $saved }
}

# The PC preflight: a quick look before Step 1 of 11 (it is not a numbered step; Node.js and npm are made ready right after it). A Windows too old for FRIDAY or its Node.js line stops
# here, and so does a drive with less than the stop line free (FRIDAY_SETUP_ALLOW_LOW_DISK=1 turns that stop back into a notice);
# the rest is a yellow notice (a stop only with FRIDAY_SETUP_STRICT=1).
# The two disk lines (stop below the first, notice below the second) live in config\setup-thresholds.json, the file the
# Doctor's disk row reads too; 8 and 25 GB are what this reads when that file cannot be.
function Get-DiskThresholds {
  $stop = 8; $low = 25
  try {
    $file = Join-Path $Root 'config\setup-thresholds.json'
    if (Test-Path -LiteralPath $file) {
      $json = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json
      if ([double]$json.diskStopGb -gt 0) { $stop = [double]$json.diskStopGb }
      if ([double]$json.diskLowGb -gt 0) { $low = [double]$json.diskLowGb }
    }
  } catch { }
  return @{ Stop = $stop; Low = $low }
}

# The floor of FRIDAY, from config\setup-thresholds.json (the same file the plan, Doctor and the tests read):
# Windows 11 (build 22000, every edition) and 8 GB of RAM; CPU-only is enough. A PC reports a little under its nominal
# memory (7.7 GB for 8 GB), so the RAM test uses ramSlack like the plan.
function Get-FloorThresholds {
  $r = @{ OsBuild = 22000; RamGb = 8; Slack = 0.93 }
  try {
    $file = Join-Path $Root 'config\setup-thresholds.json'
    if (Test-Path -LiteralPath $file) {
      $json = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json
      if ([double]$json.osMinBuild -gt 0) { $r.OsBuild = [int]$json.osMinBuild }
      if ([double]$json.ramFloorGb -gt 0) { $r.RamGb = [double]$json.ramFloorGb }
      if ([double]$json.ramSlack -gt 0) { $r.Slack = [double]$json.ramSlack }
    }
  } catch { }
  return $r
}

function Get-DiskLevel([double]$FreeGb) {
  $line = Get-DiskThresholds
  if ($FreeGb -lt 0) { return 'unknown' }
  if ($FreeGb -lt $line.Stop) { return 'stop' }
  if ($FreeGb -lt $line.Low) { return 'low' }
  return 'ok'
}

# A notice only, never a failure, and about the folder's place and shape, never its name: the build advises at 80 characters,
# the installer refuses at 120 (installer.nsh), and any name (spaces included) is a valid FRIDAY folder.
function Get-RootPathProblem([string]$Path) {
  if ($Path.Length -gt 80) { return "The folder $Path is $($Path.Length) characters long: paths over 80 characters break the build and the installer tools. Move FRIDAY to a shorter folder such as C:\FRIDAY-AI-ASSISTANT or D:\FRIDAY." }
  if ($Path -match '[^\x00-\x7F]') { return "The folder $Path has letters outside plain ASCII. FRIDAY works in a folder of any name; only a build tool of another maker could stop on such a path, and no build in one was tried on Windows yet. Nothing has to be moved: if a later step names this path as its error, rename the folder and run npm run setup again (nothing is lost)." }
  return ''
}

# Free space in decimal GB (1e9 bytes), one decimal: the one unit every size in the console uses (Doctor, the plan, the voice check).
function Get-FreeGb([string]$Path) {
  try {
    $drive = [IO.Path]::GetPathRoot($Path)
    if (-not $drive) { return -1 }
    return [math]::Round((New-Object IO.DriveInfo($drive)).AvailableFreeSpace / 1e9, 1)
  } catch { return -1 }
}

function Get-RamGb {
  try { return [math]::Round((Get-CimInstance -ClassName Win32_ComputerSystem).TotalPhysicalMemory / 1GB, 1) } catch { return -1 }
}

# The RAM installed in the PC (the memory modules), for the floor only: Get-RamGb is the memory Windows can use, which
# an APU's graphics reserve lowers (an 8 GB laptop shows 5.9 to 7.4 GB usable). The plan keeps budgeting with Get-RamGb.
function Get-InstalledRamGb {
  try {
    $sum = (@(Get-CimInstance -ClassName Win32_PhysicalMemory) | Measure-Object -Property Capacity -Sum).Sum
    if ($sum -gt 0) { return [math]::Round($sum / 1GB, 1) }
  } catch { }
  return -1
}

function Get-PcFacts {
  $admin = $false
  try { $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) } catch { }
  $reachable = $false
  $reachError = ''
  $nameFailed = $false
  # A name that does not resolve (DNS) is a resolver that is waking up (a phone hotspot, a Wi-Fi switch, a cached "not found")
  # far more often than an offline PC, so a round that failed only on names is made again after 3 s and after 8 s; any other
  # failure (a timeout, a blocked host) is a single round.
  foreach ($pause in 0, 3, 8) {
    if ($pause -gt 0) { Start-Sleep -Seconds $pause }
    $nameFailed = $false
    # Any HTTP answer (403, 405, a challenge page) means the host answered; a first TLS handshake can take longer than 10 s,
    # so a failed first try is made again with 20 s, and a real failure keeps the true exception text.
    foreach ($limit in 10, 20) {
      try { Invoke-WebRequest -Uri 'https://nodejs.org/' -Method Head -UseBasicParsing -TimeoutSec $limit | Out-Null; $reachable = $true; break }
      catch {
        if ($_.Exception.Response) { $reachable = $true; break }
        $reachError = "$($_.Exception.Message)" -replace '[^\x20-\x7e]', '?'
        if ($reachError -match 'could not be resolved|No such host|name resolution|Name or service not known') { $nameFailed = $true }
      }
    }
    # One blocked host is not an offline PC: the other hosts setup needs are asked before the PC is called offline.
    if (-not $reachable) {
      foreach ($other in 'https://github.com/', 'https://pypi.org/', 'https://registry.npmjs.org/') {
        try { Invoke-WebRequest -Uri $other -Method Head -UseBasicParsing -TimeoutSec 10 | Out-Null; $reachable = $true; break }
        catch {
          if ($_.Exception.Response) { $reachable = $true; break }
          if ("$($_.Exception.Message)" -notmatch 'could not be resolved|No such host|name resolution|Name or service not known') { $nameFailed = $false }
        }
      }
    }
    if ($reachable -or -not $nameFailed) { break }
  }
  $temp = [IO.Path]::GetTempPath()
  $same = $false
  try { $same = [IO.Path]::GetPathRoot($temp) -eq [IO.Path]::GetPathRoot($Root) } catch { }
  return @{
    Build = [Environment]::OSVersion.Version.Build
    RamGb = Get-RamGb
    RamInstalledGb = Get-InstalledRamGb
    Root = $Root
    RootFreeGb = Get-FreeGb $Root
    TempPath = $temp
    TempFreeGb = Get-FreeGb $temp
    SameDrive = $same
    IsAdmin = $admin
    NodeReachable = $reachable
    NodeReachError = $reachError
    NodeNameError = ($nameFailed -and -not $reachable)
  }
}

# What this quick look already knows about the PC (Windows build, free space of the FRIDAY drive, administrator) goes to
# <FRIDAY_ROOT>\runtime\pc-seed.json (the data root the Node.js side reads, which is not always the checkout: FRIDAY_ROOT or the
# saved workspace root can sit on another drive; the checkout is the fallback while Node.js is not installed yet), so the first
# Node.js measurement (scripts\prefetch-models.cjs measureThisPc) merges it into pc-measure.json instead of asking again.
# The free space in the seed is that data root's drive. Best effort; written whole, then renamed.
function Write-PcSeed([hashtable]$Facts) {
  try {
    $dataRoot = ''
    try { $dataRoot = "$(Get-FridayRootPath)".Trim() } catch { }
    if (-not $dataRoot) { $dataRoot = "$Root" }
    $free = [double]$Facts.RootFreeGb
    if ($dataRoot -ne "$Root") { $free = [double](Get-FreeGb $dataRoot) }
    $dir = Join-Path $dataRoot 'runtime'
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    $seed = [ordered]@{ schema = 1; at = (Get-Date).ToUniversalTime().ToString('o'); osBuild = [int]$Facts.Build; rootFreeGb = $free; admin = [bool]$Facts.IsAdmin }
    $tmp = Join-Path $dir ("pc-seed.$PID.tmp")
    [IO.File]::WriteAllText($tmp, ($seed | ConvertTo-Json -Compress), (New-Object Text.UTF8Encoding($false)))
    Move-Item -LiteralPath $tmp -Destination (Join-Path $dir 'pc-seed.json') -Force
  } catch { }
}

function Test-PcPreflight([hashtable]$Facts = $null) {
  if (-not $Facts) { $Facts = Get-PcFacts }
  $script:IsAdmin = [bool]$Facts.IsAdmin
  Write-PcSeed $Facts
  $floor = Get-FloorThresholds
  $ram = -1.0
  if ($Facts.ContainsKey('RamGb')) { $ram = [double]$Facts.RamGb }
  # The floor is the RAM installed: a graphics reserve that lowers the usable figure does not make the PC smaller.
  if ($Facts.ContainsKey('RamInstalledGb') -and [double]$Facts.RamInstalledGb -gt $ram) { $ram = [double]$Facts.RamInstalledGb }
  $below = @()
  if ([int]$Facts.Build -lt $floor.OsBuild) { $below += "Windows build $($Facts.Build), the floor is Windows 11 (build $($floor.OsBuild), any edition)" }
  if ($ram -gt 0 -and $ram -lt ($floor.RamGb * $floor.Slack)) { $below += "$ram GB of RAM, the floor is $($floor.RamGb) GB (CPU-only is enough)" }
  if ($below.Count -gt 0) {
    throw "This PC is below what FRIDAY needs ($($below -join '; ')). Setup stops here. FRIDAY runs on Windows 11 (any edition) with $($floor.RamGb) GB of RAM or more, and the newest Node.js line can need a newer Windows (platform list: https://github.com/nodejs/node/blob/main/BUILDING.md#supported-platforms). Update Windows or use a bigger PC, then run npm run setup again."
  }
  $free = [double]$Facts.RootFreeGb
  $line = Get-DiskThresholds
  $level = Get-DiskLevel $free
  if ($level -eq 'stop') {
    # Below the stop line nothing useful fits (the toolchain, the Python environment and the EXE come before any model), so setup
    # ends here, before it downloads anything. FRIDAY_SETUP_ALLOW_LOW_DISK=1 is the owner's override and keeps the notice path.
    if ("$env:FRIDAY_SETUP_ALLOW_LOW_DISK".Trim() -eq '1') {
      Stop-OrNotice "Only $free GB is free on the drive of $($Facts.Root). The smallest setup (the toolchain, the Python environment and the EXE) needs about $($line.Stop) GB." 'Free space or move FRIDAY to a bigger drive, then run npm run setup again.' (Get-NoticeId 'low disk') 'Low disk space'
    } else {
      throw "Only $free GB is free on the drive of $($Facts.Root). Setup needs at least $($line.Stop) GB of free space there (the toolchain, the Python environment and the EXE, before the models). Free space, or move FRIDAY to a bigger drive or set FRIDAY_ROOT there, then run npm run setup again."
    }
  } elseif ($level -eq 'low') {
    Write-Notice "Only $free GB is free on the drive of $($Facts.Root); setup fits its downloads to the free space, and what does not fit waits for FRIDAY > Install Manager / Models." 'Free some space to get the full plan.' (Get-NoticeId 'low disk') 'Low disk space'
  } elseif ($level -eq 'ok') {
    Clear-Notice (Get-NoticeId 'low disk')
  }
  $tempFree = [double]$Facts.TempFreeGb
  if (-not $Facts.SameDrive -and $tempFree -ge 0 -and $tempFree -lt 4) {
    Write-Notice "Only $tempFree GB is free on the TEMP drive ($($Facts.TempPath)); installers unpack there." 'Free space on it, or point the TEMP variable at a roomier folder.'
  }
  $problem = Get-RootPathProblem "$($Facts.Root)"
  if ($problem) { Write-Notice $problem }
  if (Test-CloudSyncedPath "$($Facts.Root)") {
    Write-Notice "The folder $($Facts.Root) is kept in step by a sync client (OneDrive or similar): it locks files while npm and pip write thousands of them." 'Move FRIDAY to a local folder such as C:\FRIDAY-AI-ASSISTANT or D:\FRIDAY, or pause the sync while setup runs.'
  }
  if ($script:IsAdmin) {
    foreach ($part in (Format-Wrapped '[FRIDAY] ' 'Running as administrator: tools are installed for every user and files FRIDAY creates belong to the elevated account. A normal (non-elevated) window is the usual way.' (Get-LineWidth))) { Write-Host $part -ForegroundColor Yellow }
  }
  if (-not $Facts.NodeReachable) {
    $why = if ($Facts.NodeReachError) { " ($($Facts.NodeReachError))" } else { '' }
    if ($Facts.NodeNameError) {
      Write-Notice "nodejs.org, github.com, pypi.org and registry.npmjs.org did not answer$why." 'Their names did not resolve (DNS), which a phone hotspot or a network that just changed often fixes within a minute. Setup waits for the name before each download; if it keeps failing, set the adapter DNS to 1.1.1.1 and 8.8.8.8.'
    } else {
      Write-Notice "nodejs.org, github.com, pypi.org and registry.npmjs.org did not answer$why." 'Setup tries the mirrors listed in config\toolchain-manifest.json; if downloads fail, check the network, VPN or proxy.'
    }
  }
  if (-not $ToolchainOnly) {
    Write-Step ("PC check: Windows build {0}, {1} GB free on the FRIDAY drive" -f $Facts.Build, $free)
  }
}

# This PC's plan (chat model, speech sizes, llama.cpp, CUDA libraries) is printed ONCE, right after the preflight and
# before any download, when Node.js is already here, and recorded (--record) so Steps 5 to 8 can print only what changed once
# the packages are in. On a fresh PC the same print comes at Step 4 (-Late), with the reason when it cannot be made.
# It measures and prints only.
function Show-PcPlan([switch]$Late) {
  if ($ToolchainOnly) { return }
  if ($env:FRIDAY_PLAN_PRINTED -eq '1') { return }
  if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) { return }
  $before = $ErrorActionPreference
  $lines = @()
  $code = 1
  try {
    $ErrorActionPreference = 'Continue'
    # Step 4 (-Late) prints only the rows of the Python step (its scope); the GPU libraries (step 5), the runners (step 6) and the models (steps 7 and 8) print their own.
    $scopeArgs = if ($Late) { @('--scope', 'runtimes') } else { @() }
    $lines = @(& node.exe (Join-Path $Root 'scripts\prefetch-models.cjs') --plan --record @scopeArgs 2>&1 | ForEach-Object { "$_" })
    $code = $LASTEXITCODE
  } catch {
    $code = 1
  } finally {
    $ErrorActionPreference = $before
  }
  # The plan starts with its `This PC` block (`This PC`, then `What this PC gets`). A plan that could not be
  # made (no dependencies yet) prints nothing before Step 1; Step 4 asks again and then says why not.
  if ($code -eq 0 -and ($lines | Where-Object { $_ -match '^This PC\b' })) {
    Write-Step 'Measuring this PC - the plan below decides what setup downloads'
    foreach ($line in $lines) { Write-Host $line }
    $env:FRIDAY_PLAN_PRINTED = '1'
    Set-PlanBytes
  } elseif ($Late) {
    foreach ($line in $lines) { Write-Host $line }
  }
}

# True when the setup plan record belongs to THIS run (its runId or runStarted is this run's) and to THIS PC (the identity
# it was made from is the one runtime\pc-measure.json holds now). A record of an older run or another PC is never read.
function Test-PlanRecordCurrent($record, [string]$root) {
  try {
    $mine = $false
    if ($env:FRIDAY_RUN_ID -and $record.runId -and "$($record.runId)" -eq "$env:FRIDAY_RUN_ID") { $mine = $true }
    if ($env:FRIDAY_RUN_STARTED -and $record.runStarted -and "$($record.runStarted)" -eq "$env:FRIDAY_RUN_STARTED") { $mine = $true }
    if (-not $mine) { return $false }
    $measure = Join-Path $root 'runtime\pc-measure.json'
    if (-not (Test-Path -LiteralPath $measure)) { return $false }
    $identity = "$((Get-Content -LiteralPath $measure -Raw | ConvertFrom-Json).fingerprint)"
    return ($identity -and $record.pcIdentity -and "$($record.pcIdentity)" -eq $identity)
  } catch { return $false }
}

# The size of everything the plan will download (download.totalBytes of <FRIDAY_ROOT>\runtime\setup-plan.json, which
# `prefetch-models.cjs --plan --record` just wrote), kept in FRIDAY_PLAN_BYTES for the closing line "Downloaded this run X GB
# (plan Y GB)". The plan is not measured a second time. Best effort: no record or no number means no "(plan ...)".
function Set-PlanBytes {
  if ($ToolchainOnly) { return }
  if ($env:FRIDAY_PLAN_BYTES) { return }
  try {
    $planRoot = Get-FridayRootPath
    if (-not $planRoot) { return }
    $record = Join-Path $planRoot 'runtime\setup-plan.json'
    if (-not (Test-Path -LiteralPath $record)) { return }
    $json = Get-Content -LiteralPath $record -Raw | ConvertFrom-Json
    if (-not (Test-PlanRecordCurrent $json $planRoot)) { return }
    $total = [double]$json.download.totalBytes
    if ($total -gt 0) { $env:FRIDAY_PLAN_BYTES = ([long]$total).ToString([Globalization.CultureInfo]::InvariantCulture) }
  } catch { }
}

# A FRIDAY_PYTHON left from an older install that points at a file that is gone is removed from the user's own
# environment (and from this session), so it stops being reported on every run. A machine-wide one needs
# administrator rights and is only named.
function Clear-StaleFridayPython {
  $value = [Environment]::GetEnvironmentVariable('FRIDAY_PYTHON', 'User')
  if ($value -and -not (Test-Path -LiteralPath $value)) {
    try {
      [Environment]::SetEnvironmentVariable('FRIDAY_PYTHON', $null, 'User')
      Remove-Item Env:FRIDAY_PYTHON -ErrorAction SilentlyContinue
      Write-Step "FRIDAY_PYTHON named a missing file ($value); it was removed"
    } catch {
      Add-FollowUp "FRIDAY_PYTHON points at $value, which does not exist. Remove it: Settings, System, About, Advanced system settings, Environment Variables."
    }
  }
  $machine = [Environment]::GetEnvironmentVariable('FRIDAY_PYTHON', 'Machine')
  if ($machine -and -not (Test-Path -LiteralPath $machine)) {
    Add-FollowUp "A machine-wide FRIDAY_PYTHON points at $machine, which does not exist. Remove it from the system environment variables (administrator)."
  }
}

function Refresh-Path {
  # Entries already in this session stay (a venv or npm shim put them there); the registry
  # PATH is added, so a tool winget just installed or upgraded is found.
  $machine = [Environment]::GetEnvironmentVariable('Path', 'Machine')
  $user = [Environment]::GetEnvironmentVariable('Path', 'User')
  $seen = @{}
  $merged = New-Object System.Collections.Generic.List[string]
  foreach ($part in (("$env:Path;$machine;$user") -split ';')) {
    $dir = $part.Trim().TrimEnd('\', '/')
    if (-not $dir) { continue }
    $key = $dir.ToLowerInvariant()
    if ($seen.ContainsKey($key)) { continue }
    $seen[$key] = $true
    $merged.Add($dir)
  }
  $env:Path = ($merged -join ';')
}

function Test-TesseractPresent {
  if (Get-Command 'tesseract.exe' -ErrorAction SilentlyContinue) { return $true }
  $dirs = @(
    (Join-Path $env:ProgramFiles 'Tesseract-OCR\tesseract.exe'),
    (Join-Path ${env:ProgramFiles(x86)} 'Tesseract-OCR\tesseract.exe')
  )
  foreach ($exe in $dirs) {
    if ($exe -and (Test-Path -LiteralPath $exe)) { return $true }
  }
  return $false
}

function Get-Version([string]$Command, [string[]]$Arguments) {
  try {
    $text = (& $Command @Arguments 2>&1 | Out-String)
    if ($LASTEXITCODE -ne 0) { return $null }
    # Git for Windows prints 2.56.1.windows.2: the revision after .windows. is part of the version.
    $match = [regex]::Match($text, '\d+\.\d+\.\d+(?:\.windows\.\d+|\.\d+)?')
    if ($match.Success) { return $match.Value }
  } catch { return $null }
  return $null
}

# A version as text (3.14.1, 2.56.1.windows.2, v26.14.0, 5.5.0.20241111) as a [version] that compares by numbers: the
# .windows.N revision of Git for Windows is the fourth number. $null when the text holds no version (never an equal).
function ConvertTo-ComparableVersion([string]$Text) {
  $match = [regex]::Match("$Text", '(\d+(?:\.\d+)+)(?:\.windows\.(\d+))?')
  if (-not $match.Success) { return $null }
  $parts = @($match.Groups[1].Value.Split('.'))
  if ($match.Groups[2].Success) { $parts += $match.Groups[2].Value }
  if ($parts.Count -gt 4) { $parts = @($parts[0..3]) }
  try { return [version]($parts -join '.') } catch { return $null }
}

# 1 when A is newer, -1 when B is newer, 0 when equal, $null when either holds no version.
function Compare-ToolVersion([string]$A, [string]$B) {
  $left = ConvertTo-ComparableVersion $A
  $right = ConvertTo-ComparableVersion $B
  if (-not $left -or -not $right) { return $null }
  return $left.CompareTo($right)
}

function Test-SupportedVersion([string]$Found, [string]$Minimum) {
  if (-not $Found) { return $false }
  $order = Compare-ToolVersion $Found $Minimum
  return ($null -ne $order -and $order -ge 0)
}

function Get-DownloadFolder {
  $folder = Join-Path $Root 'temporary\downloads'
  if (-not (Test-Path -LiteralPath $folder)) { New-Item -ItemType Directory -Force -Path $folder | Out-Null }
  return $folder
}

# Bytes the way scripts\console-table.cjs formatBytes prints them: decimal units, one decimal ('0 B', '512 B', '1.5 KB',
# '820.0 MB', '1.4 GB'), so setup, the download board and the closing table never disagree about one size.
function Format-Size([double]$Bytes) {
  if ($Bytes -lt 0) { return '-' }
  if ($Bytes -lt 1000) { return ('{0} B' -f [math]::Round($Bytes).ToString([Globalization.CultureInfo]::InvariantCulture)) }
  $units = @('KB', 'MB', 'GB', 'TB')
  $scaled = $Bytes / 1000
  $at = 0
  while ($at -lt 3 -and [math]::Round($scaled, 1) -ge 1000) { $scaled = $scaled / 1000; $at++ }
  return ('{0} {1}' -f $scaled.ToString('0.0', [Globalization.CultureInfo]::InvariantCulture), $units[$at])
}

function Format-Elapsed([double]$Seconds) {
  $whole = [int][math]::Round($Seconds)
  if ($whole -ge 60) { return ('{0}m{1:00}s' -f [math]::Floor($whole / 60), ($whole % 60)) }
  return "${whole}s"
}

# One finished row, in the look of the node rows: a green check, the words in purple (plain text in a log file).
function Write-DoneRow([string]$Text) {
  if (Test-LiveConsole) {
    Write-Host '[FRIDAY] ' -NoNewline -ForegroundColor Cyan
    Write-Host ([string][char]0x221A) -NoNewline -ForegroundColor Green
    Write-Host "  $Text" -ForegroundColor DarkMagenta
  } else {
    Write-Host "[FRIDAY] ok  $Text"
  }
}

# A finished download is remembered, not printed: the check that follows (SHA-256, a published list, the publisher's
# signature) is part of its ONE closing row `name  size in elapsed  speed  sha256 ok`, drawn by Write-DownloadRow. When
# scripts\fetch-file.cjs delivered the file it drew the row itself (with `sha256 ok` when the hash was known up front).
function Write-DownloadDone([string]$Target, [datetime]$Started, [string]$Method) {
  $elapsed = (Get-Date) - $Started
  $drawn = ("$Method" -like 'Node.js*')
  $script:DownloadedBytes += [long](Get-Item -LiteralPath $Target).Length
  $script:PendingDownload = @{
    Name = (Split-Path -Leaf $Target)
    Bytes = [double](Get-Item -LiteralPath $Target).Length
    Seconds = [double]$elapsed.TotalSeconds
    Method = "$Method"
    Printed = $drawn
    Checked = [bool]($drawn -and $script:DownloadSha256)
  }
}

function Write-DownloadRow([string]$Check = '', [string]$Detail = '') {
  $item = $script:PendingDownload
  if (-not $item) { return }
  $script:PendingDownload = $null
  if ($item.Printed) {
    # The row is already on screen: a check that came after it is one short line, never a second row.
    if ($Check -and -not $item.Checked) { Write-Step ('{0}  {1} ok' -f $item.Name, $Check) }
    return
  }
  $seconds = [math]::Max([double]$item.Seconds, 0.05)
  $text = '{0}  {1} in {2}  {3:N1} MB/s' -f $item.Name, (Format-Size $item.Bytes), (Format-Elapsed $seconds), (([double]$item.Bytes / 1000000) / $seconds)
  if ("$($item.Method)" -notlike 'Node.js*') { $text += "  via $($item.Method)" }
  if ($Check) { $text += "  $Check ok" }
  if ($Detail) { $text += " ($Detail)" }
  Write-DoneRow $text
}

# A file that was refused (SHA-256 mismatch, bad or missing signature) is deleted: its remembered download row is dropped
# with it, so the next download never draws a green success row for a file that is gone.
function Clear-PendingDownload { $script:PendingDownload = $null }

# What an unpacked archive adds up to, in one row.
function Write-UnpackRow([string]$File, [string]$Folder, [datetime]$Started) {
  $total = 0.0
  try { $total = [double](Get-ChildItem -LiteralPath $Folder -Recurse -File -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum } catch { }
  Write-DoneRow ('{0}  unpacked {1} in {2}' -f (Split-Path -Leaf $File), (Format-Size $total), (Format-Elapsed ((Get-Date) - $Started).TotalSeconds))
}

# The SHA-256 GitHub lists for a release asset ('digest': 'sha256:<64 hex>'), or ''.
function Get-AssetSha256($Asset) {
  return ([regex]::Match("$($Asset.digest)", '^(?i)sha256:([0-9a-f]{64})$')).Groups[1].Value.ToLowerInvariant()
}

# The same coloured percent, size and speed row as the other downloads (scripts\fetch-file.cjs draws it with
# scripts\download-board.cjs). It needs Node.js, so Node.js's own installer goes through the transports below, and a
# PC behind a proxy gets exit code 3 there and falls back to them too. The row goes to stderr: nothing reaches the
# output of the function that called it.
function Invoke-NodeDownload([string]$Url, [string]$Target, [string]$Label) {
  $script = Join-Path $PSScriptRoot 'fetch-file.cjs'
  $node = Get-Command node.exe -ErrorAction SilentlyContinue
  if (-not $node -or -not (Test-Path -LiteralPath $script)) { return $false }
  $before = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    # A SHA-256 known up front is checked there and its closing row says `sha256 ok`.
    $extra = @()
    if ($script:DownloadSha256) { $extra = @('--sha256', $script:DownloadSha256) }
    & $node.Source $script --url $Url --out $Target --label $Label @extra
    return ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $Target) -and ((Get-Item -LiteralPath $Target).Length -gt 0))
  } catch {
    return $false
  } finally {
    $ErrorActionPreference = $before
  }
}

# A large file from a server that does ranges, on a PC without Node.js (the Node.js and Python installers of a fresh PC are
# fetched this way): eight curl.exe processes each fetch one range into its own piece at the same time, and the pieces are
# joined. One connection often runs far below the line; the pieces need nothing but curl.exe (Windows 10 and newer). A live
# row shows the size done of the total, the speed and the time left. Returns $true when $Target holds every byte (the caller
# checks its SHA-256 or signature as for any download), $false when anything is missing, so the single-stream transports run
# next. The pieces are KEPT when the line stalls or drops (with <file>.pieces.json, the url and size they belong to): the
# next call finds them and asks only for the missing end of each piece (a range that starts where the piece stopped, the same
# resume as curl -C -), up to three rounds in one call. They are removed once the file is joined, or when the url or size
# changed; a piece nobody continued for two weeks is cleaned by Invoke-OfficialDownload.
function Invoke-CurlRangeDownload([string]$Url, [string]$Target, [string]$Label) {
  $curl = Get-Command curl.exe -ErrorAction SilentlyContinue
  if (-not $curl) { return $false }
  $plan = New-Object System.Collections.Generic.List[object]
  $procs = New-Object System.Collections.Generic.List[object]
  $live = Test-LiveConsole
  $hidden = $false
  $meta = "$Target.pieces.json"
  try {
    $head = @(& curl.exe --silent --head --location --proto '=https' --proto-redir '=https' --connect-timeout 20 --max-time 60 $Url 2>$null)
    if ($LASTEXITCODE -ne 0 -or $head.Count -eq 0) { return $false }
    $length = [int64]0
    $ranges = $false
    foreach ($line in $head) {
      $row = "$line".Trim()
      if ($row -match '^HTTP/') { $length = [int64]0; $ranges = $false }
      elseif ($row -match '^(?i)content-length:\s*(\d+)$') { $length = [int64]$Matches[1] }
      elseif ($row -match '^(?i)accept-ranges:\s*bytes') { $ranges = $true }
    }
    if (-not $ranges -or $length -lt 33554432) { return $false }
    $count = 8
    $each = [int64][math]::Ceiling($length / $count)
    # Pieces of an earlier call count only when they belong to this url, this size and this split; anything else is removed.
    $same = $false
    if (Test-Path -LiteralPath $meta) {
      try {
        $old = Get-Content -LiteralPath $meta -Raw | ConvertFrom-Json
        $same = ("$($old.url)" -eq $Url) -and ([int64]$old.length -eq $length) -and ([int]$old.count -eq $count)
      } catch { $same = $false }
    }
    Get-ChildItem -LiteralPath (Split-Path -Parent $Target) -Filter ((Split-Path -Leaf $Target) + '.piece*') -File -ErrorAction SilentlyContinue |
      Where-Object { -not $same -or $_.Name -like '*.next' } | Remove-Item -Force -ErrorAction SilentlyContinue
    if (-not $same) { Remove-Item -LiteralPath $meta -Force -ErrorAction SilentlyContinue }
    [IO.File]::WriteAllText($meta, ([ordered]@{ url = $Url; length = $length; count = $count } | ConvertTo-Json -Compress))
    for ($i = 0; $i -lt $count; $i++) {
      $from = [int64]$i * $each
      $to = [math]::Min($length - 1, $from + $each - 1)
      if ($from -gt $to) { break }
      $plan.Add([pscustomobject]@{ Piece = "$Target.piece$i"; From = $from; To = $to })
    }
    if ($live) { try { [Console]::CursorVisible = $false; $hidden = $true } catch { } }
    $frames = [char[]]'|/-\'
    $started = Get-Date
    $moved = Get-Date
    $last = [int64]0
    $tick = 0
    $lastBeat = 0
    $stalled = $false
    for ($round = 1; $round -le 3 -and -not $stalled; $round++) {
      $procs.Clear()
      foreach ($part in $plan) {
        $have = if (Test-Path -LiteralPath $part.Piece) { (Get-Item -LiteralPath $part.Piece).Length } else { [int64]0 }
        if ($have -gt ($part.To - $part.From + 1)) { Remove-Item -LiteralPath $part.Piece -Force; $have = [int64]0 }
        if ($have -eq ($part.To - $part.From + 1)) { continue }
        $next = "$($part.Piece).next"
        Remove-Item -LiteralPath $next -Force -ErrorAction SilentlyContinue
        $curlArgs = @('--fail', '--silent', '--show-error', '--location', '--proto', '=https', '--proto-redir', '=https', '--connect-timeout', '30', '--speed-limit', '1024', '--speed-time', '60', '--retry', '3', '--range', "$($part.From + $have)-$($part.To)", '--output', ('"' + $next + '"'), ('"' + $Url + '"'))
        $child = Start-Process -FilePath 'curl.exe' -ArgumentList $curlArgs -NoNewWindow -PassThru
        $null = $child.Handle  # keeps the exit code readable after the process ended
        $procs.Add([pscustomobject]@{ Proc = $child; Part = $part; Next = $next })
      }
      if ($procs.Count -eq 0) { break }
      for (;;) {
        $running = @($procs | Where-Object { -not $_.Proc.HasExited })
        $done = [int64]0
        foreach ($part in $plan) {
          if (Test-Path -LiteralPath $part.Piece) { $done += (Get-Item -LiteralPath $part.Piece).Length }
          if (Test-Path -LiteralPath "$($part.Piece).next") { $done += (Get-Item -LiteralPath "$($part.Piece).next").Length }
        }
        if ($done -gt $last) { $last = $done; $moved = Get-Date }
        $seconds = [math]::Max(0.1, ((Get-Date) - $started).TotalSeconds)
        if ($running.Count -eq 0) { break }
        if (((Get-Date) - $moved).TotalSeconds -gt 90) {
          foreach ($job in $running) { Stop-ProcessTree $job.Proc.Id }
          $stalled = $true
          break
        }
        $speed = [double]$done / $seconds
        $left = if ($speed -gt 0) { Format-Elapsed (([double]$length - $done) / $speed) } else { '-' }
        $text = '{0}  {1} / {2}  {3:N1} MB/s  {4} left' -f $Label, (Format-Size $done), (Format-Size $length), ($speed / 1000000), $left
        if ($live) {
          $room = (Get-LineWidth) - 3
          if ($text.Length -gt $room) { $text = $text.Substring(0, $room) }
          Write-Host ("`r" + $frames[$tick % $frames.Count] + ' ' + $text + (' ' * [math]::Max(0, $room - $text.Length))) -NoNewline -ForegroundColor Cyan
          $tick++
          Start-Sleep -Milliseconds 250
        } else {
          if ($seconds - $lastBeat -ge 15) { Write-Host "[FRIDAY] $text"; $lastBeat = $seconds }
          Start-Sleep -Milliseconds 500
        }
      }
      if ($live) { Write-Host ("`r" + (' ' * ((Get-LineWidth) - 1)) + "`r") -NoNewline }
      # What each curl delivered continues its piece (the bytes of a range that started where the piece stopped are a valid
      # continuation, whether the process finished or was stopped); the next round asks for what is still missing.
      foreach ($job in $procs) {
        if (-not (Test-Path -LiteralPath $job.Next)) { continue }
        $have = if (Test-Path -LiteralPath $job.Part.Piece) { (Get-Item -LiteralPath $job.Part.Piece).Length } else { [int64]0 }
        $room = ($job.Part.To - $job.Part.From + 1) - $have
        if ((Get-Item -LiteralPath $job.Next).Length -le $room) {
          $in = [IO.File]::OpenRead($job.Next)
          $out = [IO.File]::Open($job.Part.Piece, [IO.FileMode]::Append, [IO.FileAccess]::Write)
          try { $in.CopyTo($out, 4194304) } finally { $out.Dispose(); $in.Dispose() }
        }
        Remove-Item -LiteralPath $job.Next -Force -ErrorAction SilentlyContinue
      }
    }
    $total = [int64]0
    foreach ($part in $plan) {
      if (-not (Test-Path -LiteralPath $part.Piece)) { return $false }
      $got = (Get-Item -LiteralPath $part.Piece).Length
      if ($got -ne ($part.To - $part.From + 1)) { return $false }
      $total += $got
    }
    if ($total -ne $length) { return $false }
    $out = [IO.File]::Open($Target, [IO.FileMode]::Create, [IO.FileAccess]::Write)
    try {
      foreach ($part in $plan) {
        $in = [IO.File]::OpenRead($part.Piece)
        try { $in.CopyTo($out, 4194304) } finally { $in.Dispose() }
      }
    } finally { $out.Dispose() }
    if ((Get-Item -LiteralPath $Target).Length -ne $length) { return $false }
    # Joined: the pieces have done their work.
    foreach ($part in $plan) { Remove-Item -LiteralPath $part.Piece -Force -ErrorAction SilentlyContinue }
    Remove-Item -LiteralPath $meta -Force -ErrorAction SilentlyContinue
    return $true
  } catch {
    return $false
  } finally {
    foreach ($job in $procs) { try { if (-not $job.Proc.HasExited) { Stop-ProcessTree $job.Proc.Id } } catch { } }
    if ($hidden) { try { [Console]::CursorVisible = $true } catch { } }
  }
}

# One source, up to four transports in order: Node.js with the live row, parallel curl.exe ranges (no Node.js needed), one
# curl.exe stream (Win10+, under the live row with the size and speed of its .part), then Windows WebRequest (same row). Returns the name of the transport that worked, or $null; each failure is added to
# $Errors. TLS stays fully enabled; proxy settings are honoured from the system.
function Receive-FromSource([string]$Url, [string]$FileName, [string]$Target, $Errors) {
  if (Invoke-NodeDownload $Url $Target $FileName) { return 'Node.js (fetch-file.cjs)' }
  if (Test-Path -LiteralPath $Target) { Remove-Item -LiteralPath $Target -Force }
  # A part with a range table (<part>.json) was written by the parallel pool: it is a full-size file with holes. curl -C -
  # would read that size as complete (416) and the holes would fail the SHA-256, so the part goes before any curl transport.
  if (Test-Path -LiteralPath "$Target.part.json") {
    Remove-Item -LiteralPath "$Target.part", "$Target.part.json" -Force -ErrorAction SilentlyContinue
  }
  if (Invoke-CurlRangeDownload $Url $Target $FileName) { return 'curl.exe (parallel ranges)' }
  if (Test-Path -LiteralPath $Target) { Remove-Item -LiteralPath $Target -Force }
  $curl = Get-Command curl.exe -ErrorAction SilentlyContinue
  if ($curl) {
    # The bytes land in <file>.part, the file fetch-file.cjs keeps too: a dropped connection leaves the part, and curl -C -
    # (here, or in the next run) asks only for the rest. The part becomes the file only when curl finished it.
    $part = "$Target.part"
    try {
      # A stream slower than 1 KB/s for 60 s is a stalled one (--speed-limit, --speed-time): curl stops it and the next transport runs.
      # curl runs as a process of this window with its own bar off (--silent), under the live row of Wait-InstallerProcess:
      # a spinner, the time, the size of the .part and its speed, so the window never looks stuck and the numbers are real.
      $curlErr = [IO.Path]::ChangeExtension($part, '.err')
      $curlArgs = @('--fail', '--location', '--proto', '=https', '--proto-redir', '=https', '--silent', '--show-error', '--connect-timeout', '30', '--speed-limit', '1024', '--speed-time', '60', '--retry', '5', '--retry-delay', '2', '-C', '-', '--output', ('"' + $part + '"'), ('"' + $Url + '"'))
      $curlProcess = Start-Process -FilePath 'curl.exe' -ArgumentList $curlArgs -NoNewWindow -PassThru -RedirectStandardError $curlErr -ErrorAction Stop
      Wait-InstallerProcess $curlProcess "downloading $FileName" '' $part -StallSeconds 90
      $global:LASTEXITCODE = if ($script:InstallerTimedOut) { 124 } else { [int]$curlProcess.ExitCode }
      $curlNote = ''
      try { $curlNote = ((Get-Content -LiteralPath $curlErr -ErrorAction SilentlyContinue) -join ' ').Trim() } catch { }
      Remove-Item -LiteralPath $curlErr -Force -ErrorAction SilentlyContinue
      if ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $part) -and ((Get-Item -LiteralPath $part).Length -gt 0)) {
        Move-Item -LiteralPath $part -Destination $Target -Force
        return 'curl.exe'
      }
      if ($curlNote) { $Errors.Add("curl.exe: $curlNote") | Out-Null }
      # The stall rule stopped it (exit 124 stays): the reason says so, and names the .part only when one is kept.
      if ($script:InstallerStalled) {
        $kept = if ((Test-Path -LiteralPath $part) -and ((Get-Item -LiteralPath $part).Length -gt 0)) { ' (the .part is kept for the next run)' } else { '' }
        throw "no new byte for 90 s, stopped$kept"
      }
      throw "curl.exe exit $LASTEXITCODE"
    } catch {
      $Errors.Add("curl.exe: $($_.Exception.Message)") | Out-Null
      if ((Test-Path -LiteralPath $part) -and ((Get-Item -LiteralPath $part).Length -eq 0)) { Remove-Item -LiteralPath $part -Force }
    }
  }
  try {
    # Windows PowerShell 5.1 draws a progress UI for Invoke-WebRequest that slows a large download several times over: the call
    # runs in its own powershell.exe with the progress UI off, under the live row (a spinner, the time, the size and the speed
    # of the file as it grows), so the window never looks stuck and the bytes arrive at the speed of the line.
    # -TimeoutSec is the wait for an answer and for the next bytes, so a stalled connection ends and the next source runs.
    # ServicePointManager is per process: the child powershell.exe adds TLS 1.2 (and 1.3 where its .NET has it) itself, as the
    # top of this script does, or an older Windows 10 offers only TLS 1.0 and nodejs.org, python.org and GitHub refuse it.
    $env:FRIDAY_DL_URL = $Url
    $env:FRIDAY_DL_OUT = $Target
    $command = "try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072 -bor 12288 } catch { try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072 } catch { } }; `$ProgressPreference='SilentlyContinue'; `$ErrorActionPreference='Stop'; try { Invoke-WebRequest -Uri `$env:FRIDAY_DL_URL -OutFile `$env:FRIDAY_DL_OUT -UseBasicParsing -MaximumRedirection 10 -TimeoutSec 120 } catch { [Console]::Error.WriteLine(`$_.Exception.Message); exit 1 }"
    $webErr = Join-Path ([IO.Path]::GetTempPath()) ('friday-web-{0}.err' -f [guid]::NewGuid().ToString('N'))
    $webProcess = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ('"' + $command + '"')) -NoNewWindow -PassThru -RedirectStandardError $webErr -ErrorAction Stop
    Wait-InstallerProcess $webProcess "downloading $FileName" '' $Target -StallSeconds 90
    $webCode = if ($script:InstallerTimedOut) { 124 } else { [int]$webProcess.ExitCode }
    $webNote = ''
    try { $webNote = ((Get-Content -LiteralPath $webErr -ErrorAction SilentlyContinue) -join ' ').Trim() } catch { }
    Remove-Item -LiteralPath $webErr -Force -ErrorAction SilentlyContinue
    if ($webCode -eq 0 -and (Test-Path -LiteralPath $Target) -and ((Get-Item -LiteralPath $Target).Length -gt 0)) { return 'Invoke-WebRequest' }
    # The stall rule stopped it (exit 124): the catch below deletes the partial file, so no kept part is named.
    if ($script:InstallerStalled) { throw 'no new byte for 90 s, stopped' }
    if ($webNote) { throw $webNote }
    throw "downloaded file is empty or incomplete: $Url (exit $webCode)"
  } catch {
    $Errors.Add("Invoke-WebRequest: $($_.Exception.Message)") | Out-Null
    if (Test-Path -LiteralPath $Target) { Remove-Item -LiteralPath $Target -Force }
  } finally {
    Remove-Item Env:FRIDAY_DL_URL, Env:FRIDAY_DL_OUT -ErrorAction SilentlyContinue
  }
  return $null
}

# The official URL first. Mirrors (the source rows of config\tool-sources, see Get-MirrorUrls) are only a second road to the
# same bytes: they are tried when the official source fails, and the caller checks every file it gets the same way
# (published SHA-256, pinned SHA-256 or the publisher's signature), so a mirror that serves something else is refused.
function Invoke-OfficialDownload([string]$Url, [string]$FileName, [string[]]$Mirrors = @(), [string]$Sha256 = '') {
  # The file name lands in the download folder: a name with a folder part, a drive or a ".." never leaves it.
  if (-not $FileName -or $FileName -match '[\\/:]' -or $FileName -match '\.\.') { throw "refusing to download to the file name '$($FileName -replace '[^\x20-\x7e]', '?')'" }
  # The row of an earlier download that nothing checked is drawn now, so no download goes without its row.
  Write-DownloadRow
  # A SHA-256 the caller knows travels with the download: every source, a mirror included, must deliver exactly those bytes.
  $script:DownloadSha256 = "$Sha256".Trim().ToLowerInvariant()
  if ($script:DownloadSha256 -notmatch '^[0-9a-f]{64}$') { $script:DownloadSha256 = '' }
  $target = Join-Path (Get-DownloadFolder) $FileName
  # A part (or a curl range piece) nobody continued for two weeks is gone; a newer one is what the next transport resumes.
  try {
    foreach ($leftover in @('*.part', '*.piece*')) {
      Get-ChildItem -LiteralPath (Split-Path -Parent $target) -Filter $leftover -File -ErrorAction SilentlyContinue |
        Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-14) } | Remove-Item -Force -ErrorAction SilentlyContinue
    }
  } catch { }
  if (Test-Path -LiteralPath $target) {
    # A file of an earlier run whose SHA-256 is the published one is the download: nothing is fetched twice.
    $kept = ''
    if ($script:DownloadSha256) { try { $kept = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant() } catch { } }
    if ($kept -and $kept -eq $script:DownloadSha256) {
      Write-Step "$FileName is already downloaded and its SHA-256 matches the published one"
      $script:LastDownloadSource = $Url
      return $target
    }
    Remove-Item -LiteralPath $target -Force
  }
  Write-Step "downloading $FileName from $Url"
  $started = Get-Date
  $errors = New-Object System.Collections.Generic.List[string]
  $sources = @($Url) + @($Mirrors | Where-Object { $_ -and $_ -ne $Url })
  for ($index = 0; $index -lt $sources.Count; $index++) {
    if ($index -gt 0) {
      $hostName = $sources[$index]
      try { $hostName = ([uri]$sources[$index]).Host } catch { }
      $why = if ($errors.Count -gt 0) { $errors[$errors.Count - 1] } else { 'no transport finished the file' }
      Write-Step "second source $hostName for $FileName (the first failed: $why)"
    }
    $method = Receive-FromSource $sources[$index] $FileName $target $errors
    if ($method) {
      $script:LastDownloadSource = $sources[$index]
      Write-DownloadDone $target $started $method
      return $target
    }
  }
  $joined = $errors -join '; '
  throw "official download failed for $Url - $joined"
}

# A directly downloaded installer runs with the owner's rights, so it must prove itself first, and the check fails
# closed (winget verifies its own manifests and never comes here). The file runs only when one of these holds: it carries a
# Valid Authenticode signature whose signer is the expected publisher, or its SHA-256 was just matched to the list or sidecar
# the vendor published beside it ($ChecksumVerified). A corrupt or altered file (HashMismatch) is deleted; anything else is
# deleted and refused, so the next method runs. The Tesseract installer is found and checked by the pin resolver
# (Install-ResolvedTesseract) and is checked here once more before it runs.
# The names a signing certificate carries: its simple name and the CN and O of its subject.
function Get-SignerNames($Certificate) {
  $names = New-Object System.Collections.Generic.List[string]
  if (-not $Certificate) { return @() }
  try { $names.Add("$($Certificate.GetNameInfo('SimpleName', $false))") } catch { }
  foreach ($part in [regex]::Matches("$($Certificate.Subject)", '(?:^|,\s*)(?:CN|O)=("(?:[^"]|"")*"|[^,]*)')) {
    $value = $part.Groups[1].Value.Trim()
    if ($value.Length -ge 2 -and $value.StartsWith('"') -and $value.EndsWith('"')) { $value = $value.Substring(1, $value.Length - 2).Replace('""', '"') }
    $names.Add($value)
  }
  return @($names)
}

# The signer name of the UB-Mannheim installers, as the certificate spells it (a-umlaut in Universitaet): built from its code point
# so this file stays 7-bit ASCII. The transliteration is not accepted.
$script:PublisherMannheim = ('Universit' + [char]0x00E4 + 't Mannheim')

# The whole name of the expected publisher equals a name of the certificate (Unicode NFC, any case): never a part of a name.
function Test-PublisherIsSigner([string[]]$Names, [string]$Publisher) {
  $want = "$Publisher".Normalize([Text.NormalizationForm]::FormC).Trim().ToLowerInvariant()
  if (-not $want) { return $false }
  foreach ($name in $Names) {
    if ("$name".Normalize([Text.NormalizationForm]::FormC).Trim().ToLowerInvariant() -eq $want) { return $true }
  }
  return $false
}

function Assert-InstallerSignature([string]$File, [string[]]$Publishers = @(), [bool]$ChecksumVerified = $false) {
  $name = Split-Path -Leaf $File
  $extension = [IO.Path]::GetExtension($File).ToLowerInvariant()
  if ($extension -ne '.exe' -and $extension -ne '.msi') { return }
  # Hashed before the signature is read; Install-Package compares it again just before the installer starts.
  $script:CheckedInstallerHash = (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash
  $status = 'Unknown'
  $subject = ''
  $signerNames = @()
  if (Get-Command Get-AuthenticodeSignature -ErrorAction SilentlyContinue) {
    try {
      $signature = Get-AuthenticodeSignature -LiteralPath $File
      $status = "$($signature.Status)"
      # UnknownError = the certificate revocation or chain could not be checked (usually the network): asked again, up to 3 times 5 s apart.
      $signatureTries = 0
      while ($status -eq 'UnknownError' -and $signatureTries -lt 3) {
        $signatureTries++
        Write-Step "signature of $name could not be checked ($($signature.StatusMessage))"
        Write-Step "asking again in 5 s (try $signatureTries of 3)"
        Start-Sleep -Seconds 5
        $signature = Get-AuthenticodeSignature -LiteralPath $File
        $status = "$($signature.Status)"
      }
      # Windows' own StatusMessage is not printed for the other statuses: for NotSigned it is the generic script-signing text
      # ("You cannot run this script ... about_Execution_Policies") whatever the file type, which misreads an unsigned .exe. The
      # decision below names the status once: on the accepted row, or in the reason the file was refused.
      if ($signature.SignerCertificate) {
        $subject = $signature.SignerCertificate.GetNameInfo('SimpleName', $false)
        $signerNames = Get-SignerNames $signature.SignerCertificate
      }
    } catch { $status = 'Unknown' }
  }
  if ($status -eq 'HashMismatch') {
    Clear-PendingDownload
    Remove-Item -LiteralPath $File -Force -ErrorAction SilentlyContinue
    throw "the downloaded file failed its signature check (HashMismatch: corrupt or altered) and was deleted: $name"
  }
  if ($status -eq 'Valid') {
    foreach ($publisher in $Publishers) {
      if ($publisher -and (Test-PublisherIsSigner $signerNames $publisher)) {
        Write-DownloadRow $(if ($ChecksumVerified) { 'sha256' } else { 'signature' }) $subject
        return
      }
    }
  }
  if ($ChecksumVerified) {
    # Accepted by its published SHA-256: an unsigned installer (the tesseract-ocr GitHub build) is said as such, in plain words.
    $how = if ($status -eq 'NotSigned') { 'not Authenticode-signed; its published SHA-256 matched' } elseif ($subject) { "signature $status, signer '$subject'; its published SHA-256 matched" } else { "signature $status; its published SHA-256 matched" }
    Write-DownloadRow 'sha256' $how
    return
  }
  if ($status -eq 'UnknownError') {
    Clear-PendingDownload
    Remove-Item -LiteralPath $File -Force -ErrorAction SilentlyContinue
    throw 'the signature could not be verified (certificate revocation or chain could not be checked, usually the network); the installer was not run'
  }
  Clear-PendingDownload
  Remove-Item -LiteralPath $File -Force -ErrorAction SilentlyContinue
  throw "$name has no published SHA-256 and no valid signature from the expected publisher ($($Publishers -join ', ')); signature status $status, signer '$subject'. It was deleted and not run"
}

# An installer run silently prints nothing for a minute or two. On a console a moving line (a spinner, the name and
# the time) shows the window is alive; in a log file one line says it is still running every 15 seconds. The exit code stays
# in $Process.ExitCode. A vendor installer that is still running after 15 minutes (the "vendor-installer" limit of
# STEP_LIMITS in scripts\live-console.cjs) is stopped with its children: $script:InstallerTimedOut is set and the caller
# says "try the next source" (a method failure, never a hard stop).
$script:InstallerHardMinutes = 15
# A download (curl or Invoke-WebRequest, -StallSeconds) is not held to the installer limit: a 300 MB file on a 0.3 MB/s line
# needs longer than 15 minutes and is still healthy while its file grows. It is stopped after that many seconds without one new
# byte (the 90 s rule of the parallel-range road), and only a trickle that never ends meets this generous ceiling.
$script:DownloadCeilingMinutes = 120
$script:InstallerTimedOut = $false
# Set with InstallerTimedOut when the stall rule (-StallSeconds) stopped a download, so its reason says "no new byte", not "exit 124".
$script:InstallerStalled = $false
# True once Initialize-ConsoleOutput switched virtual terminal processing on (escape sequences such as ESC[K work).
$script:ConsoleVt = $false
function Stop-ProcessTree([int]$ProcessId) {
  try { & taskkill.exe /PID $ProcessId /T /F 2>&1 | Out-Null } catch { }
  try { Stop-Process -Id $ProcessId -Force -ErrorAction SilentlyContinue } catch { }
}
# What a folder has grown by since `$Baseline` (bytes), summed over its files. Never throws: a folder that is missing reads 0.
function Get-FolderGrowth([string]$Folder, [long]$Baseline) {
  try {
    if (-not $Folder -or -not (Test-Path -LiteralPath $Folder)) { return 0 }
    # A single file (a .part that grows) is measured by its length.
    if (Test-Path -LiteralPath $Folder -PathType Leaf) { return [long][math]::Max(0, ((Get-Item -LiteralPath $Folder).Length) - $Baseline) }
    $sum = (Get-ChildItem -LiteralPath $Folder -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum
    return [long][math]::Max(0, ([long]$sum) - $Baseline)
  } catch { return 0 }
}

function Wait-InstallerProcess($Process, [string]$Label, [string]$Detail = '', [string]$WatchFolder = '', [int]$StallSeconds = 0) {
  $null = $Process.Handle
  $script:InstallerTimedOut = $false
  $script:InstallerStalled = $false
  $live = Test-LiveConsole
  # The frames follow the rule of scripts\console-probe.cjs: the braille spinner on a console that shows it (Windows Terminal,
  # code page 65001), the ASCII wheel anywhere else. Erasing uses ESC[K when the console has virtual terminal processing.
  $unicode = [bool]($env:WT_SESSION -or $env:TERM_PROGRAM -or ($env:ConEmuANSI -eq 'ON') -or ("$env:FRIDAY_CODEPAGE" -eq '65001'))
  if ("$env:FRIDAY_ASCII" -eq '1' -or $env:TERM -eq 'dumb') { $unicode = $false }
  $frames = if ($unicode) { [char[]](0x280B, 0x2819, 0x2839, 0x2838, 0x283C, 0x2834, 0x2826, 0x2827, 0x2807, 0x280F) } else { [char[]]'|/-\' }
  $erase = if ($script:ConsoleVt) { ([string][char]27) + '[K' } else { '' }
  $started = Get-Date
  $tick = 0
  $lastBeat = 0
  $hardSeconds = 60 * $script:InstallerHardMinutes
  # A download that reports its growth (-StallSeconds with a file to watch) ends on a stall, not on the installer limit.
  $stallRule = ($StallSeconds -gt 0 -and [bool]$WatchFolder)
  if ($stallRule) { $hardSeconds = 60 * $script:DownloadCeilingMinutes }
  $grewAt = 0
  $grewTo = [long]0
  # The size and the speed of what the installer fetches are measured once a second (not on every 120 ms frame), and the console
  # width is read once a second too: a RawUI query on every frame is the slowest part of the row.
  $watchBase = 0
  if ($WatchFolder -and (Test-Path -LiteralPath $WatchFolder -PathType Leaf)) {
    try { $watchBase = [long](Get-Item -LiteralPath $WatchFolder).Length } catch { }
  } elseif ($WatchFolder -and (Test-Path -LiteralPath $WatchFolder)) {
    try { $watchBase = [long](Get-ChildItem -LiteralPath $WatchFolder -Recurse -File -Force -ErrorAction SilentlyContinue | Measure-Object -Property Length -Sum).Sum } catch { }
  }
  $growth = [long]0
  $growthNote = ''
  $lastRead = -1
  $room = 0
  $samples = New-Object System.Collections.Generic.List[object]
  # The hardware cursor would blink at the end of a row redrawn ten times a second: it is hidden while the row runs and
  # shown again whatever happens (the finally below runs on Ctrl+C and on an error too).
  $cursorHidden = $false
  if ($live) { try { [Console]::CursorVisible = $false; $cursorHidden = $true } catch { } }
  try {
    while (-not $Process.HasExited) {
      $seconds = [int][math]::Floor(((Get-Date) - $started).TotalSeconds)
      $clock = if ($seconds -ge 60) { '{0}m{1:00}s' -f [math]::Floor($seconds / 60), ($seconds % 60) } else { "${seconds}s" }
      if ($seconds -ge $hardSeconds) {
        $script:InstallerTimedOut = $true
        Stop-ProcessTree $Process.Id
        break
      }
      if ($stallRule -and ($seconds - $grewAt) -ge $StallSeconds) {
        $script:InstallerTimedOut = $true
        Stop-ProcessTree $Process.Id
        $script:InstallerStalled = $true
        break
      }
      if ($seconds -ne $lastRead) {
        $lastRead = $seconds
        $room = (Get-LineWidth) - 1
        if ($WatchFolder) {
          $growth = Get-FolderGrowth $WatchFolder $watchBase
          if ($growth -gt $grewTo) { $grewTo = $growth; $grewAt = $seconds }
          $samples.Add(@($seconds, $growth))
          while ($samples.Count -gt 6) { $samples.RemoveAt(0) }
          $growthNote = ''
          if ($growth -gt 0) {
            $growthNote = (Format-Size $growth) + ' so far'
            $first = $samples[0]
            $span = $seconds - $first[0]
            if ($span -ge 2 -and ($growth - $first[1]) -gt 0) { $growthNote += ' - ' + (Format-Size (($growth - $first[1]) / $span)) + '/s' }
          }
        }
      }
      if ($live) {
        # The row is cut to the console (one column spare), so a narrow window never wraps it and leaves a stale copy.
        $shownDetail = if ($growthNote) { $growthNote } else { $Detail }
        $tail = if ($shownDetail) { " - $clock - $shownDetail" } else { " - $clock" }
        $name = $Label
        if (2 + $name.Length + $tail.Length -gt $room) {
          if ($tail.Length + 5 -gt $room) { $tail = " - $clock" }
          $keep = [math]::Max(1, $room - 2 - $tail.Length - 3)
          if ($name.Length -gt $keep) { $name = $name.Substring(0, $keep) + '...' }
        }
        $row = ("{0} {1}{2}" -f $frames[$tick % $frames.Count], $name, $tail)
        if ($row.Length -gt $room) { $row = $row.Substring(0, $room) }
        Write-Host ("`r" + $row + $erase + $(if ($erase) { '' } else { ' ' * [math]::Max(0, $room - $row.Length) })) -NoNewline -ForegroundColor Cyan
        $tick++
        Start-Sleep -Milliseconds 120
      } else {
        if ($seconds - $lastBeat -ge 15) {
          Write-Host $(if ($growthNote) { "[FRIDAY] $Label - still running, $clock, $growthNote" } else { "[FRIDAY] $Label - still running, $clock" })
          $lastBeat = $seconds
        }
        Start-Sleep -Milliseconds 500
      }
    }
    if (-not $script:InstallerTimedOut) { $Process.WaitForExit() }
  } finally {
    if ($live) {
      # The row is wiped as wide as this console, never a fixed number of columns.
      $wipe = (Get-LineWidth)
      Write-Host ("`r" + $(if ($erase) { $erase } else { ' ' * $wipe + "`r" })) -NoNewline
    }
    if ($cursorHidden) { try { [Console]::CursorVisible = $true } catch { } }
  }
}

# Exit codes of installers and of winget, signed as PowerShell reads them. 'ok' = installed or already there; 'restart' =
# installed, Windows must restart to finish (3010 and 1641 of Windows Installer, 0x8A150109 and 0x8A15010B of winget);
# anything else is a failure. The unsigned spelling of the same code (2316632161) is accepted too.
function ConvertTo-SignedExitCode([long]$Code) {
  if ($Code -gt 2147483647 -and $Code -le 4294967295) { return [long]($Code - 4294967296) }
  return $Code
}
function Get-InstallerExitKind([long]$Code) {
  $signed = ConvertTo-SignedExitCode $Code
  # 0 = done; -1978335189 (0x8A15002B) = no newer version; -1978335135 (0x8A150061) = already installed.
  if ($signed -eq 0 -or $signed -eq -1978335189 -or $signed -eq -1978335135) { return 'ok' }
  if ($signed -eq 3010 -or $signed -eq 1641 -or $signed -eq -1978334967 -or $signed -eq -1978334965) { return 'restart' }
  return 'fail'
}
# Said once, in the closing block: a tool whose installer asked for a restart is installed, but not finished until then.
$script:RestartWanted = $false
function Set-RestartWanted([string]$What, [long]$Code) {
  $script:RestartWanted = $true
  Add-FollowUp "Restart Windows to finish installing $What (the installer answered ${Code}: installed, restart wanted)"
}

# Per-machine installers (the Node.js and PowerShell MSIs, a vendor EXE) need an administrator, and a silent run (msiexec /qn)
# shows no permission prompt, so it fails with 1925 or 1603 when the window is not elevated. Said once, before the first one.
function Test-Administrator {
  if ($null -ne $script:IsAdmin) { return [bool]$script:IsAdmin }
  try { return ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) } catch { return $false }
}
$script:ElevationAnnounced = $false
function Write-ElevationNote([string]$What) {
  if ($script:ElevationAnnounced -or (Test-Administrator)) { return }
  $script:ElevationAnnounced = $true
  Write-Step "$What may ask for permission (UAC): choose Yes or run as administrator"
}
# A permission prompt (UAC) the owner answered No to, for one tool: one line, and no second prompt for the same tool in this
# run. winget answers 0x8A15010C (-1978334964) for a cancelled install, msiexec 1602 (user cancelled) or 1223, and Start-Process -Verb RunAs
# throws "The operation was canceled by the user." The tool is the label of the Ensure-* call that is running.
$script:CurrentTool = ''
$script:UacDeclinedTools = @{}
# The exit code of the last installer Install-Package ran (the safe Node.js upgrade reads it to tell kept from failed).
$script:LastInstallerExit = [long]0
function Test-UacDeclined([string]$Reason, [long]$Code = 0) {
  # 1602 = ERROR_INSTALL_USEREXIT: the person cancelled the installation (MS Learn, Windows Installer error codes).
  if ($Code -eq -1978334964 -or $Code -eq 1223 -or $Code -eq 1602) { return $true }
  return [bool]("$Reason" -match '(?i)canceled by the user|cancelled by the user')
}
function Get-UacToolName([string]$Fallback) {
  if ("$script:CurrentTool") { return "$script:CurrentTool" }
  return "$Fallback"
}
function Set-UacDeclined([string]$Tool) { $script:UacDeclinedTools["$Tool"] = $true }
function Assert-UacNotDeclined([string]$Tool) {
  if ($script:UacDeclinedTools.ContainsKey("$Tool")) {
    throw "permission (UAC) was declined for $Tool; run setup again and answer Yes, or install it by hand"
  }
}
# True when starting a program failed because it must run elevated (Win32 error 740, "The requested operation requires elevation").
function Test-ElevationRequired($ErrorRecord) {
  $exception = $ErrorRecord.Exception
  while ($exception) {
    if ($exception -is [System.ComponentModel.Win32Exception] -and $exception.NativeErrorCode -eq 740) { return $true }
    $exception = $exception.InnerException
  }
  return [bool]("$($ErrorRecord.Exception.Message)" -match 'requires elevation')
}
function Start-InstallerProcess([string]$FilePath, [string[]]$Arguments, [bool]$Elevate = $false) {
  $tool = Get-UacToolName (Split-Path -Leaf $FilePath)
  if ($Elevate -and -not (Test-Administrator)) {
    Assert-UacNotDeclined $tool
    Write-ElevationNote (Split-Path -Leaf $FilePath)
    # An elevated start waits, silent and without a limit, until the permission prompt is answered: every prompt is named.
    Write-Step "${tool}: say Yes to the Windows prompt (UAC), maybe behind this window"
    try {
      return (Start-Process $FilePath -ArgumentList $Arguments -Verb RunAs -PassThru)
    } catch {
      if (Test-UacDeclined $_.Exception.Message) { Set-UacDeclined $tool; Assert-UacNotDeclined $tool }
      throw
    }
  }
  try {
    return (Start-Process $FilePath -ArgumentList $Arguments -PassThru)
  } catch {
    if (-not (Test-ElevationRequired $_)) { throw }
    # Error 740: the installer asked for elevation. It is started again through the permission prompt.
    Assert-UacNotDeclined $tool
    Write-ElevationNote (Split-Path -Leaf $FilePath)
    # An elevated start waits, silent and without a limit, until the permission prompt is answered: every prompt is named.
    Write-Step "${tool}: say Yes to the Windows prompt (UAC), maybe behind this window"
    try {
      return (Start-Process $FilePath -ArgumentList $Arguments -Verb RunAs -PassThru)
    } catch {
      if (Test-UacDeclined $_.Exception.Message) { Set-UacDeclined $tool; Assert-UacNotDeclined $tool }
      throw
    }
  }
}

# True while another installation holds the one Windows Installer mutex (Windows Update, another setup). Best effort: when the mutex
# cannot be looked at, it is not busy.
function Test-WindowsInstallerBusy {
  $mutex = $null
  try {
    if (-not [Threading.Mutex]::TryOpenExisting('Global\_MSIExecute', [Security.AccessControl.MutexRights]::Synchronize, [ref]$mutex)) { return $false }
    $held = $false
    try {
      $free = $mutex.WaitOne(0)
      if ($free) { $mutex.ReleaseMutex() } else { $held = $true }
    } catch [Threading.AbandonedMutexException] { $held = $false }
    return $held
  } catch {
    return $false
  } finally {
    if ($mutex) { $mutex.Dispose() }
  }
}

function Wait-WindowsInstallerIdle {
  $deadline = (Get-Date).AddMinutes(5)
  $said = $false
  while ((Test-WindowsInstallerBusy) -and (Get-Date) -lt $deadline) {
    if (-not $said) { $said = $true; Write-Step 'another installation is running: waiting for Windows Installer (up to 5 min)' }
    Start-Sleep -Seconds 5
  }
}

function Install-Package([string]$File, [string[]]$SilentArgs, [string[]]$Publishers = @(), [bool]$ChecksumVerified = $false) {
  $extension = [IO.Path]::GetExtension($File).ToLowerInvariant()
  $leaf = Split-Path -Leaf $File
  Assert-InstallerSignature $File $Publishers $ChecksumVerified
  Write-Step "installing $leaf silently (a minute or two; a prompt may appear)"
  $installStarted = Get-Date
  # The bytes that were checked are the bytes that run: Assert-InstallerSignature hashed the file before it asked for the signature.
  if (-not $script:CheckedInstallerHash -or (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash -ne $script:CheckedInstallerHash) {
    Clear-PendingDownload
    Remove-Item -LiteralPath $File -Force -ErrorAction SilentlyContinue
    throw "$leaf changed after it was checked; it was deleted and not run"
  }
  # 1618 (ERROR_INSTALL_ALREADY_RUNNING) is the answer of Windows Installer while another installation holds its one mutex (Windows
  # Update, another setup): that is not a failure of this file, so the MSI starts again after 15 s, up to 20 times (5 minutes).
  $startLimit = if ($extension -eq '.msi') { 20 } else { 1 }
  $process = $null
  # Waiting for the mutex BEFORE the first start keeps a window that is not elevated from asking for permission again on every retry.
  if ($extension -eq '.msi') { Wait-WindowsInstallerIdle }
  for ($attempt = 1; $attempt -le $startLimit; $attempt++) {
    if ($extension -eq '.msi') {
      $arguments = @('/i', "`"$File`"") + $SilentArgs
      # A per-machine MSI needs elevation and /qn shows no prompt: a window that is not elevated asks through UAC.
      $process = Start-InstallerProcess 'msiexec.exe' $arguments $true
    } else {
      $process = Start-InstallerProcess $File $SilentArgs
    }
    $sizeNote = ''
    try { $sizeNote = (Format-Size ((Get-Item -LiteralPath $File).Length)) + ' installer' } catch { }
    Wait-InstallerProcess $process "installing $(Split-Path -Leaf $File)" $sizeNote
    if ($script:InstallerTimedOut) {
      throw "$(Split-Path -Leaf $File) did not finish within its time limit of $($script:InstallerHardMinutes) minutes and was stopped; trying the next source"
    }
    if ($extension -eq '.msi' -and $process.ExitCode -eq 1618 -and $attempt -lt $startLimit) {
      Write-Step "another installation is running (1618); trying $leaf again in 15 s"
      Start-Sleep -Seconds 15
      continue
    }
    break
  }
  $script:LastInstallerExit = [long]$process.ExitCode
  # 1602 (the person cancelled the installation) or 1223 (the permission prompt was cancelled): nothing was installed, and no second
  # prompt for the same tool follows in this run.
  if (Test-UacDeclined '' $process.ExitCode) {
    Set-UacDeclined (Get-UacToolName (Split-Path -Leaf $File))
    throw "$leaf was cancelled (exit code $($process.ExitCode)): the permission prompt or the installer was declined, so nothing was changed"
  }
  $installTook = Format-Elapsed (((Get-Date) - $installStarted).TotalSeconds)
  # 1638 (a newer copy is already installed) is the answer of an MSI package and of Microsoft's vc_redist bootstrapper only.
  $newerCopyOk = ($extension -eq '.msi') -or ((Split-Path -Leaf $File) -like 'vc_redist*')
  $exitKind = Get-InstallerExitKind $process.ExitCode
  $accepted = ($exitKind -ne 'fail' -or ($process.ExitCode -eq 1638 -and $newerCopyOk))
  $legend = if ($process.ExitCode -eq 0) { '' } else { ' (3010 and 1641 = done, restart wanted, 1638 = a newer copy is already installed, 1925 and 1603 = needs an administrator)' }
  $installRow = "$(Split-Path -Leaf $File)  installer finished with exit code $($process.ExitCode) after $installTook$legend"
  if ($accepted) { Write-DoneRow $installRow } else { Write-Step $installRow }
  if ($exitKind -eq 'restart') { Set-RestartWanted (Split-Path -Leaf $File) $process.ExitCode }
  if (-not $accepted) {
    # Inno Setup (Git for Windows) answers 2 when the install was cancelled and 5 when a program still holds a file and the close was refused.
    $innoLog = @($SilentArgs | Where-Object { "$_" -like '/LOG=*' } | Select-Object -First 1)
    if ($innoLog -and ($process.ExitCode -eq 2 -or $process.ExitCode -eq 5)) {
      throw "installer exited with code $($process.ExitCode): cancelled or refused: a program still uses Git, close terminals, VS Code, Git Bash and run again (log: $("$($innoLog[0])".Substring(5).Trim([char]34)))"
    }
    throw "installer exited with code $($process.ExitCode)"
  }
  # The installer ran and was accepted: its file has done its job and does not stay in temporary\downloads.
  Remove-Item -LiteralPath $File -Force -ErrorAction SilentlyContinue
}

# winget redraws one progress line with a carriage return and prints spinner frames; read live in a console
# that is a blinking bar, in a pipe it is dozens of lines. This keeps the readable lines (what it found,
# downloads, installs, the result), drops the frames, prints a repeat once, and leaves the exit code in
# $LASTEXITCODE. (Pattern is ASCII: \u2588-\u2591 are the block characters of the bar.)
$script:WingetNoise = '^[\s\-\\|/]*$|[\u2588\u2592\u2593\u2591]|^\s*[\d.]+\s*[KMG]?i?B\s*/\s*[\d.]+\s*[KMG]?i?B\s*$|^\s*\d{1,3}%\s*$|^(No available upgrade found\.|No newer package versions are available from the configured sources\.|This application is licensed to you by its owner\.|Microsoft is not responsible for, nor does it grant any licenses to, third-party packages\.)$'
function Invoke-WingetQuiet([string[]]$WingetArgs, [string]$Label = 'winget') {
  $script:WingetLast = ''
  # On a real console winget runs under the live line (a spinner, the time and the share it reports), so a long
  # "Starting package install..." never looks like a stuck window. Node.js is not there yet on a fresh PC: then, and
  # in a log file, the filter below prints the same lines without it.
  $hostScript = Join-Path $PSScriptRoot 'live-console.cjs'
  $nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($nodeCommand -and (Test-Path -LiteralPath $hostScript)) {
    $before = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    # Redirected output, NO_COLOR and FRIDAY_ACTIVITY=0 get the plain log mode of the same wrapper (--log), which has the same
    # winget limit: a winget that hangs is stopped with its children (exit 124) and never waits for ever.
    # --protect: Ctrl+C lets the running winget finish first (an upgrade of Node.js cut off halfway leaves no Node.js and no npm).
    $logMode = @('--protect')
    if (-not (Test-LiveConsole)) { $logMode = @('--log', '--protect') }
    try {
      & $nodeCommand.Source $hostScript --label $Label --tidy --ok '-1978335189' --limit winget @logMode -- winget.exe @WingetArgs
    } finally { $ErrorActionPreference = $before }
    return
  }
  # Windows PowerShell 5.1 turns a line on stderr into a terminating error under 'Stop'; winget's text is not one.
  # Its readable lines are printed with FRIDAY_VERBOSE=1; otherwise the caller's closing row stands for them, and the
  # last lines are shown only when winget did not finish clean, so a reason is never hidden.
  $verbose = ("$env:FRIDAY_VERBOSE".Trim() -eq '1')
  $readable = New-Object System.Collections.Generic.List[string]
  $before = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  # No Node.js yet (a fresh PC, exactly when winget installs it): winget runs as a process of this window with its output in
  # two temporary files, under the same live row as an installer (a spinner, the name and the time), so the first and slowest
  # step never looks hung; Wait-InstallerProcess stops it with its children after the hard limit (exit 124).
  $process = $null
  $outFile = Join-Path ([IO.Path]::GetTempPath()) ('friday-winget-{0}.out' -f [guid]::NewGuid().ToString('N'))
  $errFile = [IO.Path]::ChangeExtension($outFile, '.err')
  try {
    $quoted = @($WingetArgs | ForEach-Object { if ("$_" -eq '' -or "$_" -match '[\s"]') { '"' + ("$_" -replace '"', '\"') + '"' } else { "$_" } })
    $process = Start-Process -FilePath 'winget.exe' -ArgumentList $quoted -NoNewWindow -PassThru -RedirectStandardOutput $outFile -RedirectStandardError $errFile -ErrorAction Stop
  } catch { $process = $null }
  if ($process) {
    try {
      Wait-InstallerProcess $process $Label '' $(if ($env:TEMP) { Join-Path $env:TEMP 'WinGet' } else { '' })
    } finally { $ErrorActionPreference = $before }
    $code = if ($script:InstallerTimedOut) { 124 } else { [int]$process.ExitCode }
    $global:LASTEXITCODE = $code
    foreach ($file in @($outFile, $errFile)) {
      if (-not (Test-Path -LiteralPath $file)) { continue }
      foreach ($raw in @(Get-Content -LiteralPath $file -ErrorAction SilentlyContinue)) {
        $text = ("$raw" -replace '\x1b\[[0-9;?]*[A-Za-z]', '').Trim()
        if ($text -and ($text -notmatch $script:WingetNoise) -and ($text -ne $script:WingetLast)) {
          if ($verbose) { Write-Host $text }
          $readable.Add($text)
          $script:WingetLast = $text
        }
      }
      Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
    }
  } else {
    # No Node.js yet (a fresh PC): a background watchdog stops a winget of this window that runs past the hard limit of
    # a vendor installer, so the next source runs instead of a wait without end. It answers 'killed' when it had to act.
    $guard = $null
    try {
      $guard = Start-Job -ArgumentList (60 * $script:InstallerHardMinutes), $PID -ScriptBlock {
        param($seconds, $parent)
        Start-Sleep -Seconds $seconds
        foreach ($w in @(Get-CimInstance Win32_Process -Filter "Name='winget.exe' AND ParentProcessId=$parent" -ErrorAction SilentlyContinue)) {
          & taskkill.exe /PID $w.ProcessId /T /F 2>&1 | Out-Null
          'killed'
        }
      }
    } catch { $guard = $null }
    try {
      & winget @WingetArgs 2>&1 | ForEach-Object {
        $text = ("$_" -replace '\x1b\[[0-9;?]*[A-Za-z]', '').Trim()
        if ($text -and ($text -notmatch $script:WingetNoise) -and ($text -ne $script:WingetLast)) {
          if ($verbose) { Write-Host $text }
          $readable.Add($text)
          $script:WingetLast = $text
        }
      }
    } finally { $ErrorActionPreference = $before }
    $code = $LASTEXITCODE
    if ($guard) {
      $acted = @(Receive-Job $guard -ErrorAction SilentlyContinue) -contains 'killed'
      Stop-Job $guard -ErrorAction SilentlyContinue
      Remove-Job $guard -Force -ErrorAction SilentlyContinue
      if ($acted) { $global:LASTEXITCODE = 124; $code = 124 }
    }
  }
  if (-not $verbose -and $code -ne 0 -and $code -ne -1978335189 -and $code -ne -1978335212) {
    foreach ($row in @($readable | Select-Object -Last 8)) { Write-Host $row }
  }
}

# winget is missing, or the App Installer package is not registered for this user (config\agent-toolkit.json, wingetRepair):
# the package is registered again (Add-AppxPackage -RegisterByFamilyName), the winget source is updated, and winget is looked
# for again. Tried once per run; when it still answers nothing, every caller goes on to the vendor download.
$script:WingetRepairTried = $false
function Repair-Winget {
  if ($script:WingetRepairTried) { return [bool](Get-Command winget.exe -ErrorAction SilentlyContinue) }
  $script:WingetRepairTried = $true
  Write-Step 'winget not found: registering the App Installer package for this user'
  try {
    Add-AppxPackage -RegisterByFamilyName -MainPackage 'Microsoft.DesktopAppInstaller_8wekyb3d8bbwe' -ErrorAction Stop
  } catch {
    Write-MethodFailure 'winget repair (App Installer)' $_.Exception.Message
  }
  Refresh-Path
  if (-not (Get-Command winget.exe -ErrorAction SilentlyContinue)) {
    Write-Step 'winget is still not available: the vendor downloads are used'
    return $false
  }
  try { Invoke-WingetQuiet @('source', 'update', '--disable-interactivity') 'winget source update' } catch { }
  Write-Step 'winget is available again'
  return $true
}

function Install-WingetPackage([string]$PackageId, [string]$Version = '', [string]$Architecture = '') {
  # The extra installer switches FRIDAY wants for this id ($script:WingetCustomArgs; Tesseract: its Hindi data).
  $custom = if ($script:WingetCustomArgs -is [hashtable] -and $script:WingetCustomArgs.ContainsKey($PackageId)) { "$($script:WingetCustomArgs[$PackageId])" } else { '' }
  if (-not (Get-Command winget.exe -ErrorAction SilentlyContinue)) {
    if (-not (Repair-Winget)) { throw 'winget (App Installer) is not available on this PC' }
  }
  Assert-UacNotDeclined (Get-UacToolName $PackageId)
  Write-Step "winget install $PackageId"
  Write-ElevationNote 'A winget installer'
  $wingetStarted = Get-Date
  $installArgs = @('install', '--id', $PackageId, '--exact', '--source', 'winget', '--silent', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity')
  # A version the caller chose (the newest of the line the app is built on) is asked for by number, never "whatever is newest".
  if ($Version -match '^\d+(\.\d+)+$') { $installArgs += @('--version', $Version) }
  # A build the caller needs (Python: x64, the build python-fit judges) is asked for by name: without it winget picks the
  # native ARM64 installer on Windows on ARM.
  if ($Architecture -match '^(x64|x86|arm64)$') { $installArgs += @('--architecture', $Architecture) }
  if ($custom) { $installArgs += @('--custom', $custom) }
  Invoke-WingetQuiet $installArgs "winget install $PackageId"
  $code = $LASTEXITCODE
  # Beside an installed ARM64 or 32-bit Python, winget may count the series as installed and add no x64 build: that answer
  # is a method failure, so the next official method runs (Step 2 checks the x64 build itself, never py -3).
  if ($script:PythonX64Wanted -and $PackageId -like 'Python.Python.*' -and ($code -eq -1978335189 -or $code -eq -1978335135)) {
    throw "winget counts $PackageId as installed (another build); no x64 build was added (exit code $code)"
  }
  $exitKind = Get-InstallerExitKind $code
  if (Test-UacDeclined '' $code) {
    Set-UacDeclined (Get-UacToolName $PackageId)
    Assert-UacNotDeclined (Get-UacToolName $PackageId)
  }
  # An update (Ensure-Tool asked for a newer version than the installed one): 0x8A15002B (no applicable update) and 0x8A150061
  # (already installed) both say winget has nothing newer. That is no install result: the next official method runs at once.
  if ($script:ToolMustImprove -and ($code -eq -1978335189 -or $code -eq -1978335135)) {
    # Remembered for this run: no later method or step asks winget about this id again.
    if ($script:WingetNothingNewer -is [hashtable]) { $script:WingetNothingNewer[$PackageId] = "exit code $code" }
    throw "winget has nothing newer for $PackageId (exit code $code)"
  }
  $wingetRow = "winget finished for $PackageId with exit code $code after $(Format-Elapsed (((Get-Date) - $wingetStarted).TotalSeconds))"
  if ($code -eq 0) { Write-DoneRow "$wingetRow (installed)" }
  elseif ($code -eq -1978335189 -or $code -eq -1978335135) { Write-DoneRow "$wingetRow (already installed)" }
  elseif ($exitKind -eq 'restart') { Write-DoneRow "$wingetRow (installed, Windows restart wanted)" }
  else { Write-Step $wingetRow }
  # 0 = installed, -1978335189 (0x8A15002B) = already installed, no newer version.
  # -1978335212 (0x8A150014) means winget has no package with this ID: that is a failure, so the next method runs.
  if ($code -eq -1978335212) {
    throw "winget does not know the package '$PackageId' (exit code $code)"
  }
  # 124 is the answer of scripts\live-console.cjs when winget made no progress (or ran past its limit) and was stopped with its
  # children: that is "try the next source", a method failure and never a hard stop.
  if ($code -eq 124) {
    throw "winget made no progress for $PackageId and was stopped (limit reached); trying the next source"
  }
  # 3010, 1641, 0x8A150109 and 0x8A15010B: installed, Windows must restart to finish; 0x8A150061: already installed. None of
  # them is a failure: the PATH is read again and the restart is named in the closing block.
  if ($exitKind -eq 'restart') {
    Set-RestartWanted $PackageId $code
    Refresh-Path
  }
  if ($exitKind -eq 'fail') {
    throw "winget exit code $code"
  }
}

# ---------------------------------------------------------------- direct downloads
# nodejs.org publishes SHASUMS256.txt beside every release. The MSI is checked against it; a file that does not
# match is deleted and the method fails (the next method runs). It returns $true when the file matched the list; when
# the list cannot be read or has no line for the file it returns $false, and Install-Package then needs a Valid
# signature from the OpenJS Foundation (fail closed).
function Assert-NodeChecksum([string]$Version, [string]$File) {
  $name = Split-Path -Leaf $File
  try {
    $text = (Invoke-WebRequest -Uri "https://nodejs.org/dist/$Version/SHASUMS256.txt" -UseBasicParsing -TimeoutSec 60).Content
    if ($text -is [byte[]]) { $text = [Text.Encoding]::ASCII.GetString($text) }
  } catch {
    $why = $_.Exception.Message
    Write-Step "Node.js checksum list unreadable: $why; the signature must be valid"
    return $false
  }
  $match = [regex]::Match("$text", "(?im)^([0-9a-f]{64})\s+\*?$([regex]::Escape($name))\s*$")
  if (-not $match.Success) { return $false }
  $actual = (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actual -ne $match.Groups[1].Value.ToLowerInvariant()) {
    Clear-PendingDownload
    Remove-Item -LiteralPath $File -Force -ErrorAction SilentlyContinue
    throw "SHA-256 mismatch for $name (file deleted)"
  }
  Write-DownloadRow 'sha256'
  return $true
}

# The mirrors of one pack, turned into the URL of another file of the same release: the file name replaces the last segment
# and, when a release folder is given, the one before it. -AtBase drops the release folder (a file that sits beside the
# release folders, such as the Node.js index.json). The manifest names the pack's source row (sourceRow) and the row in
# config\tool-sources lists the mirror templates (download.mirrors); only https addresses on a host of
# config\download-hosts.json count, and every file still passes the same signature or checksum gate after the download.
function Get-MirrorUrls([string]$PackId, [string]$FileName, [string]$ReleaseFolder = '', [switch]$AtBase) {
  $manifestFile = Join-Path $Root 'config\toolchain-manifest.json'
  $hostsFile = Join-Path $Root 'config\download-hosts.json'
  $sourceDir = Join-Path $Root 'config\tool-sources'
  if (-not (Test-Path -LiteralPath $manifestFile) -or -not (Test-Path -LiteralPath $hostsFile) -or -not (Test-Path -LiteralPath $sourceDir)) { return @() }
  $templates = @()
  $allowed = @()
  try {
    $manifest = Get-Content -LiteralPath $manifestFile -Raw | ConvertFrom-Json
    $allowed = @((Get-Content -LiteralPath $hostsFile -Raw | ConvertFrom-Json).hosts | ForEach-Object { "$_".ToLowerInvariant() })
    $pack = $manifest.packs | Where-Object { $_.id -eq $PackId } | Select-Object -First 1
    if (-not $pack -or -not $pack.sourceRow) { return @() }
    foreach ($file in (Get-ChildItem -LiteralPath $sourceDir -Filter '*.json' -File)) {
      $rows = (Get-Content -LiteralPath $file.FullName -Raw | ConvertFrom-Json).rows
      $row = if ($rows) { $rows.PSObject.Properties | Where-Object { $_.Name -eq "$($pack.sourceRow)" } | Select-Object -First 1 } else { $null }
      if ($row -and $row.Value.download -and $row.Value.download.mirrors) { $templates = @($row.Value.download.mirrors); break }
    }
  } catch {
    return @()
  }
  $urls = New-Object System.Collections.Generic.List[string]
  foreach ($mirror in $templates) {
    $text = "$mirror"
    if ($text -notmatch '^https://([^/]+)/') { continue }
    if ($allowed -notcontains $Matches[1].ToLowerInvariant()) { continue }
    $folder = $text.Substring(0, $text.LastIndexOf('/'))
    if ($AtBase -or $ReleaseFolder) {
      $folder = $folder.Substring(0, $folder.LastIndexOf('/'))
      if ($ReleaseFolder -and -not $AtBase) { $folder = "$folder/$ReleaseFolder" }
    }
    $urls.Add("$folder/$FileName")
  }
  return $urls.ToArray()
}

# nodejs.org's version list and python.org's Windows index are read once per run: the later reader reuses the answer.
$script:NodeIndexCache = $null
$script:PythonIndexCache = $null
function Get-NodeIndex([int]$TimeoutSec = 60) {
  if ($script:NodeIndexCache) { return $script:NodeIndexCache }
  $script:NodeIndexCache = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json' -UseBasicParsing -TimeoutSec $TimeoutSec
  return $script:NodeIndexCache
}

# The newest LTS release of the line the versions file names (nodeLine), as 26.14.0, or '' when nodejs.org cannot be read. Both
# install methods use it, so winget and the direct MSI never install different majors.
function Get-NodeTargetVersion {
  try {
    $index = Get-NodeIndex 30
    $line = "$($Versions.nodeLine)".Trim()
    $release = $index | Where-Object { $_.lts -and (-not $line -or "$($_.version)".StartsWith("v$line.")) } | Select-Object -First 1
    if ($release -and "$($release.version)" -match '^v(\d+\.\d+\.\d+)$') { return $Matches[1] }
  } catch { }
  return ''
}

function Install-NodeWinget {
  $target = Get-NodeTargetVersion
  # winget alone would take the newest LTS of any line; without the line's version the next method (nodejs.org) runs.
  if (-not $target) { throw 'the newest Node.js of the line this app is built on could not be read, so winget is not asked for an unversioned LTS' }
  Install-WingetPackage 'OpenJS.NodeJS.LTS' $target
  Refresh-Path
  $now = Get-Version 'node.exe' @('--version')
  $line = "$($Versions.nodeLine)".Trim()
  if ($now -and $line -and -not $now.StartsWith("$line.")) { throw "winget left Node.js $now, outside the Node.js $line line this app is built on" }
}

function Install-NodeDirect {
  $index = $null
  try {
    $index = Get-NodeIndex 60
  } catch {
    # The version list is read from nodejs.org only: a mirror's list is never trusted to name the installer, so when
    # nodejs.org cannot be read the floor of the versions file is installed (a versioned address, the same file checks).
    try {
      $listing = Invoke-OfficialDownload 'https://nodejs.org/dist/index.json' 'node-dist-index.json'
      $index = Get-Content -LiteralPath $listing -Raw | ConvertFrom-Json
      $script:NodeIndexCache = $index
    } catch {
      $why = $_.Exception.Message
      $floor = $Versions.nodeMinimum
      Write-Step "Node.js list unreadable: $why; installing v$floor"
      Write-Notice "Node.js v$floor (the supported floor) is installed because the newest-release list of nodejs.org could not be read." 'Run npm run setup again online to update it to the newest LTS.' 'runtime:node-floor' 'Node.js floor'
      Install-NodeFloor
      return
    }
  }
  # The newest LTS release of the line the versions file names (nodeLine): the app stays on the line it is built on.
  $line = "$($Versions.nodeLine)".Trim()
  $release = $index | Where-Object { $_.lts -and (-not $line -or "$($_.version)".StartsWith("v$line.")) } | Select-Object -First 1
  if (-not $release) { throw "nodejs.org did not publish an LTS release on the Node.js $line line" }
  $version = "$($release.version)"
  # The version becomes part of a URL and a file name: only vMAJOR.MINOR.PATCH, and never below the supported minimum.
  if ($version -notmatch '^v\d+\.\d+\.\d+$' -or ([version]$version.Substring(1)) -lt ([version]$Versions.nodeMinimum)) {
    throw "the Node.js version list named an unusable release '$($version -replace '[^\x20-\x7e]', '?')' (needs vMAJOR.MINOR.PATCH, at least $($Versions.nodeMinimum))"
  }
  $arch = if ([Environment]::Is64BitOperatingSystem) { 'x64' } else { 'x86' }
  $file = Invoke-OfficialDownload "https://nodejs.org/dist/$version/node-$version-$arch.msi" "node-$version-$arch.msi" (Get-MirrorUrls 'node-win' "node-$version-$arch.msi" $version)
  $verified = Assert-NodeChecksum $version $file
  Install-Package $file @('/qn', '/norestart') @('OpenJS Foundation') $verified
}

function Install-NodeFloor {
  $version = $Versions.nodeMinimum
  $arch = if ([Environment]::Is64BitOperatingSystem) { 'x64' } else { 'x86' }
  $file = Invoke-OfficialDownload "https://nodejs.org/dist/v$version/node-v$version-$arch.msi" "node-v$version-$arch.msi" (Get-MirrorUrls 'node-win' "node-v$version-$arch.msi" "v$version")
  $verified = Assert-NodeChecksum "v$version" $file
  Install-Package $file @('/qn', '/norestart') @('OpenJS Foundation') $verified
}

# The newest Python series every kernel package installs on, from scripts\python-fit.cjs (it reads PyPI). Empty when node.exe
# is not on PATH yet or the answer cannot be read: Get-PythonSeries then cuts at pythonFallback of the versions file.
function Get-PythonFitSeries {
  try {
    $script = Join-Path $Root 'scripts\python-fit.cjs'
    if (-not (Test-Path -LiteralPath $script) -or -not (Get-Command node.exe -ErrorAction SilentlyContinue)) { return '' }
    $answer = (& node.exe $script '--json' 2>$null | Out-String) | ConvertFrom-Json
    if ("$($answer.minor)" -match '^3\.\d+$') { return "$($answer.minor)" }
  } catch { }
  return ''
}

# The Python series setup installs, newest first: pythonPrefer of the versions file (the candidates) up to the series
# python-fit chose, or up to pythonFallback when there is no answer. No series is refused by a typed list. A versions
# file without them keeps the older order: the proven series, then 3.13 and 3.12.
function Get-PythonSeries {
  $prefer = @($Versions.pythonPrefer | Where-Object { $_ } | ForEach-Object { "$_" })
  if ($prefer.Count -eq 0) { $prefer = @("$($Versions.pythonWheelProven)", '3.13', '3.12') | Where-Object { $_ } | Select-Object -Unique }
  $chosen = Get-PythonFitSeries
  if (-not $chosen) { $chosen = "$($Versions.pythonFallback)" }
  if ($chosen -notmatch '^3\.\d+$') { return @($prefer) }
  return @($prefer | Where-Object { [version]"$_.0" -le [version]"$chosen.0" })
}

# The version and platform (sysconfig.get_platform(): win-amd64, win-arm64, win32) of one Python, as @{ Version; Platform },
# or $null when it does not answer. Only the x64 build (win-amd64, WINDOWS_PYTHON_PLATFORM of scripts\python-runtime.cjs)
# is used on Windows: setup-python passes any other build over, so Step 2 judges Python the same way.
function Get-PythonBuild([string]$Exe, [string[]]$Prefix = @()) {
  try {
    $text = (& $Exe @Prefix '-c' "import sys,sysconfig;print('.'.join(map(str,sys.version_info[:3])));print(sysconfig.get_platform())" 2>$null | Out-String)
    if ($LASTEXITCODE -ne 0) { return $null }
    $lines = @($text -split "`r?`n" | ForEach-Object { $_.Trim() } | Where-Object { $_ })
    if ($lines.Count -lt 2 -or $lines[0] -notmatch '^\d+\.\d+\.\d+$') { return $null }
    return @{ Version = "$($lines[0])"; Platform = "$($lines[1])".ToLowerInvariant() }
  } catch { return $null }
}

# The name of a build in the words of skippedPythonLine (scripts\python-runtime.cjs): ARM64, 32-bit, ARM32.
function Get-PythonBuildLabel([string]$Platform) {
  switch ("$Platform".ToLowerInvariant()) {
    'win32' { return '32-bit' }
    'win-arm64' { return 'ARM64' }
    'win-arm32' { return 'ARM32' }
    '' { return 'unknown' }
    default { return "$Platform" }
  }
}

# The series Step 2 allows (Get-PythonSeries), set before the x64 search: an x64 Python of one of them is preferred.
$script:PythonX64Series = @()
# True while Step 2 installs the x64 build beside another one (Install-WingetPackage reads it).
$script:PythonX64Wanted = $false

# The path of the newest x64 (win-amd64) Python of a supported version that this PC has, or ''. It reads what py.exe
# lists (--list-paths) and the official per-user and machine-wide folders, as setup-python's discoverPython does, and
# asks each interpreter its own platform: a name or a folder never decides. Detection only; nothing is installed.
function Find-PythonX64 {
  $paths = New-Object System.Collections.Generic.List[string]
  $listed = ''
  try {
    if (Get-Command py.exe -ErrorAction SilentlyContinue) { $listed = (& py.exe --list-paths 2>$null | Out-String) }
  } catch { $listed = '' }
  foreach ($line in ($listed -split "`r?`n")) {
    # The newer launcher marks the default before the path (-V:3.13 *), an older one after it (-3.12-64  C:\...\python.exe *).
    $hit = [regex]::Match($line, '([A-Za-z]:\\.+\\pythonw?\.exe)\s*\*?\s*$', 'IgnoreCase')
    if ($hit.Success -and -not $paths.Contains($hit.Groups[1].Value)) { $paths.Add($hit.Groups[1].Value) }
  }
  $folders = @()
  if ($env:LOCALAPPDATA) { $folders += (Join-Path $env:LOCALAPPDATA 'Programs\Python') }
  if ($env:ProgramFiles) { $folders += $env:ProgramFiles }
  foreach ($folder in $folders) {
    try {
      foreach ($dir in @(Get-ChildItem -LiteralPath $folder -Directory -Filter 'Python3*' -ErrorAction SilentlyContinue)) {
        $exe = Join-Path $dir.FullName 'python.exe'
        if ((Test-Path -LiteralPath $exe) -and -not $paths.Contains($exe)) { $paths.Add($exe) }
      }
    } catch { }
  }
  $best = $null
  $bestAllowed = $false
  foreach ($exe in $paths) {
    if (-not (Test-Path -LiteralPath $exe)) { continue }
    $build = Get-PythonBuild $exe
    if (-not $build -or $build.Platform -ne 'win-amd64') { continue }
    if (-not (Test-SupportedVersion $build.Version $Versions.pythonMinimum)) { continue }
    $series = (@($build.Version.Split('.'))[0..1] -join '.')
    $allowed = (@($script:PythonX64Series).Count -eq 0) -or (@($script:PythonX64Series) -contains $series)
    # An allowed series wins over a newer one outside the list; among equals the newer version wins.
    if (-not $best -or ($allowed -and -not $bestAllowed) -or ($allowed -eq $bestAllowed -and (Compare-ToolVersion $build.Version $best.Version) -gt 0)) {
      $best = @{ Exe = $exe; Version = $build.Version }
      $bestAllowed = $allowed
    }
  }
  if ($best) { return "$($best.Exe)" }
  return ''
}

# Answers like 'py.exe -3' for the x64 build only: the arguments (a leading -3 is dropped) go to the x64 Python that
# Find-PythonX64 names. With none it prints nothing and sets exit code 1, so Ensure-Tool reads "not found" and installs it.
# The arguments are flattened first: Get-ToolPath hands them over as one array (& $Command @('-3', ...)), not splatted.
function Invoke-PythonX64 {
  $rest = @($args | ForEach-Object { $_ } | Where-Object { "$_" -ne '-3' })
  $exe = Find-PythonX64
  if (-not $exe) { $global:LASTEXITCODE = 1; return }
  & $exe @rest
}

function Install-PythonDirect {
  # An update of the installed series (Ensure-Tool sets ToolUpdateSeries) asks python.org for that series only.
  $series = if ($script:ToolUpdateSeries) { @($script:ToolUpdateSeries) } else { @(Get-PythonSeries) }
  $candidates = @()
  $listRead = $false
  $tried = 0
  try {
    # python.org's own Windows index lists every final release: the newest few of each wanted series are tried, newest first.
    if (-not $script:PythonIndexCache) {
      $script:PythonIndexCache = Invoke-RestMethod -Uri 'https://www.python.org/ftp/python/index-windows.json' -UseBasicParsing -TimeoutSec 60
    }
    $index = $script:PythonIndexCache
    $listRead = $true
    $found = @($index.versions |
      Where-Object { "$($_.company)" -eq 'PythonCore' -and "$($_.id)" -like '*-64' -and "$($_.'sort-version')" -match '^\d+\.\d+\.\d+$' } |
      ForEach-Object { "$($_.'sort-version')" } |
      Where-Object { [version]$_ -ge [version]$Versions.pythonMinimum } |
      Sort-Object { [version]$_ } -Descending |
      Select-Object -Unique)
    foreach ($wanted in $series) {
      $candidates += @($found | Where-Object { (@($_.Split('.'))[0..1] -join '.') -eq $wanted } | Select-Object -First 3)
    }
  } catch {
    Write-MethodFailure 'python.org Windows index' $_.Exception.Message
  }
  foreach ($candidate in $candidates) {
    $url = "https://www.python.org/ftp/python/$candidate/python-$candidate-amd64.exe"
    $tried++
    try {
      $file = Invoke-OfficialDownload $url "python-$candidate-amd64.exe" (Get-MirrorUrls 'python-embed' "python-$candidate-amd64.exe" $candidate)
    } catch { continue }
    Install-Package $file @('/quiet', 'InstallAllUsers=0', 'PrependPath=1', 'Include_pip=1', 'Include_test=0') @('Python Software Foundation')
    return
  }
  # The supported floor is an install of a missing Python, never a way to update an installed series.
  if ($script:ToolUpdateSeries) {
    throw "python.org has no newer $($script:ToolUpdateSeries) release that could be installed ($(if ($listRead) { "$tried downloads failed" } else { 'its release list could not be read' }))"
  }
  $floor = $Versions.pythonMinimum
  $reason = if (-not $listRead) { 'the newest-release list of python.org could not be read' }
    elseif ($tried -eq 0) { 'the newest-release list of python.org named no usable release' }
    else { "every download of the $tried newest releases failed" }
  $url = "https://www.python.org/ftp/python/$floor/python-$floor-amd64.exe"
  $file = Invoke-OfficialDownload $url "python-$floor-amd64.exe" (Get-MirrorUrls 'python-embed' "python-$floor-amd64.exe" $floor)
  Install-Package $file @('/quiet', 'InstallAllUsers=0', 'PrependPath=1', 'Include_pip=1', 'Include_test=0') @('Python Software Foundation')
  # Recorded only now that the floor really installed (a throw above leaves no notice that says it was).
  Write-Notice "Python $floor (the supported floor) is installed because $reason." 'Run npm run setup again online to update it.' 'runtime:python-floor' 'Python floor'
}

# The unauthenticated GitHub API allows 60 requests an hour per address, which a shared office network can spend. FRIDAY reads
# no token and no login: the API is asked once, and when it refuses (403 or 429, the limit) or does not answer, the release is
# read at once from the github.com pages, in the shape of the API's answer. A refusal is remembered for the run, so no later
# lookup asks the API again, and nothing waits.

# The value of one response header, from either PowerShell edition (5.1 keeps a WebHeaderCollection, 7 an HttpResponseHeaders).
function Get-ResponseHeader($Response, [string]$Name) {
  try {
    $headers = $Response.Headers
    if ($headers -is [System.Net.WebHeaderCollection]) { return "$($headers[$Name])" }
    $values = $null
    if ($headers.TryGetValues($Name, [ref]$values)) { return "$(@($values)[0])" }
  } catch { }
  return ''
}

$script:GitHubApiLimited = $false
# Set by Ensure-Tool while its methods run an update of an installed copy: ToolMustImprove = only a newer version counts,
# ToolUpdateSeries = the series (3.14) of that copy, the only series a Python update may use.
$script:ToolMustImprove = $false
$script:ToolUpdateSeries = ''
# The version of the copy an update starts from (set with ToolMustImprove): a release that is not newer than it is never downloaded.
$script:ToolInstalledVersion = ''
# Set when GitHub did not answer (a timeout, a closed connection, DNS): until then every lookup fails at once instead of waiting again.
$script:GitHubDownUntil = [datetime]::MinValue
$script:InstallerToolsOpen = $false

# True for a failure that says only "the network did not answer" (never a 403, 429 or 404, never an installer or signature failure).
function Test-NetworkReason([string]$Message) {
  if (-not $Message) { return $false }
  # A refusal of the installer itself (signature, publisher, hash) is never a network failure, whatever words it carries.
  if ($Message -match 'installer was not run|signature|publisher|SHA-256|hash|was deleted and not run|exited with code') { return $false }
  if ($Message -match 'GitHub did not answer a moment ago') { return $true }
  if ($Message -match '\b(403|404|429)\b|HTTP (403|404|429)|rate limit|API limit') { return $false }
  return [bool]($Message -match 'timed out|timeout|connection was closed|connection.{0,20}forcibly closed|underlying connection|ECONNRESET|could not be resolved|name resolution|No such host is known|unable to connect|Unable to connect')
}

# An update downloads nothing when the newest stable release is not newer than the copy that is installed.
function Assert-ReleaseNewer([string]$ReleaseVersion) {
  if (-not $script:ToolMustImprove -or -not $script:ToolInstalledVersion -or -not $ReleaseVersion) { return }
  $order = Compare-ToolVersion $ReleaseVersion $script:ToolInstalledVersion
  if ($null -ne $order -and $order -le 0) {
    throw "the newest stable release $ReleaseVersion is not newer than the installed $($script:ToolInstalledVersion); nothing to download"
  }
}

# The newest release of a public repository read from github.com instead of the API: the 'latest' redirect names the tag, and
# the release's file list (expanded_assets, up to 4 pages) names each file and, where the page shows it, its SHA-256. The
# answer has the fields the callers read: tag_name and assets[] with name, browser_download_url and digest.
function Get-GitHubLatestReleaseFromPages([string]$Repository) {
  $headers = @{ 'User-Agent' = 'FRIDAY-Setup' }
  $latest = Invoke-WebRequest -Uri "https://github.com/$Repository/releases/latest" -UseBasicParsing -TimeoutSec 60 -Headers $headers
  $final = ''
  try { $final = "$($latest.BaseResponse.ResponseUri.AbsoluteUri)" } catch { }
  if (-not $final) { try { $final = "$($latest.BaseResponse.RequestMessage.RequestUri.AbsoluteUri)" } catch { } }
  $named = [regex]::Match($final, '/releases/tag/([^/?#]+)')
  if (-not $named.Success) { throw "github.com names no latest release for $Repository" }
  $tag = [uri]::UnescapeDataString($named.Groups[1].Value)
  if ($tag -notmatch '^[A-Za-z0-9._+-]+$') { throw "github.com names an unusable release tag for $Repository" }
  $assets = @()
  $known = @{}
  $own = "/$Repository/releases/download/".ToLowerInvariant()
  foreach ($number in 1..4) {
    $url = "https://github.com/$Repository/releases/expanded_assets/$([uri]::EscapeDataString($tag))"
    if ($number -gt 1) { $url += "?page=$number" }
    $html = "$((Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 60 -Headers $headers).Content)"
    foreach ($block in @($html -split '(?i)<li\b' | Select-Object -Skip 1)) {
      $link = [regex]::Match($block, '(?i)href="([^"]*/releases/download/[^"]+)"')
      if (-not $link.Success) { continue }
      $path = ($link.Groups[1].Value -replace '&amp;', '&') -replace '^https://github\.com', ''
      if (-not $path.ToLowerInvariant().StartsWith($own)) { continue }
      $parts = @($path.Substring($own.Length).Split('/'))
      if ($parts.Count -ne 2 -or -not $parts[1]) { continue }
      if ([uri]::UnescapeDataString($parts[0]) -ne $tag) { continue }
      $name = [uri]::UnescapeDataString($parts[1])
      if ($known.ContainsKey($name)) { continue }
      $known[$name] = $true
      $digest = [regex]::Match($block, '(?i)sha256:[0-9a-f]{64}').Value
      $assets += [pscustomobject]@{ name = $name; browser_download_url = "https://github.com/$Repository/releases/download/$($parts[0])/$($parts[1])"; digest = $digest }
    }
    if ($html -notmatch ('(?i)expanded_assets/[^"]*[?&]page=' + ($number + 1))) { break }
  }
  if (-not $assets.Count) { throw "github.com lists no files for release $tag of $Repository" }
  return [pscustomobject]@{ tag_name = $tag; assets = $assets }
}

function Get-GitHubLatestRelease([string]$Repository) {
  if ((Get-Date) -lt $script:GitHubDownUntil) { throw 'GitHub did not answer a moment ago' }
  $failure = $null
  $status = 0
  if (-not $script:GitHubApiLimited) {
    try {
      return Invoke-RestMethod -Uri "https://api.github.com/repos/$Repository/releases/latest" -UseBasicParsing -TimeoutSec 60 -Headers @{ 'User-Agent' = 'FRIDAY-Setup'; 'Accept' = 'application/vnd.github+json' }
    } catch {
      $failure = $_
    }
    try { $status = [int]$failure.Exception.Response.StatusCode } catch { }
    if ($status -eq 403 -or $status -eq 429) { $script:GitHubApiLimited = $true }
  }
  try {
    return Get-GitHubLatestReleaseFromPages $Repository
  } catch {
    $pages = $_
  }
  $why = 'the API limit was reached earlier in this run'
  if ($failure) {
    $why = "$($failure.Exception.Message)"
    if ($status -eq 403 -or $status -eq 429) {
      $resetAt = ''
      $reset = Get-ResponseHeader $failure.Exception.Response 'X-RateLimit-Reset'
      if ($reset -match '^\d+$') { try { $resetAt = ', the limit resets at ' + [DateTimeOffset]::FromUnixTimeSeconds([long]$reset).LocalDateTime.ToString('HH:mm') } catch { } }
      $why = "the API limit was reached (HTTP $status$resetAt)"
    }
  }
  $lookupFailure = "GitHub release lookup for $Repository failed: $why, and github.com answered: $($pages.Exception.Message)"
  # A network-class failure is remembered for two minutes: the next lookup of this run fails at once instead of waiting again.
  if ($status -ne 403 -and $status -ne 429 -and $status -ne 404 -and (Test-NetworkReason $lookupFailure)) { $script:GitHubDownUntil = (Get-Date).AddSeconds(120) }
  throw $lookupFailure
}

# A checksum a vendor publishes at a URL (a '.sha256' sidecar or a checksum page) is read over TLS and compared with
# the file. $true = the file matched; a mismatch deletes the file and throws; $false = nothing usable was published
# (not found, unreadable, no 64-digit value), which Install-Package and the archive paths treat as unverified.
# With $AssetName the URL is a list of several files (hashes.sha256 of PowerShell: UTF-16, one '<hash> *<name>' line each).
function Assert-PublishedChecksum([string]$File, [string]$Url, [string]$Label, [string]$AssetName = '') {
  try {
    $response = Invoke-WebRequest -Uri $Url -UseBasicParsing -TimeoutSec 60 -Headers @{ 'User-Agent' = 'FRIDAY-Setup' }
    # The body is read as bytes where the response keeps them: PowerShell publishes hashes.sha256 as UTF-16 with a
    # byte-order mark, and a text decoder in either PowerShell edition would garble it.
    $bytes = $null
    try { if ($response.RawContentStream) { $bytes = $response.RawContentStream.ToArray() } } catch { $bytes = $null }
    if (-not $bytes -and $response.Content -is [byte[]]) { $bytes = $response.Content }
    if ($bytes) {
      if ($bytes.Length -ge 2 -and $bytes[0] -eq 0xFF -and $bytes[1] -eq 0xFE) { $text = [Text.Encoding]::Unicode.GetString($bytes, 2, $bytes.Length - 2) }
      elseif ($bytes.Length -ge 2 -and $bytes[0] -eq 0xFE -and $bytes[1] -eq 0xFF) { $text = [Text.Encoding]::BigEndianUnicode.GetString($bytes, 2, $bytes.Length - 2) }
      else { $text = [Text.Encoding]::ASCII.GetString($bytes) }
    } else {
      $text = "$($response.Content)"
      if ($text.Length -ge 2 -and [int][char]$text[0] -eq 0xFF -and [int][char]$text[1] -eq 0xFE) {
        # Already decoded as Latin-1: turn the characters back into the bytes they came from.
        $raw = [Text.Encoding]::GetEncoding(28591).GetBytes($text)
        $text = [Text.Encoding]::Unicode.GetString($raw, 2, $raw.Length - 2)
      }
    }
    $text = "$text".TrimStart([char]0xFEFF)
    if ($AssetName) {
      # A list of several files: only the line of this asset counts, never another line.
      $expected = ([regex]::Match($text, '(?im)^\s*([0-9a-f]{64})\s+\*?' + [regex]::Escape($AssetName) + '\s*$')).Groups[1].Value.ToLowerInvariant()
    } else {
      $expected = ([regex]::Match($text, '(?i)\b[0-9a-f]{64}\b')).Value.ToLowerInvariant()
    }
  } catch {
    Write-Step "checksum file for $Label could not be read ($($_.Exception.Message))"
    return $false
  }
  if (-not $expected) { return $false }
  $actual = (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actual -ne $expected) {
    Clear-PendingDownload
    Remove-Item -LiteralPath $File -Force -ErrorAction SilentlyContinue
    throw "SHA-256 mismatch for ${Label}: expected $expected, got $actual (file deleted)"
  }
  Write-DownloadRow 'sha256'
  return $true
}

function Assert-AssetChecksum($Release, $Asset, [string]$File) {
  $sidecar = $Release.assets | Where-Object { $_.name -eq "$($Asset.name).sha256" } | Select-Object -First 1
  if (-not $sidecar) { return $false }
  return (Assert-PublishedChecksum $File $sidecar.browser_download_url $Asset.name)
}

# The GitHub release JSON carries the SHA-256 of each asset ('digest': 'sha256:<64 hex>'). A file that matches it is
# verified whichever road delivered it; a mismatch deletes the file and throws; $false = the release names no digest.
function Assert-AssetDigest($Asset, [string]$File) {
  $expected = Get-AssetSha256 $Asset
  if (-not $expected) { return $false }
  $actual = (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actual -ne $expected) {
    Clear-PendingDownload
    Remove-Item -LiteralPath $File -Force -ErrorAction SilentlyContinue
    throw "SHA-256 mismatch for $($Asset.name) against the digest GitHub lists for the release: expected $expected, got $actual (file deleted)"
  }
  Write-DownloadRow 'sha256'
  return $true
}

# $MirrorTemplate is an optional second road to the same release file (https, with {asset} and optionally {tag}).
# The file from either road goes through the same checks below: the sidecar checksum, the digest GitHub lists, the pin
# and the signature. A file that came from the mirror and matches none of the first three (sidecar, digest, pin) is
# deleted and refused: the signer name alone never lets a mirror's bytes run.
function Install-FromGitHubRelease([string]$Repository, [string]$AssetPattern, [string[]]$SilentArgs, [string[]]$Publishers = @(), [string]$MirrorTemplate = '') {
  $release = Get-GitHubLatestRelease $Repository
  $asset = $release.assets | Where-Object { $_.name -like $AssetPattern } | Select-Object -First 1
  if (-not $asset) { throw "no official asset matching $AssetPattern in $Repository" }
  Assert-ReleaseNewer "$($release.tag_name)"
  $mirrors = @()
  if ($MirrorTemplate -and $MirrorTemplate.StartsWith('https://') -and $MirrorTemplate.Contains('{asset}') -and "$($release.tag_name)" -match '^[A-Za-z0-9._+-]+$' -and $asset.name -match '^[A-Za-z0-9._+-]+$') {
    $mirrors = @($MirrorTemplate.Replace('{tag}', "$($release.tag_name)").Replace('{asset}', "$($asset.name)"))
  }
  $file = Invoke-OfficialDownload $asset.browser_download_url $asset.name $mirrors (Get-AssetSha256 $asset)
  $verified = Assert-AssetChecksum $release $asset $file
  if (-not $verified) { $verified = Assert-AssetDigest $asset $file }
  if (-not $verified -and "$script:LastDownloadSource" -ne "$($asset.browser_download_url)") {
    Clear-PendingDownload
    Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
    throw "$($asset.name) came from a mirror and no sidecar or GitHub digest matched it, so it was deleted and not run"
  }
  Install-Package $file $SilentArgs $Publishers $verified
}

# The pin resolver (electron\pin-resolver.cjs) answers with one JSON line: the newest release of a row of config\tool-sources
# (its versioned address, SHA-256 and size found at run time), and it downloads from an allowed host and checks the digest or
# the vendor's signature. $null when node.exe or the script is missing or the answer cannot be read. $script:PinResolverExit
# holds its exit code (0 ok, 2 nothing to do or it failed); $LASTEXITCODE is put back.
function Invoke-PinResolver([string[]]$CliArgs) {
  $saved = $global:LASTEXITCODE
  $script:PinResolverExit = 2
  try {
    if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) { return $null }
    $cli = Join-Path $Root 'electron\pin-resolver.cjs'
    if (-not (Test-Path -LiteralPath $cli)) { return $null }
    $text = (& node.exe $cli @CliArgs 2>$null | Out-String).Trim()
    $script:PinResolverExit = $LASTEXITCODE
    $json = @($text -split "`r?`n" | Where-Object { $_.TrimStart().StartsWith('{') }) | Select-Object -Last 1
    if (-not $json) { return $null }
    return ($json | ConvertFrom-Json)
  } catch { return $null } finally { $global:LASTEXITCODE = $saved }
}

# The newest answer for one row, or a thrown reason (offline, the vendor unreachable, no usable release).
function Resolve-DataRow([string]$Row) {
  $found = Invoke-PinResolver @('resolve', $Row, '--json')
  if (-not $found -or -not $found.ok -or -not $found.url) {
    $why = if ($found -and $found.reason) { "$($found.reason)" } else { 'the pin resolver could not be run (Node.js missing or no answer)' }
    throw "$Row cannot be resolved: $why"
  }
  return $found
}

# Downloads one row through the resolver into the download folder (its host list, size check and first-seen SHA-256 apply) and
# draws the one closing row; the resolver's answer stays in $script:LastDataDownload for Save-DataRow.
function Receive-DataRow([string]$Row, [string]$FileName, $Found = $null) {
  $file = Join-Path (Get-DownloadFolder) $FileName
  $wanted = if ($Found -and "$($Found.sha256)" -match '^[0-9a-fA-F]{64}$') { "$($Found.sha256)".ToLowerInvariant() } else { '' }
  $started = Get-Date
  # A file of an earlier run whose SHA-256 is the pinned one is the download: nothing is fetched twice (and a slow line is not
  # asked for the same bytes again). Any other file at that name is stale and goes.
  if (Test-Path -LiteralPath $file) {
    $kept = ''
    if ($wanted) { try { $kept = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() } catch { } }
    if ($kept -and $kept -eq $wanted) {
      $size = (Get-Item -LiteralPath $file).Length
      $script:LastDataDownload = [pscustomobject]@{ ok = $true; sha256 = $wanted; digestSource = "$($Found.digestSource)"; signer = '' }
      Write-DoneRow ('{0}  {1} already on this PC, SHA-256 matches {2} - not downloaded again' -f $FileName, (Format-Size $size), $(if ("$($Found.digestSource)") { "the $($Found.digestSource) one" } else { 'the pinned one' }))
      return $file
    }
    Remove-Item -LiteralPath $file -Force
  }
  $got = Invoke-PinResolver @('download', $Row, '--dest', $file)
  $road = ''
  if ((-not $got -or -not $got.ok -or -not (Test-Path -LiteralPath $file)) -and $wanted -and "$($Found.url)" -match '^https://raw\.githubusercontent\.com/([^/]+)/([^/]+)/([0-9a-f]{40})/(.+)$') {
    # The second official road of the same file: the same GitHub repository at the same commit through github.com/<repo>/raw/..., a
    # different edge path than raw.githubusercontent.com. It must deliver exactly the pinned SHA-256 or it is deleted.
    $why = if ($got -and $got.reason) { "$($got.reason)" } else { 'the download did not finish' }
    $second = "https://github.com/$($Matches[1])/$($Matches[2])/raw/$($Matches[3])/$($Matches[4])"
    Write-Step "second road for ${FileName}: github.com raw, same commit"
    try {
      [void](Invoke-OfficialDownload $second $FileName @() $wanted)
      $actual = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
      if ($actual -ne $wanted) {
        Clear-PendingDownload
        Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
        throw "SHA-256 mismatch for $FileName from github.com (file deleted)"
      }
      Write-DownloadRow 'sha256'
      $got = [pscustomobject]@{ ok = $true; sha256 = $wanted; digestSource = "$($Found.digestSource)"; signer = '' }
      $road = 'github.com raw'
    } catch {
      Write-MethodFailure "$Row second road" $_.Exception.Message
      Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
    }
  }
  if (-not $got -or -not $got.ok -or -not (Test-Path -LiteralPath $file)) {
    $why = if ($got -and $got.reason) { "$($got.reason)" } else { 'the download did not finish' }
    throw "$Row could not be downloaded: $why"
  }
  $size = (Get-Item -LiteralPath $file).Length
  $script:DownloadedBytes += [long]$size
  $script:LastDataDownload = $got
  $via = if ($road) { " via $road" } else { '' }
  Write-DoneRow ('{0}  {1} in {2}  {3} ok{4}' -f $FileName, (Format-Size $size), (Format-Elapsed (((Get-Date) - $started).TotalSeconds)), "$($got.digestSource)", $via)
  return $file
}

# What was installed is written down (version, SHA-256, where) so the next run reuses it and an update can be undone. $Target
# is the file whose bytes the SHA-256 is of (the downloaded installer, or the data file copied as it came): the resolver
# refuses a hash that is not the hash of the file at --path.
function Save-DataRow([string]$Row, $Found, [string]$Target) {
  $got = $script:LastDataDownload
  [void](Invoke-PinResolver @('record', $Row, '--version', "$($Found.version)", '--sha256', "$($got.sha256)", '--path', $Target, '--url', "$($Found.url)", '--digest-source', "$($got.digestSource)", '--signer', "$($got.signer)"))
}

# The UB-Mannheim Tesseract installer, found at run time (row "Tesseract OCR": the newest release, its versioned address and the
# signature rule). The resolver downloads it from an allowed host and checks the Authenticode signature and the publisher;
# Install-Package checks the signature once more before the file runs. The version is recorded after the install.
function Install-ResolvedTesseract {
  $found = Resolve-DataRow 'Tesseract OCR'
  Assert-ReleaseNewer "$($found.version)"
  $name = Split-Path -Leaf ([uri]"$($found.url)").AbsolutePath
  if (-not $name -or $name -match '[\\/:]' -or $name -match '\.\.') { throw "refusing to download to the file name '$($name -replace '[^\x20-\x7e]', '?')'" }
  $file = Receive-DataRow 'Tesseract OCR' $name $found
  Install-Package $file @('/S', $script:TesseractLanguagesArg) @($script:PublisherMannheim)
  # The record checks that the SHA-256 is the hash of the file at --path: the installer file and its own hash go together
  # (the installed tesseract.exe is another file with another hash).
  Save-DataRow 'Tesseract OCR' $found $file
}

# FFmpeg ships as a ZIP, not an installer: it is unpacked into a per-user folder (no administrator rights,
# nothing system-wide changes) and that folder's bin is added to this session and to the user PATH.
function Install-FfmpegArchive {
  $release = Get-GitHubLatestRelease 'GyanD/codexffmpeg'
  $asset = $release.assets | Where-Object { $_.name -like 'ffmpeg-*-essentials_build.zip' } | Select-Object -First 1
  if (-not $asset) { throw 'no official FFmpeg essentials archive in GyanD/codexffmpeg' }
  $file = Invoke-OfficialDownload $asset.browser_download_url $asset.name @("https://www.gyan.dev/ffmpeg/builds/packages/$($asset.name)") (Get-AssetSha256 $asset)
  # A ZIP carries no Authenticode signature: it is unpacked only when a published SHA-256 matched it, the release's
  # own sidecar first, then gyan.dev's sidecar of the same file name (a second host; the moving release-essentials
  # alias could belong to another build, so it is never read).
  $verified = Assert-AssetChecksum $release $asset $file
  if (-not $verified) {
    $verified = Assert-PublishedChecksum $file "https://www.gyan.dev/ffmpeg/builds/packages/$($asset.name).sha256" $asset.name
  }
  if (-not $verified) {
    Clear-PendingDownload
    Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
    throw "no published SHA-256 was found for $($asset.name), so the archive was deleted and not unpacked"
  }
  $base = $env:LOCALAPPDATA
  if (-not $base) { $base = Join-Path $env:USERPROFILE 'AppData\Local' }
  $destination = Join-Path $base 'FRIDAY\tools\ffmpeg'
  if (Test-Path -LiteralPath $destination) { Remove-Item -LiteralPath $destination -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $destination | Out-Null
  $unpackStarted = Get-Date
  Expand-Archive -LiteralPath $file -DestinationPath $destination -Force
  Write-UnpackRow $file $destination $unpackStarted
  $exe = Get-ChildItem -LiteralPath $destination -Recurse -Filter ffmpeg.exe -ErrorAction SilentlyContinue | Select-Object -First 1
  if (-not $exe) { throw 'the FFmpeg archive did not contain ffmpeg.exe' }
  $bin = $exe.DirectoryName
  Add-UserPathEntry $bin
  Write-Step "FFmpeg unpacked to $bin and added to your user PATH"
}

# PowerShell 7 ships as a per-user ZIP (the release has no MSI from 7.7 on): unpacked into a folder of its own with no
# administrator rights and added to the user PATH. The ZIP is unpacked only when the hashes.sha256 list of the same
# release names it with a matching SHA-256; the unpacked pwsh.exe must then carry a Valid Microsoft Corporation
# signature before it replaces anything, and a failure deletes the copy again (fail closed).
function Install-PwshArchive {
  $release = Get-GitHubLatestRelease 'PowerShell/PowerShell'
  $asset = $release.assets | Where-Object { $_.name -match '^PowerShell-[0-9.]+-win-x64\.zip$' } | Select-Object -First 1
  if (-not $asset) { throw 'no official PowerShell win-x64 zip in PowerShell/PowerShell' }
  $sums = $release.assets | Where-Object { $_.name -eq 'hashes.sha256' } | Select-Object -First 1
  $file = Invoke-OfficialDownload $asset.browser_download_url $asset.name @() (Get-AssetSha256 $asset)
  $verified = $false
  if ($sums) { $verified = Assert-PublishedChecksum $file $sums.browser_download_url $asset.name $asset.name }
  if (-not $verified) {
    Clear-PendingDownload
    Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
    throw "no published SHA-256 was found for $($asset.name), so the archive was deleted and not unpacked"
  }
  $base = $env:LOCALAPPDATA
  if (-not $base) { $base = Join-Path $env:USERPROFILE 'AppData\Local' }
  $destination = Join-Path $base 'FRIDAY\tools\pwsh'
  $staging = Join-Path $base ('FRIDAY\tools\pwsh-new-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Force -Path $staging | Out-Null
  try {
    $unpackStarted = Get-Date
    Expand-Archive -LiteralPath $file -DestinationPath $staging -Force
    Write-UnpackRow $file $staging $unpackStarted
    $exe = Join-Path $staging 'pwsh.exe'
    if (-not (Test-Path -LiteralPath $exe)) { throw 'the PowerShell archive did not contain pwsh.exe' }
    $signature = if (Get-Command Get-AuthenticodeSignature -ErrorAction SilentlyContinue) { Get-AuthenticodeSignature -LiteralPath $exe } else { $null }
    if (-not $signature -or "$($signature.Status)" -ne 'Valid' -or -not $signature.SignerCertificate -or $signature.SignerCertificate.Subject -notmatch 'O=Microsoft Corporation') {
      $state = if ($signature) { "$($signature.Status)" } else { 'no signature check available' }
      throw "pwsh.exe is not signed by Microsoft Corporation ($state), so the unpacked copy was deleted"
    }
  } catch {
    Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue
    throw
  }
  if (Test-Path -LiteralPath $destination) { Remove-Item -LiteralPath $destination -Recurse -Force }
  Move-Item -LiteralPath $staging -Destination $destination
  Add-UserPathEntry $destination
  Write-Step "PowerShell unpacked to $destination and added to your user PATH"
}

# ---------------------------------------------------------------- Tesseract Hindi data
# The Tesseract installer carries English and OSD only, and FRIDAY reads Hindi, English and Hinglish screens, so
# hin.traineddata (the pin resolver's row "Tesseract data fast hin", or "Tesseract data best hin" on a 16 GB PC; both are
# tesseract-ocr/tessdata_* files at the commit the resolver found) is added when `tesseract --list-langs` does not list it.
# Detect first; skipped offline; never fails the setup.
#
# Where Hindi lives, so every program finds it with no TESSDATA_PREFIX: Tesseract's OWN tessdata folder, which every consumer
# reads (the console, pytesseract, PyMuPDF, FRIDAY's kernel and diagram OCR). The official installer downloads extra
# tessdata_fast languages into that folder itself with /LANGUAGES=<list>, with and without /S (tesseract-ocr/tesseract,
# nsis/tesseract.nsi), so every road that runs the installer anyway (winget --custom, the GitHub release, the resolver) passes
# it. A Tesseract that is already installed without Hindi gets the checked file copied into its folder (one permission prompt
# when Program Files is not writable). FRIDAY's own folder (%LOCALAPPDATA%\FRIDAY\tools\tessdata) stays the complete fallback
# (hin, eng, osd and the configs) that FRIDAY's own processes point at per process while the engine folder lacks Hindi.
$script:TesseractLanguagesArg = '/LANGUAGES=hin'
$script:WingetCustomArgs = @{ 'tesseract-ocr.tesseract' = $script:TesseractLanguagesArg; 'UB-Mannheim.TesseractOCR' = $script:TesseractLanguagesArg }
function Get-FridayTessdataFolder {
  $base = $env:LOCALAPPDATA
  if (-not $base) { $base = Join-Path $env:USERPROFILE 'AppData\Local' }
  return (Join-Path $base 'FRIDAY\tools\tessdata')
}
function Test-SameFolder([string]$A, [string]$B) {
  if (-not "$A".Trim() -or -not "$B".Trim()) { return $false }
  try { return ([IO.Path]::GetFullPath("$A").TrimEnd('\') -ieq [IO.Path]::GetFullPath("$B").TrimEnd('\')) } catch { return $false }
}
# The language codes `tesseract --list-langs` lists, with TESSDATA_PREFIX set to $Prefix for that one call ('' = as it is).
function Get-TesseractLangs([string]$Exe, [string]$Prefix = '') {
  $prior = $env:TESSDATA_PREFIX
  $before = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    if ($Prefix) { $env:TESSDATA_PREFIX = $Prefix }
    $text = (& $Exe --list-langs 2>&1 | Out-String)
    return @([regex]::Matches($text, '(?m)^\s*([A-Za-z0-9_]+)\s*$') | ForEach-Object { $_.Groups[1].Value })
  } catch { return @() } finally {
    $env:TESSDATA_PREFIX = $prior
    $ErrorActionPreference = $before
  }
}
# True when the folder alone gives Tesseract Hindi AND English (a folder with hin but no eng would lose English).
function Test-TessdataComplete([string]$Exe, [string]$Folder) {
  if (-not $Folder -or -not (Test-Path -LiteralPath (Join-Path $Folder 'eng.traineddata'))) { return $false }
  $langs = @(Get-TesseractLangs $Exe $Folder)
  return (($langs -contains 'hin') -and ($langs -contains 'eng'))
}
# Puts the checked hin.traineddata of $Folder into Tesseract's own tessdata folder, so every program reads Hindi with no
# TESSDATA_PREFIX: a plain copy when the folder can be written, else one elevated copy (a permission prompt). The copy is
# verified by SHA-256. A declined prompt is remembered (.cache), so the next run does not ask again (FRIDAY_SETUP_UPDATE=1
# asks again); FRIDAY's own OCR keeps using $Folder meanwhile. Never a notice and never fatal. $true when the engine lists hin.
function Add-TesseractEngineHindi([string]$Exe, [string]$Folder) {
  $engine = Join-Path (Split-Path -Parent $Exe) 'tessdata'
  $source = Join-Path $Folder 'hin.traineddata'
  if (-not (Test-Path -LiteralPath $engine -PathType Container) -or -not (Test-Path -LiteralPath $source)) { return $false }
  if (Test-SameFolder $engine $Folder) { return $true }
  $target = Join-Path $engine 'hin.traineddata'
  $declined = Join-Path $Root '.cache\tesseract-engine-hindi-declined.stamp'
  $askAgain = "$env:FRIDAY_SETUP_UPDATE".Trim().ToLowerInvariant() -in @('1', 'force', 'true')
  $fallback = "FRIDAY's OCR uses $Folder (hin, eng, osd); Tesseract's own folder $engine keeps its own languages"
  if ($env:CI -or $env:GITHUB_ACTIONS) { Write-Step $fallback; return $false }
  if ((Test-Path -LiteralPath $declined) -and -not $askAgain) {
    Write-Step "$fallback (the copy was declined before; FRIDAY_SETUP_UPDATE=1 asks again)"
    return $false
  }
  $tool = 'Tesseract Hindi data'
  try {
    if (Test-FolderWritable $engine) {
      Copy-Item -LiteralPath $source -Destination $target -Force
    } else {
      # Paths go in as PowerShell literals of a small script file under .cache: no quoting of the folder can break the
      # copy (a Windows path never holds a double quote, so the file's own path is safe inside one).
      $literal = { param($Text) "'" + ("$Text" -replace "'", "''") + "'" }
      $copyScript = Join-Path $Root '.cache\tesseract-engine-hindi-copy.ps1'
      New-Item -ItemType Directory -Force -Path (Split-Path -Parent $copyScript) | Out-Null
      Set-Content -LiteralPath $copyScript -Encoding ASCII -Value "Copy-Item -LiteralPath $(& $literal $source) -Destination $(& $literal $target) -Force"
      $script:CurrentTool = $tool
      Write-Step "Tesseract Hindi data: copying hin.traineddata into the engine folder"
      try {
        $process = Start-InstallerProcess 'powershell.exe' @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $copyScript + '"')) $true
        Wait-InstallerProcess $process 'copying hin.traineddata'
      } finally {
        Remove-Item -LiteralPath $copyScript -Force -ErrorAction SilentlyContinue
      }
    }
  } catch {
    Write-Step "Tesseract Hindi data was not copied into $engine ($($_.Exception.Message))"
  }
  $same = $false
  try { $same = ((Test-Path -LiteralPath $target) -and ((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -eq (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash)) } catch { $same = $false }
  # Read from the engine folder itself (a TESSDATA_PREFIX of this run must not answer for it).
  if ($same -and (@(Get-TesseractLangs $Exe $engine) -contains 'hin')) {
    Remove-Item -LiteralPath $declined -Force -ErrorAction SilentlyContinue
    Write-Step "Tesseract hin added to ${engine}: every program reads Hindi and English"
    return $true
  }
  if ($script:UacDeclinedTools.ContainsKey($tool)) {
    try {
      New-Item -ItemType Directory -Force -Path (Split-Path -Parent $declined) | Out-Null
      Set-Content -LiteralPath $declined -Value (Get-Date).ToString('o')
    } catch { }
  }
  Write-Step $fallback
  return $false
}

function Get-TesseractExe {
  $command = Get-Command 'tesseract.exe' -ErrorAction SilentlyContinue
  if ($command) { return $command.Source }
  foreach ($base in @($env:ProgramFiles, ${env:ProgramFiles(x86)})) {
    if (-not $base) { continue }
    $exe = Join-Path $base 'Tesseract-OCR\tesseract.exe'
    if (Test-Path -LiteralPath $exe) { return $exe }
  }
  return $null
}

function Test-TesseractHindi([string]$Exe) {
  try {
    $before = $ErrorActionPreference
    $ErrorActionPreference = 'Continue'
    try { $text = (& $Exe --list-langs 2>&1 | Out-String) } finally { $ErrorActionPreference = $before }
    return [bool]($text -match '(?m)^\s*hin\s*$')
  } catch { return $false }
}

function Test-FolderWritable([string]$Folder) {
  try {
    $probe = Join-Path $Folder ('.friday-write-test-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType File -Path $probe -ErrorAction Stop | Out-Null
    Remove-Item -LiteralPath $probe -Force -ErrorAction SilentlyContinue
    return $true
  } catch { return $false }
}

# True when the folder is one FRIDAY made and owns: inside its per-user folder (%LOCALAPPDATA%\FRIDAY) or its data root.
# Both sides are resolved with GetFullPath first, so '..' cannot lead out of FRIDAY's folder while still starting with it.
function Test-FridayOwnedFolder([string]$Folder) {
  if (-not "$Folder".Trim()) { return $false }
  try { $full = [IO.Path]::GetFullPath("$Folder".Trim()) } catch { return $false }
  $base = $env:LOCALAPPDATA
  if (-not $base) { $base = Join-Path $env:USERPROFILE 'AppData\Local' }
  $owned = @((Join-Path $base 'FRIDAY'))
  $dataRoot = Get-FridayRootPath
  if ($dataRoot) { $owned += (Join-Path $dataRoot 'tools') }
  foreach ($own in $owned) {
    try { $ownFull = [IO.Path]::GetFullPath("$own") } catch { continue }
    $prefix = $ownFull.TrimEnd('\') + '\'
    if (($full.TrimEnd('\') + '\').StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { return $true }
  }
  return $false
}

# An older setup wrote the user variable TESSDATA_PREFIX to FRIDAY's own tessdata folder. The variable replaces every Tesseract's
# data folder on the PC, so a folder without eng.traineddata (or one the uninstaller removes) leaves each Tesseract with no
# language at all. It is cleared here, after the languages of that folder and of the engine's own tessdata have been merged
# into the engine folder when it is writable (and the other way round into FRIDAY's folder, so FRIDAY's own processes, which
# get the variable per process, still find every language). The owner's own value is never touched, and nothing is downloaded.
function Clear-FridayTessdataPrefix([string]$Exe) {
  try {
    $user = [Environment]::GetEnvironmentVariable('TESSDATA_PREFIX', 'User')
    if (-not "$user".Trim() -or -not (Test-FridayOwnedFolder $user)) { return }
    $engine = Join-Path (Split-Path -Parent $Exe) 'tessdata'
    $base = $env:LOCALAPPDATA
    if (-not $base) { $base = Join-Path $env:USERPROFILE 'AppData\Local' }
    $own = Join-Path $base 'FRIDAY\tools\tessdata'
    if ((Test-Path -LiteralPath $engine -PathType Container) -and (Test-FolderWritable $engine)) {
      Merge-TessdataFolder @($user) $engine
    }
    if (Test-Path -LiteralPath $own -PathType Container) {
      Merge-TessdataFolder @($engine) $own
    }
    [Environment]::SetEnvironmentVariable('TESSDATA_PREFIX', $null, 'User')
    if ("$env:TESSDATA_PREFIX".TrimEnd('\') -ieq "$user".TrimEnd('\')) { $env:TESSDATA_PREFIX = $null }
    Write-Step "Old TESSDATA_PREFIX cleared (languages merged into Tesseract's own folder)"
  } catch {
    Write-Step "Old TESSDATA_PREFIX not cleared: $($_.Exception.Message)"
  }
}

function Install-TesseractHindi {
  $exe = Get-TesseractExe
  if (-not $exe) { return }
  Clear-FridayTessdataPrefix $exe
  if (Test-TesseractHindi $exe) {
    Write-Step 'Tesseract Hindi data (hin) present - detected, kept'
    $script:ToolsKept++
    Clear-Notice (Get-NoticeId 'Tesseract Hindi data')
    Install-TesseractBestData $exe
    return
  }
  # The engine does not list Hindi. hin.traineddata may already be in a known folder (TESSDATA_PREFIX, the per-user folder of
  # FRIDAY): FRIDAY's own folder is made complete again (eng, osd and the configs of the engine, added when missing; a newer
  # tessdata_best copy there is kept), and a folder that gives Hindi AND English is used. The checked file then goes into the
  # engine's own folder too, so no program needs TESSDATA_PREFIX.
  $dataFolder = Find-TessdataFolder $exe
  if ($dataFolder) {
    $own = Get-FridayTessdataFolder
    if (Test-SameFolder $dataFolder $own) { Merge-TessdataFolder @((Join-Path (Split-Path -Parent $exe) 'tessdata')) $own }
    if (Test-TessdataComplete $exe $dataFolder) {
      Write-Step "Tesseract Hindi data (hin) found in $dataFolder - detected, kept"
      $script:ToolsKept++
      Clear-Notice (Get-NoticeId 'Tesseract Hindi data')
      # Only FRIDAY's own folder holds a file the resolver checked: that one is refreshed and copied into the engine folder.
      if (Test-SameFolder $dataFolder $own) {
        Install-TesseractBestData $exe
        [void](Add-TesseractEngineHindi $exe $dataFolder)
      }
      return
    }
  }
  # Nothing usable: say what the engine listed and which data folder it used before the file is called missing.
  $listing = ''
  try { $listing = ((& $exe --list-langs 2>&1 | Out-String) -split "`r?`n" | Where-Object { "$_".Trim() } | Select-Object -First 4) -join ' | ' } catch { }
  $dataWhere = if ($dataFolder) { "hin.traineddata is in $dataFolder, but that folder does not give Tesseract both hin and eng" } else { 'no hin.traineddata in any known folder' }
  Write-Step "Tesseract does not list Hindi (hin): --list-langs says '$listing'"
  Write-Step "TESSDATA_PREFIX is '$env:TESSDATA_PREFIX'; $dataWhere"
  if ("$env:FRIDAY_OFFLINE".Trim() -eq '1') {
    Write-Step 'Tesseract Hindi data (hin) not fetched while offline'
    Add-FollowUp 'Tesseract Hindi data (hin.traineddata) was not fetched offline: screens are read in English until setup is run again online'
    Record-Notice (Get-NoticeId 'Tesseract Hindi data') 'Tesseract Hindi data' 'hin.traineddata was not fetched offline: screens are read in English until setup is run again online'
    # An open notice: the stage is not verified clean (Save-StageStamp compares this count).
    $script:NoticeCount++
    return
  }
  try {
    # The best file on a PC with 15 GB of RAM or more, the fast one otherwise (or when the best one cannot be found).
    $row = 'Tesseract data fast hin'
    $bestRow = Get-TessdataBestRow 'hin'
    if ($bestRow) {
      try { [void](Resolve-DataRow $bestRow); $row = $bestRow } catch { Write-MethodFailure 'Tesseract best Hindi data' $_.Exception.Message }
    }
    $found = Resolve-DataRow $row
    $file = Receive-DataRow $row 'hin.traineddata' $found
    $placed = ''
    $shipped = Join-Path (Split-Path -Parent $exe) 'tessdata'
    if ($env:TESSDATA_PREFIX -and (Test-Path -LiteralPath $env:TESSDATA_PREFIX)) { $shipped = $env:TESSDATA_PREFIX }
    if ((Test-Path -LiteralPath $shipped) -and (Test-FolderWritable $shipped)) {
      Copy-Item -LiteralPath $file -Destination (Join-Path $shipped 'hin.traineddata') -Force
      $placed = Join-Path $shipped 'hin.traineddata'
      Write-Step "Tesseract Hindi data added to $shipped"
    } else {
      # Program Files (or the owner's own folder) is not writable: a per-user copy of the data folder is used and
      # TESSDATA_PREFIX points the engine at it. The variable replaces the folder, so every language the owner already
      # had (his own TESSDATA_PREFIX folder first, then the installed one) is copied along with the configs folders.
      $base = $env:LOCALAPPDATA
      if (-not $base) { $base = Join-Path $env:USERPROFILE 'AppData\Local' }
      $folder = Join-Path $base 'FRIDAY\tools\tessdata'
      Merge-TessdataFolder @($env:TESSDATA_PREFIX, (Join-Path (Split-Path -Parent $exe) 'tessdata')) $folder
      Copy-Item -LiteralPath $file -Destination (Join-Path $folder 'hin.traineddata') -Force
      $placed = Join-Path $folder 'hin.traineddata'
      $write = Get-TessdataPrefixToWrite $env:TESSDATA_PREFIX $folder
      if ($write) {
        # The rest of this setup reads that folder (the check below); FRIDAY's own processes point at it per process (kernel and
        # diagram-ocr) while the engine folder lacks Hindi. The user variable stays unset.
        $env:TESSDATA_PREFIX = $write
        Write-Step "Tesseract Hindi data added to $folder (FRIDAY's OCR folder)"
        Write-Step 'Tesseract Hindi data: your TESSDATA_PREFIX stays unset'
      } else {
        Write-Step "Tesseract Hindi data added to $folder; TESSDATA_PREFIX kept as it is"
        Add-FollowUp "Your TESSDATA_PREFIX ($env:TESSDATA_PREFIX) cannot be written, so Hindi OCR needs hin.traineddata there: copy it from $folder, or point TESSDATA_PREFIX at $folder"
      }
    }
    Save-DataRow $row $found $placed
    if (Test-TesseractHindi $exe) {
      Write-Step 'Tesseract reads Hindi and English now (hin and eng listed)'
      $script:ToolsInstalled++
      Clear-Notice (Get-NoticeId 'Tesseract Hindi data')
      Install-TesseractBestData $exe
      # Placed in FRIDAY's folder only (the engine folder was not writable): the checked file goes into the engine folder too.
      $placedIn = Split-Path -Parent $placed
      if (-not (Test-SameFolder $placedIn (Join-Path (Split-Path -Parent $exe) 'tessdata'))) { [void](Add-TesseractEngineHindi $exe $placedIn) }
    } else {
      Add-FollowUp 'Tesseract still does not list the Hindi data (hin): open a new terminal and run npm run setup again'
      Record-Notice (Get-NoticeId 'Tesseract Hindi data') 'Tesseract Hindi data' 'Tesseract still does not list the Hindi data (hin): open a new terminal and run npm run setup again'
      $script:NoticeCount++
    }
  } catch {
    Write-MethodFailure 'Tesseract Hindi data' $_.Exception.Message
    Add-FollowUp 'Tesseract Hindi data (hin.traineddata) could not be added: screens are read in English until setup is run again online'
    Record-Notice (Get-NoticeId 'Tesseract Hindi data') 'Tesseract Hindi data' 'hin.traineddata could not be added: screens are read in English until setup is run again online'
    $script:NoticeCount++
  }
}

# The RAM of this PC in GB (0 when it cannot be read). The Tesseract data of a 16 GB PC is the tessdata_best set; a smaller PC
# keeps tessdata_fast. A "16 GB" PC reports about 15.8 GB, so the line is drawn at 15.
function Get-PlanRamGb {
  # The RAM the setup plan measured (<root>/runtime/setup-plan.json, pc.ramGb) is the one fact of this run: this script does not
  # measure it a second time. A record of another run or another PC (Test-PlanRecordCurrent), or without a number, is ignored.
  try {
    $root = Get-FridayRootPath
    if (-not $root) { return 0 }
    $file = Join-Path $root 'runtime\setup-plan.json'
    if (-not (Test-Path -LiteralPath $file)) { return 0 }
    $record = Get-Content -LiteralPath $file -Raw | ConvertFrom-Json
    if (-not (Test-PlanRecordCurrent $record $root)) { return 0 }
    $ram = [double]$record.pc.ramGb
    if ($ram -gt 0) { return [math]::Round($ram, 1) }
  } catch { }
  return 0
}
function Get-TotalRamGb {
  $planned = Get-PlanRamGb
  if ($planned -gt 0) { return $planned }
  try { return [math]::Round((Get-CimInstance -ClassName Win32_ComputerSystem -ErrorAction Stop).TotalPhysicalMemory / 1GB, 1) } catch { return 0 }
}
# The pin resolver's row of the tessdata_best file of one language ("Tesseract data best hin" or "... eng") on a PC with 15 GB of
# RAM or more; '' on a smaller PC or for any other language.
function Get-TessdataBestRow([string]$Lang, [double]$RamGb = -1) {
  if ($RamGb -lt 0) { $RamGb = Get-TotalRamGb }
  if ($RamGb -lt 15) { return '' }
  $rows = @{ hin = 'Tesseract data best hin'; eng = 'Tesseract data best eng' }
  if (-not $rows.ContainsKey($Lang)) { return '' }
  return $rows[$Lang]
}
# The folder that holds hin.traineddata for this Tesseract (the owner's TESSDATA_PREFIX first, then the installed one, then
# the per-user copy of FRIDAY), or ''.
function Find-TessdataFolder([string]$Exe) {
  $folders = @($env:TESSDATA_PREFIX, (Join-Path (Split-Path -Parent $Exe) 'tessdata'))
  $base = $env:LOCALAPPDATA
  if (-not $base) { $base = Join-Path $env:USERPROFILE 'AppData\Local' }
  $folders += (Join-Path $base 'FRIDAY\tools\tessdata')
  foreach ($folder in $folders) {
    if ($folder -and (Test-Path -LiteralPath (Join-Path $folder 'hin.traineddata'))) { return $folder }
  }
  return ''
}
# A 16 GB PC reads Hindi and English with the tessdata_best files. Only a smaller file is replaced (the tessdata_fast copy that
# the installer or this setup put there); a file as big as the best one, or bigger, is the owner's own and stays. Never a
# notice: the fast data already works, so a failure here is one line. The resolver checks the size and the SHA-256 of a download.
function Install-TesseractBestData([string]$Exe) {
  if ("$env:FRIDAY_OFFLINE".Trim() -eq '1') { return }
  $ram = Get-TotalRamGb
  $folder = Find-TessdataFolder $Exe
  if (-not $folder -or -not (Test-FolderWritable $folder)) { return }
  foreach ($lang in @('hin', 'eng')) {
    $row = Get-TessdataBestRow $lang $ram
    if (-not $row) { continue }
    $target = Join-Path $folder "$lang.traineddata"
    try {
      $found = Resolve-DataRow $row
      $wanted = "$($found.sha256)".ToLowerInvariant()
      if (Test-Path -LiteralPath $target) {
        if ($wanted -and (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant() -eq $wanted) { continue }
        # Without a recorded size nothing is compared: the file that is there stays.
        if ([long]$found.size -le 0 -or (Get-Item -LiteralPath $target).Length -ge [long]$found.size) { continue }
      }
      $file = Receive-DataRow $row "$lang-best.traineddata" $found
      Copy-Item -LiteralPath $file -Destination $target -Force
      Save-DataRow $row $found $target
      Write-Step "Tesseract $lang data upgraded to tessdata_best ($folder)"
    } catch {
      Write-MethodFailure "Tesseract $lang best data" $_.Exception.Message
    }
  }
}

# ---------------------------------------------------------------- newest official release
# A tool that is installed and supported is kept. When its official source has a newer release, it is
# updated: winget's own source for the PC toolchain. The question is asked at most once a day (a stamp in
# .cache), is skipped on hosted CI and offline, and FRIDAY_SETUP_UPDATE=0 turns it off, =1 asks now.
# A newer release that cannot be installed never fails the setup: the installed, supported one stays.
$UpdateStamp = Join-Path $Root '.cache\setup-update-toolchain.stamp'

# Why the latest-release check is NOT asked now: the one reason that applies, or '' when it is due.
function Get-UpdateOffReason {
  if ($env:CI -or $env:GITHUB_ACTIONS) { return 'CI' }
  if ("$env:FRIDAY_OFFLINE".Trim() -eq '1') { return 'offline (FRIDAY_OFFLINE=1)' }
  $mode = "$env:FRIDAY_SETUP_UPDATE".Trim().ToLowerInvariant()
  if ($mode -eq '0' -or $mode -eq 'off' -or $mode -eq 'false') { return 'switched off (FRIDAY_SETUP_UPDATE=0)' }
  if ($mode -eq '1' -or $mode -eq 'force' -or $mode -eq 'true') { return '' }
  if (-not (Test-Path -LiteralPath $UpdateStamp)) { return '' }
  try {
    $age = (Get-Date) - (Get-Item -LiteralPath $UpdateStamp).LastWriteTime
    if (($age.TotalHours -ge 24) -or ($age.TotalHours -lt 0)) { return '' }
    return 'asked less than a day ago'
  } catch { return '' }
}

function Test-UpdateDue {
  return (-not (Get-UpdateOffReason))
}

function Set-UpdateChecked {
  try {
    $dir = Split-Path -Parent $UpdateStamp
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
    Set-Content -LiteralPath $UpdateStamp -Value (Get-Date).ToString('o')
  } catch { }
}

$script:UpdateWanted = Test-UpdateDue

# ---------------------------------------------------------------- the toolchain's one version check
# scripts\toolchain-newest.cjs reads the newest stable of an item from its official source, compares it with the installed
# version by number, and answers reuse (nothing is done or printed), update or install. It records the answer once in the setup
# ledger (action, newest, checkedAt, runId) and the inventory (version, path), so a later step of this run, Doctor, or a run
# in a new window reads the record and asks nobody again. The floors of config\toolchain-versions.json only say "cannot run".
function Test-NewestWanted {
  if ($env:CI -or $env:GITHUB_ACTIONS) { return $false }
  if ("$env:FRIDAY_OFFLINE".Trim() -eq '1') { return $false }
  $mode = "$env:FRIDAY_SETUP_UPDATE".Trim().ToLowerInvariant()
  return -not ($mode -eq '0' -or $mode -eq 'off' -or $mode -eq 'false')
}

# One id per run for the ledger: the run's own (FRIDAY_RUN_ID) once it exists, else one made here for the first stages.
function Get-ToolchainRunId {
  if ($env:FRIDAY_RUN_ID) { return "$env:FRIDAY_RUN_ID" }
  if (-not $env:FRIDAY_TOOLCHAIN_RUN) { $env:FRIDAY_TOOLCHAIN_RUN = ('setup-{0}-{1}' -f (Get-Date -Format 'yyyyMMddHHmmss'), $PID) }
  return "$env:FRIDAY_TOOLCHAIN_RUN"
}

# The program that really answers for an item: its file, and for Python the interpreter itself (not the py launcher).
function Get-ToolPath([string]$Item, [string]$Command) {
  try {
    if ($Item -eq 'python') {
      $exe = (& $Command @('-3', '-c', 'import sys; print(sys.executable)') 2>$null | Out-String).Trim()
      if ($exe -and (Test-Path -LiteralPath $exe)) { return $exe }
    }
    $found = Get-Command $Command -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($found -and $found.Source) { return "$($found.Source)" }
  } catch { }
  return ''
}

# The decision of the run for one installed item, as an object { action, newest, installed, note, cached, ... }, or $null when
# no check is wanted (CI, offline, FRIDAY_SETUP_UPDATE=0) or node.exe is not there yet; the caller then keeps what it did before.
function Get-ToolDecision([string]$Item, [string]$Installed, [string]$ExePath = '', [string]$Floor = '', [string]$Series = '') {
  if (-not $Installed -or -not (Test-NewestWanted)) { return $null }
  $saved = $global:LASTEXITCODE
  try {
    $cli = Join-Path $PSScriptRoot 'toolchain-newest.cjs'
    $node = Get-Command node.exe -ErrorAction SilentlyContinue
    if (-not $node -or -not (Test-Path -LiteralPath $cli)) { return $null }
    $cliArgs = @($cli, 'decide', '--item', $Item, '--installed', $Installed, '--run-id', (Get-ToolchainRunId))
    if ($ExePath) { $cliArgs += @('--path', $ExePath) }
    if ($Floor) { $cliArgs += @('--floor', $Floor) }
    if ($Series) { $cliArgs += @('--series', $Series) }
    if ($Item -eq 'node') { $cliArgs += @('--line', "$($Versions.nodeLine)") }
    if (-not $script:ToolchainRoot) { $script:ToolchainRoot = Get-FridayRootPath }
    if ($script:ToolchainRoot) { $cliArgs += @('--root', $script:ToolchainRoot) }
    if ("$env:FRIDAY_SETUP_UPDATE".Trim().ToLowerInvariant() -in @('1', 'force', 'true')) { $cliArgs += '--fresh' }
    $answer = (& $node.Source @cliArgs 2>$null | Out-String).Trim()
    if ($answer) { return ($answer | ConvertFrom-Json) }
  } catch { } finally { $global:LASTEXITCODE = $saved }
  return $null
}

# What a version that could not be read or compared is called: said once, never silently kept.
function Write-ToolDecisionNote($Decision) {
  if ($Decision -and "$($Decision.note)") { Write-Step "$($Decision.label): $($Decision.note)" }
}

# The version that answers after an install or an update, recorded as verified in the ledger and the inventory.
function Confirm-ToolInstalled([string]$Item, [string]$Installed, [string]$ExePath = '') {
  if (-not $Item -or -not $Installed -or -not (Test-NewestWanted)) { return }
  $saved = $global:LASTEXITCODE
  try {
    $cli = Join-Path $PSScriptRoot 'toolchain-newest.cjs'
    if (-not (Get-Command node.exe -ErrorAction SilentlyContinue) -or -not (Test-Path -LiteralPath $cli)) { return }
    $cliArgs = @($cli, 'confirm', '--item', $Item, '--installed', $Installed)
    if ($ExePath) { $cliArgs += @('--path', $ExePath) }
    if ($script:ToolchainRoot) { $cliArgs += @('--root', $script:ToolchainRoot) }
    & node.exe @cliArgs 2>&1 | Out-Null
  } catch { } finally { $global:LASTEXITCODE = $saved }
}

# Where each tool's own release list is: Git for Windows and PowerShell publish on GitHub (the lookup below asks the API
# once and then github.com), Node.js on nodejs.org (Show-NodeAndNpmLatest). Nothing is downloaded here; this only reads.
$script:VendorLatestCache = @{}
function Get-VendorLatest([string]$Label) {
  # The answer is read once per run: a second reader gets the same one.
  if ($script:VendorLatestCache.ContainsKey($Label)) { return $script:VendorLatestCache[$Label] }
  try {
    if ($Label -eq 'Git') {
      $release = Get-GitHubLatestRelease 'git-for-windows/git'
      $match = [regex]::Match("$($release.tag_name)", '\d+\.\d+\.\d+(?:\.windows\.\d+)?')
      if ($match.Success) { return ($script:VendorLatestCache[$Label] = @{ Version = $match.Value; Page = 'https://git-scm.com/download/win' }) }
    } elseif ($Label -eq 'PowerShell') {
      $release = Get-GitHubLatestRelease 'PowerShell/PowerShell'
      $match = [regex]::Match("$($release.tag_name)", '\d+\.\d+\.\d+')
      if ($match.Success) { return ($script:VendorLatestCache[$Label] = @{ Version = $match.Value; Page = 'https://github.com/PowerShell/PowerShell/releases' }) }
    }
  } catch { }
  return $null
}

function Write-VendorLatest([string]$Label, [string]$Command, [string[]]$VersionArguments) {
  $installed = if ($Command) { Get-Version $Command $VersionArguments } else { $null }
  $latest = Get-VendorLatest $Label
  if (-not $installed -or -not $latest) {
    # Nothing was compared, so the tool is not named as checked: step 3 asks again.
    $why = if (-not $installed) { 'the installed version could not be read' } else { 'the vendor release list could not be read' }
    Write-Step "$Label - winget is missing and $why, so no newer-release check; kept"
    return
  }
  $order = Compare-ToolVersion $latest.Version $installed
  if ($null -eq $order) {
    Write-Step "$Label $installed cannot be compared with '$($latest.Version)'; kept"
    return
  }
  if ($order -gt 0) {
    $newest = $latest.Version
    Write-Step "$Label $installed is supported; newest is $newest, winget is missing"
    Add-FollowUp "$Label $($latest.Version) is out (you have $installed). winget is not available here: download it from $($latest.Page)"
    # A newer release exists: step 3 reads the list once more for its download, so it is not named as checked.
    $known = @("$env:FRIDAY_TOOLCHAIN_CHECKED".Split(',') | Where-Object { $_ })
    $name = if ($Label -eq 'PowerShell') { 'PowerShell 7' } else { $Label }
    $env:FRIDAY_TOOLCHAIN_CHECKED = (@($known | Where-Object { $_ -ne $name })) -join ','
    return
  }
  # Named as checked only now: the installed version was read and compared and nothing newer exists.
  Set-ToolChecked $Label $false $true
  Write-Step "$Label $installed is the latest release (vendor release list)"
}

# What step 2 already checked or updated in this run is named once in FRIDAY_TOOLCHAIN_CHECKED (scripts\prefetch-toolkit.cjs
# reads it in step 3 and does not ask again; step 3 alone has no such list and checks everything). Git and PowerShell are
# named after an update, or after step 2 itself read the official release list (-ListRead) and found nothing newer. When
# winget has nothing newer, the official release list is still asked once, in step 3 (winget can lag the vendor).
function Set-ToolChecked([string]$Label, [bool]$Updated, [bool]$ListRead = $false) {
  if (-not $Updated -and -not $ListRead -and ($Label -eq 'Git' -or $Label -eq 'PowerShell')) { return }
  $name = if ($Label -eq 'PowerShell') { 'PowerShell 7' } else { $Label }
  $known = @("$env:FRIDAY_TOOLCHAIN_CHECKED".Split(',') | Where-Object { $_ })
  if ($known -notcontains $name) { $env:FRIDAY_TOOLCHAIN_CHECKED = (@($known) + $name) -join ',' }
}

# A tool whose update removed it. winget upgrade of an MSI or EXE package is an uninstall of the old release followed by an install
# of the new one, as two separate runs; when the second one fails (a declined prompt, a locked file, a dropped line) the tool is gone
# and everything that needs it fails later, far from the cause. Update-IfNewer therefore records what the tool answers BEFORE the
# update, reads it again AFTER, and when it no longer answers installs the SAME release again (winget install --version <before>
# --force) and says so. A tool that is still gone is named in $script:ToolVanished so its own install methods run (Ensure-Tool).
$script:ToolVanished = ''
function Restore-VanishedTool([string]$Label, [string]$Id, [string]$Command, [string[]]$VersionArguments, [string]$Before) {
  Write-Step "$Label does not answer after the update; installing $Before again"
  try {
    $wingetArgs = @('install', '--id', $Id, '--exact', '--source', 'winget', '--silent', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity', '--force')
    # Git for Windows prints 2.56.1.windows.2; its winget version is 2.56.1.2.
    $pin = "$Before" -replace '\.windows\.', '.'
    if ($pin -match '^\d+(\.\d+)+$') { $wingetArgs += @('--version', $pin) }
    # Out-Host: the live row of winget is shown, and nothing of it becomes part of what this function returns.
    Invoke-WingetQuiet $wingetArgs "winget restore $Label" | Out-Host
  } catch { }
  Refresh-Path
  $now = if ($Command) { Get-Version $Command $VersionArguments } else { $null }
  if ($now) {
    Write-Step "$Label $now answers again (restored; nothing was lost)"
    Add-FollowUp "${Label}: an update removed it and $now was installed again; nothing is missing. The newer release was not installed"
    return $true
  }
  return $false
}

# What winget's own source offers is read BEFORE it is asked to install or upgrade anything: `winget show` prints the version its
# catalogue holds (only reads, nothing is installed). An id whose offer is not newer than the installed copy is skipped with one
# line, and the official download is next, so a lagging catalogue never costs three failing winget runs (0x8A15002B,
# UPDATE_NOT_APPLICABLE) on every setup. An id winget itself answered "nothing newer" for is remembered too
# ($script:WingetNothingNewer, this run only). An offer that cannot be read (no winget, a localized label, no answer within
# 60 s) is '' and changes nothing: winget is then asked as before.
$script:WingetNothingNewer = @{}
$script:WingetOffered = @{}
function Get-WingetShowVersion([string]$Text) {
  $match = [regex]::Match("$Text", '(?m)^\s*Version:\s*v?(\d+(?:\.\d+)+)\s*$')
  if ($match.Success) { return $match.Groups[1].Value }
  return ''
}
function Get-WingetOfferedVersion([string]$Id) {
  if ($script:WingetOffered.ContainsKey($Id)) { return $script:WingetOffered[$Id] }
  $offered = ''
  if ($Id -match '^[A-Za-z0-9][A-Za-z0-9.+_-]*$' -and (Get-Command winget.exe -ErrorAction SilentlyContinue)) {
    $process = $null
    try {
      $info = New-Object System.Diagnostics.ProcessStartInfo 'winget.exe'
      $info.Arguments = "show --id $Id --exact --source winget --disable-interactivity --accept-source-agreements"
      $info.UseShellExecute = $false
      $info.RedirectStandardOutput = $true
      $info.RedirectStandardError = $true
      $info.CreateNoWindow = $true
      $process = [System.Diagnostics.Process]::Start($info)
      $out = $process.StandardOutput.ReadToEndAsync()
      $null = $process.StandardError.ReadToEndAsync()
      if ($process.WaitForExit(60000)) { $offered = Get-WingetShowVersion $out.Result }
      else { try { $process.Kill() } catch { } }
    } catch { $offered = '' } finally { if ($process) { $process.Dispose() } }
  }
  $script:WingetOffered[$Id] = $offered
  return $offered
}
# True (and one line) when winget has nothing newer than $Installed for $Id: remembered from an earlier answer of this run, or read
# from `winget show` now. False when winget may have something newer or its offer cannot be read.
function Test-WingetNothingNewer([string]$Label, [string]$Id, [string]$Installed) {
  if (-not $Id) { return $false }
  if ($script:WingetNothingNewer.ContainsKey($Id)) { return $true }
  if (-not $Installed) { return $false }
  $offered = Get-WingetOfferedVersion $Id
  if (-not $offered) { return $false }
  # Git for Windows prints 2.56.1.windows.2; its winget version is 2.56.1.2.
  $have = "$Installed" -replace '\.windows\.', '.'
  $order = Compare-ToolVersion $offered $have
  if ($null -eq $order -or $order -gt 0) { return $false }
  $script:WingetNothingNewer[$Id] = "offers $offered"
  Write-Step "$Label - winget offers $offered ($Id), not newer than $Installed"
  Write-Step "$Label - winget skipped; the official download is next"
  return $true
}

function Update-IfNewer([string]$Label, [string[]]$Ids, [string]$Command = '', [string[]]$VersionArguments = @()) {
  if (-not $script:UpdateWanted) { return }
  if (-not $Ids -or $Ids.Count -eq 0) { return }
  $script:ToolVanished = ''
  # Node.js and npm are replaced only by the safe upgrade (Start-RunningToolUpgrades): never by winget upgrade, which removes the old
  # MSI before it installs the new one.
  if ($Label -eq 'Node.js' -or $Label -eq 'npm') { return }
  # The PowerShell that runs this setup is never upgraded in place (its files are open).
  if ($Label -eq 'PowerShell' -and "$($PSVersionTable.PSEdition)" -eq 'Core') {
    Write-Step 'PowerShell 7 runs this setup: it is kept, not upgraded in place'
    Write-Step 'Upgrade it from Windows PowerShell 5.1 or a new window'
    return
  }
  if (-not (Get-Command winget.exe -ErrorAction SilentlyContinue)) {
    # Without winget nothing is installed over a supported copy, but the vendor's own release list still says whether
    # a newer one exists, and a notice names where to get it.
    Write-VendorLatest $Label $Command $VersionArguments
    return
  }
  $skippedIds = 0
  foreach ($id in $Ids) {
    $before = if ($Command) { Get-Version $Command $VersionArguments } else { $null }
    # winget's catalogue holds nothing newer than the installed copy: it is not asked to upgrade (one line says so).
    if ($before -and (Test-WingetNothingNewer $Label $id "$before")) { $skippedIds++; continue }
    Write-Step "$Label - asking the official winget source for a newer release ($id)"
    $code = -1
    try {
      $customArgs = @()
      if ($script:WingetCustomArgs -is [hashtable] -and $script:WingetCustomArgs.ContainsKey($id)) { $customArgs = @('--custom', "$($script:WingetCustomArgs[$id])") }
      Invoke-WingetQuiet @('upgrade', '--id', $id, '--exact', '--source', 'winget', '--include-unknown', '--silent', '--accept-package-agreements', '--accept-source-agreements', '--disable-interactivity'; $customArgs) "winget $Label"
      $code = $LASTEXITCODE
    } catch { $code = -1 }
    # The tool is read again (the file, not winget's word): a run that did something and left it unanswering removed it.
    $kind = Get-InstallerExitKind $code
    if ($before -and $Command -and $code -ne -1978335189 -and $code -ne -1978335212 -and $kind -ne 'restart') {
      Refresh-Path
      if (-not (Get-Version $Command $VersionArguments)) {
        $script:ToolVanished = "$before"
        Write-MethodFailure "winget upgrade $id" "exit code $code, and $Label no longer answers"
        if (Restore-VanishedTool $Label $id $Command $VersionArguments $before) { $script:ToolVanished = '' }
        return
      }
    }
    if ($code -eq 0) {
      Refresh-Path
      $after = if ($Command) { Get-Version $Command $VersionArguments } else { $null }
      if ($before -and $after -and $before -eq $after) {
        # winget said it installed a release, but the program that answers on PATH is the same version as before.
        Write-MethodFailure "winget upgrade $id" "reported success, but $Command still answers $after"
        Add-FollowUp "${Label}: winget installed a newer release, but $Command still reports $after. Another copy is first on PATH, or Windows needs a restart; open a new terminal and run $Command $($VersionArguments -join ' ')."
      } elseif ($before -and $after) {
        Write-Step "$Label updated from $before to $after ($id)"
      } else {
        Write-Step "$Label updated to the latest release ($id)"
      }
      Set-ToolChecked $Label $true
      return
    }
    # 3010, 1641, 0x8A150109, 0x8A15010B: the newer release is installed and Windows must restart to finish it.
    if ($kind -eq 'restart') {
      Refresh-Path
      Set-RestartWanted "the newer $Label" $code
      Write-Step "$Label updated ($id); Windows must restart to finish it"
      Set-ToolChecked $Label $true
      return
    }
    # -1978335189 (0x8A15002B): no applicable update, so this is already the newest release.
    if ($code -eq -1978335189) {
      Write-Step "$Label - winget has nothing newer ($id)"
      $script:WingetNothingNewer[$id] = "exit code $code"
      Set-ToolChecked $Label $false
      return
    }
    # -1978335212 (0x8A150014): winget holds no installed package of this id; the next id is tried.
    if ($code -eq -1978335212) { continue }
    Write-MethodFailure "winget upgrade $id" "exit code $code"
    # Said only after the tool was read again above: it answers, so the installed version stays.
    $stays = if ($Command) { Get-Version $Command $VersionArguments } else { $null }
    if ($stays) { Write-Step "$Label - the installed version stays ($stays answers)" } else { Write-Step "$Label - the installed version stays" }
    return
  }
  # Every id was skipped because winget offers nothing newer (said once per id above): that is the answer, not "unmanaged".
  if ($skippedIds -gt 0) {
    Set-ToolChecked $Label $false
    return
  }
  Write-Step "$Label - winget does not manage this copy, so it is kept as it is"
}

# Node.js and npm run this very setup, so a running copy is never replaced from here, and a supported copy is never uninstalled. A
# newer release is staged and checked first, then installed by a VISIBLE helper window that starts when this window's npm command
# has exited (see "the safe Node.js upgrade" and Start-RunningToolUpgrades); when that cannot start, the one command that installs
# it (scripts\update-node.cmd) is named at the end.
$script:RunningUpgrades = New-Object System.Collections.Generic.List[object]
$script:UpgradeLock = Join-Path $env:TEMP 'friday-running-tools-upgrade.lock'
$script:UpgradeLog = Join-Path $env:TEMP 'friday-running-tools-upgrade.log'
# One line per tool (label|from|to|installer or npm exit code|version that answers afterwards|phase|log); the next setup, doctor
# or build reads it through scripts/running-tools-upgrade.cjs, says what happened, and removes it.
$script:UpgradeResult = Join-Path $env:TEMP 'friday-running-tools-upgrade.result'

# ---------------------------------------------------------------- the safe Node.js upgrade
# Node.js and npm run this setup, and a PC without Node.js cannot start npm, Doctor or the build. A supported copy is therefore
# used as it is and never uninstalled. A newer release goes in only through the steps below, in this order:
#   1. the installer is downloaded and checked first (SHASUMS256.txt of nodejs.org and the OpenJS Foundation signature), while
#      setup is still running and nothing has been touched;
#   2. a VISIBLE window says what it does, waits for setup and every node.exe that holds the install folder, copies the
#      installed folder aside, and runs the checked file as ONE Windows Installer upgrade (msiexec /i, a single transaction that
#      Windows Installer undoes when it fails) with ONE permission prompt;
#   3. the installed node.exe and npm.cmd are asked what they answer (the files, not the PATH);
#   4. when they do not answer: the copy made aside is put back, then the same checked file is run again, then a per-user copy
#      is unpacked from the official zip, so the PC always ends with a Node.js; the last line then names the way back that
#      needs no npm: scripts\setup-windows.cmd.
# winget upgrade is never used on Node.js: for an MSI it is an uninstall of the old release followed by an install of the new one,
# two runs, and a failure between them leaves the PC with no Node.js.
$script:NodeStateFile = Join-Path $env:TEMP 'friday-node-upgrade.json'
$script:NodeRecoveryHint = 'scripts\setup-windows.cmd (it needs no npm; scripts\update-node.cmd repairs only Node.js)'

# The folder of the Node.js installer's copy (Program Files\nodejs), or '' when node.exe is not there.
function Get-NodeMsiFolder {
  $folder = Join-Path $env:ProgramFiles 'nodejs'
  if (Test-Path -LiteralPath (Join-Path $folder 'node.exe')) {
    # A link (nvm-windows points Program Files\nodejs at its active version) is not the installer's copy: the Windows Installer and
    # the mirror of a snapshot would write through it into the version manager's own folder.
    try { if ((Get-Item -LiteralPath $folder -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { return '' } } catch { }
    return $folder
  }
  return ''
}

# What the FILES of one install folder answer (not what the PATH finds first): Node and Npm as numbers, '' for one that does not
# answer. npm.cmd is asked only when node.exe answers, because npm.cmd starts that node.exe.
function Get-NodeAnswers([string]$Folder) {
  $answers = @{ Node = ''; Npm = '' }
  if (-not $Folder) { return $answers }
  $saved = $global:LASTEXITCODE
  try {
    $exe = Join-Path $Folder 'node.exe'
    if (Test-Path -LiteralPath $exe) {
      $text = (& $exe --version 2>$null | Out-String).Trim()
      if ($LASTEXITCODE -eq 0 -and $text -match '^v?(\d+\.\d+\.\d+)') { $answers.Node = $Matches[1] }
    }
    $npm = Join-Path $Folder 'npm.cmd'
    if ($answers.Node -and (Test-Path -LiteralPath $npm)) {
      $text = (& $npm --version 2>$null | Out-String).Trim()
      if ($LASTEXITCODE -eq 0 -and $text -match '^(\d+\.\d+\.\d+)') { $answers.Npm = $Matches[1] }
    }
  } catch { } finally { $global:LASTEXITCODE = $saved }
  return $answers
}

# The Node.js MSI of one release, downloaded and checked: its SHA-256 against SHASUMS256.txt of nodejs.org and its Authenticode
# signature (OpenJS Foundation); a file that fails either is deleted and this throws. Nothing is installed or changed. The SHA-256
# is returned, so whatever runs the file later can check that these are the bytes that were checked.
function Get-VerifiedNodeInstaller([string]$Version) {
  if ("$Version" -notmatch '^\d+\.\d+\.\d+$') { throw "the Node.js version '$("$Version" -replace '[^\x20-\x7e]', '?')' is not MAJOR.MINOR.PATCH" }
  $arch = if ([Environment]::Is64BitOperatingSystem) { 'x64' } else { 'x86' }
  $name = "node-v$Version-$arch.msi"
  $file = Invoke-OfficialDownload "https://nodejs.org/dist/v$Version/$name" $name (Get-MirrorUrls 'node-win' $name "v$Version")
  $verified = Assert-NodeChecksum "v$Version" $file
  Assert-InstallerSignature $file @('OpenJS Foundation') $verified
  return @{ Path = $file; Sha256 = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant(); Version = $Version; Checksum = [bool]$verified }
}

# The last resort that needs no administrator: the official zip of the release, checked against SHASUMS256.txt (a zip carries no
# signature), unpacked into %LOCALAPPDATA%\Programs\nodejs and added to the USER PATH. A working copy that is already there stays.
function Install-NodePerUserZip([string]$Version = '') {
  if (-not $Version) { $Version = Get-NodeTargetVersion }
  if (-not $Version) { $Version = "$($Versions.nodeMinimum)" }
  if ("$Version" -notmatch '^\d+\.\d+\.\d+$') { throw "the Node.js version '$("$Version" -replace '[^\x20-\x7e]', '?')' is not MAJOR.MINOR.PATCH" }
  $base = $env:LOCALAPPDATA
  if (-not $base) { $base = Join-Path $env:USERPROFILE 'AppData\Local' }
  $destination = Join-Path $base 'Programs\nodejs'
  $existing = Get-NodeAnswers $destination
  if ($existing.Node -and (Test-SupportedVersion $existing.Node "$($Versions.nodeMinimum)")) {
    Add-UserPathEntry $destination
    Refresh-Path
    Write-Step "Node.js $($existing.Node) is already unpacked there: kept, on your PATH"
    return
  }
  $arch = if ([Environment]::Is64BitOperatingSystem) { 'x64' } else { 'x86' }
  $name = "node-v$Version-win-$arch.zip"
  $file = Invoke-OfficialDownload "https://nodejs.org/dist/v$Version/$name" $name @()
  if (-not (Assert-NodeChecksum "v$Version" $file)) {
    Clear-PendingDownload
    Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
    throw "no published SHA-256 was found for $name, so the archive was deleted and not unpacked"
  }
  $staging = Join-Path $base ('Programs\nodejs-new-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Force -Path $staging | Out-Null
  $inner = $null
  try {
    $unpackStarted = Get-Date
    Expand-Archive -LiteralPath $file -DestinationPath $staging -Force
    Write-UnpackRow $file $staging $unpackStarted
    $inner = Get-ChildItem -LiteralPath $staging -Directory | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'node.exe') } | Select-Object -First 1
    if (-not $inner) { throw 'the Node.js archive did not contain node.exe' }
    $answers = Get-NodeAnswers $inner.FullName
    if (-not $answers.Node) { throw 'the unpacked node.exe does not answer' }
  } catch {
    Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue
    throw
  }
  if (Test-Path -LiteralPath $destination) { Remove-Item -LiteralPath $destination -Recurse -Force -ErrorAction SilentlyContinue }
  Move-Item -LiteralPath $inner.FullName -Destination $destination
  Remove-Item -LiteralPath $staging -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
  # A folder a running node.exe locks survives the removal above and the move nests the new copy inside it: what answers AT the
  # destination is what is reported.
  $placed = Get-NodeAnswers $destination
  if (-not $placed.Node) { throw "the unpacked Node.js is not at $destination (the old folder is in use); close node.exe and run scripts\update-node.cmd" }
  Add-UserPathEntry $destination
  Refresh-Path
  Write-Step "Node.js $($placed.Node) unpacked and added to your user PATH"
}

function Write-NodeUpgradeLog([string]$Text) {
  try { Add-Content -LiteralPath $script:UpgradeLog -Value ((Get-Date -Format s) + ' ' + $Text) } catch { }
}
# One result line (label|from|to|exit code|version that answers|phase|log), read by scripts\running-tools-upgrade.cjs.
function Write-NodeUpgradeResult([string]$Label, [string]$From, [string]$To, $Code, [string]$Now, [string]$Phase) {
  try { Add-Content -LiteralPath $script:UpgradeResult -Value ("$Label|$From|$To|$Code|$Now|$Phase|$($script:UpgradeLog)") } catch { }
  Write-NodeUpgradeLog "result $Label $From -> $To exit $Code answers '$Now' phase $Phase"
}

# node.exe processes that run from this install folder (the Windows Installer would have to replace a file they hold open).
function Get-NodeHolders([string]$Folder) {
  $holders = @()
  try {
    foreach ($row in @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" -ErrorAction Stop)) {
      $path = "$($row.ExecutablePath)"
      if ($path -and $path.StartsWith($Folder, [StringComparison]::OrdinalIgnoreCase)) { $holders += $row }
    }
  } catch { }
  return $holders
}

# The copy of the installed folder that is kept aside until the new one answers.
function Copy-NodeSnapshot([string]$Folder, [string]$From) {
  $parent = Join-Path $Root 'temporary\node-rollback'
  $snapshot = Join-Path $parent ("v$From")
  New-Item -ItemType Directory -Force -Path $parent | Out-Null
  if (Test-Path -LiteralPath $snapshot) { Remove-Item -LiteralPath $snapshot -Recurse -Force }
  Copy-Item -LiteralPath $Folder -Destination $snapshot -Recurse -Force
  if (-not (Test-Path -LiteralPath (Join-Path $snapshot 'node.exe'))) { throw 'the copy of the installed Node.js folder has no node.exe' }
  return $snapshot
}

# The copy aside (a full copy of Program Files\nodejs) is deleted once the new Node.js answers or the old one was kept: it is kept only
# while a restore may still need it.
function Remove-NodeSnapshot([string]$Snapshot) {
  if (-not $Snapshot) { return }
  try { Remove-Item -LiteralPath $Snapshot -Recurse -Force -ErrorAction SilentlyContinue } catch { }
}

# Puts the folder copied aside back (one elevated robocopy: the folder is under Program Files). robocopy answers 0 to 7 for success.
function Restore-NodeSnapshot([string]$Snapshot, [string]$Folder) {
  $script:CurrentTool = 'Node.js restore'
  Write-Step "putting the old Node.js folder back from $Snapshot (one more Windows prompt)"
  $process = Start-InstallerProcess 'robocopy.exe' @(('"' + $Snapshot + '"'), ('"' + $Folder + '"'), '/MIR', '/R:2', '/W:2', '/NFL', '/NDL', '/NJH', '/NJS', '/NP') $true
  Wait-InstallerProcess $process 'restoring the old Node.js folder' ''
  if ($process.ExitCode -ge 8) { throw "robocopy exited with code $($process.ExitCode)" }
}

# True when the answers of a folder are a working Node.js and npm.
function Test-NodeAnswers($Answers) { return [bool]($Answers.Node -and $Answers.Npm) }

# The upgrade of the installer's copy of Node.js. $Item = @{ label; from; to; folder; msi; sha256 }. Returns @{ Phase; Code; Now }:
#   updated     the new release answers (with npm)            restart  installed, Windows must restart to finish
#   kept        nothing was changed (declined, held open, a checked file that changed, Windows Installer undid it)
#   declined    the permission prompt was declined            restored the old copy was put back and answers
#   bootstrapped the per-user copy answers                    failed   nothing answers: scripts\setup-windows.cmd
function Invoke-NodeUpgrade($Item) {
  $from = "$($Item.from)"
  $to = "$($Item.to)"
  $folder = "$($Item.folder)"
  if (-not $folder) { $folder = Get-NodeMsiFolder }
  $result = @{ Phase = 'kept'; Code = 0; Now = $from }
  $kept = {
    param([string]$Why, [string]$Phase = 'kept')
    Write-Step "Node.js $from is kept: $Why"
    Write-NodeUpgradeLog "kept: $Why"
    $now = Get-NodeAnswers $folder
    return @{ Phase = $Phase; Code = [long]$script:LastInstallerExit; Now = $(if ($now.Node) { $now.Node } else { $from }) }
  }
  # 1. Nothing is touched unless the installer on disk is the one that was checked, and no node.exe holds the folder.
  if (-not $folder) { return (& $kept 'its install folder (Program Files\nodejs) is not there, so this is not the installer copy') }
  if (-not (Test-Path -LiteralPath "$($Item.msi)")) { return (& $kept "the checked installer $($Item.msi) is gone") }
  $actual = (Get-FileHash -LiteralPath "$($Item.msi)" -Algorithm SHA256).Hash.ToLowerInvariant()
  if ($actual -ne "$($Item.sha256)".ToLowerInvariant()) { return (& $kept 'the installer file changed after it was checked, so it was not run') }
  $deadline = (Get-Date).AddMinutes(5)
  $holders = @(Get-NodeHolders $folder)
  $said = $false
  while ($holders.Count -gt 0 -and (Get-Date) -lt $deadline) {
    if (-not $said) {
      $said = $true
      Write-Step ("node.exe is still running from $folder (process " + (($holders | ForEach-Object { $_.ProcessId }) -join ', ') + '): close terminals, dev servers and editors that use Node.js')
      Write-Step 'Windows would have to replace a file they hold open; waiting up to 5 minutes'
    }
    Start-Sleep -Seconds 5
    $holders = @(Get-NodeHolders $folder)
  }
  if ($holders.Count -gt 0) { return (& $kept 'a node.exe from that folder is still running, so nothing was replaced under it. Close it and run scripts\update-node.cmd') }
  # 2. A way back is made before anything is replaced.
  $snapshot = ''
  try {
    $snapshot = Copy-NodeSnapshot $folder $from
    Write-Step "the installed Node.js $from is copied aside ($snapshot)"
  } catch {
    return (& $kept "its folder could not be copied aside first ($($_.Exception.Message)), and nothing is replaced without a way back")
  }
  # 3. ONE Windows Installer upgrade, elevated, with one permission prompt.
  $script:CurrentTool = 'Node.js'
  $msiLog = Join-Path $env:TEMP "friday-node-msi-$to.log"
  Write-Step 'Windows asks for permission once (UAC): choose Yes'
  $script:LastInstallerExit = [long]0
  $failure = ''
  try {
    Install-Package "$($Item.msi)" @('/qn', '/norestart', '/L*v', ('"' + $msiLog + '"')) @('OpenJS Foundation') $true
  } catch {
    $failure = $_.Exception.Message
    Write-MethodFailure 'Node.js MSI' $failure
  }
  $code = [long]$script:LastInstallerExit
  $result.Code = $code
  Refresh-Path
  $answers = Get-NodeAnswers $folder
  $restart = ((Get-InstallerExitKind $code) -eq 'restart')
  if (-not $failure -and (Test-NodeAnswers $answers)) {
    $order = Compare-ToolVersion $answers.Node $to
    if ($null -ne $order -and $order -ge 0) {
      $result.Phase = if ($restart) { 'restart' } else { 'updated' }
      $result.Now = $answers.Node
      Remove-NodeSnapshot $snapshot
      Write-DoneRow "Node.js $($answers.Node) and npm $($answers.Npm) answer (updated from $from)"
      return $result
    }
    if ($restart) {
      $result.Phase = 'restart'
      $result.Now = $answers.Node
      Remove-NodeSnapshot $snapshot
      Write-Step "Node.js $to is installed; $($answers.Node) answers until Windows restarts"
      return $result
    }
  }
  if (Test-NodeAnswers $answers) {
    # Windows Installer ended without the new release, and the old one still answers: it is one transaction, so it was undone.
    $declined = [bool]($failure -match 'cancelled|declined|canceled' -or (Test-UacDeclined '' $code))
    $result.Phase = if ($declined) { 'declined' } else { 'kept' }
    $result.Now = $answers.Node
    Remove-NodeSnapshot $snapshot
    if ($declined) { Write-Step "Node.js $($answers.Node) is kept: the permission prompt was declined" }
    elseif ($code -eq 1618) { Write-Step "Node.js $($answers.Node) is kept: Windows Installer stayed busy (code 1618)" }
    elseif ($code -eq 1638) { Write-Step "Node.js $($answers.Node) is kept: a newer Node.js is already installed" }
    elseif ($failure) { Write-Step "Node.js $($answers.Node) is kept: the installer was undone ($failure)" }
    else { Write-Step "Node.js $($answers.Node) is kept: the installer ended with code $code" }
    return $result
  }
  # 4. Node.js does not answer: the way back, each step checked.
  Write-Step "Node.js does not answer (installer code $code): putting a working one back"
  Write-NodeUpgradeLog "node does not answer: node '$($answers.Node)' npm '$($answers.Npm)'"
  try {
    Restore-NodeSnapshot $snapshot $folder
    Refresh-Path
    $answers = Get-NodeAnswers $folder
    if ($answers.Node -and -not (Get-Command node.exe -ErrorAction SilentlyContinue)) { Add-UserPathEntry $folder; Refresh-Path }
    if (Test-NodeAnswers $answers) {
      $result.Phase = 'restored'
      $result.Now = $answers.Node
      Write-DoneRow "Node.js $($answers.Node) was put back and answers"
      return $result
    }
  } catch { Write-MethodFailure 'restoring the old Node.js folder' $_.Exception.Message }
  try {
    $script:CurrentTool = 'Node.js reinstall'
    if (Test-Path -LiteralPath "$($Item.msi)") {
      Write-Step 'installing the same checked Node.js release again'
      Install-Package "$($Item.msi)" @('/qn', '/norestart', '/L*v', ('"' + $msiLog + '"')) @('OpenJS Foundation') $true
    }
  } catch { Write-MethodFailure 'Node.js MSI (second run)' $_.Exception.Message }
  Refresh-Path
  $answers = Get-NodeAnswers $folder
  if (Test-NodeAnswers $answers) {
    $result.Phase = 'restored'
    $result.Now = $answers.Node
    Write-DoneRow "Node.js $($answers.Node) answers after the second run"
    return $result
  }
  try {
    Install-NodePerUserZip $to
    $zip = Get-NodeAnswers (Join-Path $(if ($env:LOCALAPPDATA) { $env:LOCALAPPDATA } else { Join-Path $env:USERPROFILE 'AppData\Local' }) 'Programs\nodejs')
    if ($zip.Node) {
      $result.Phase = 'bootstrapped'
      $result.Now = $zip.Node
      return $result
    }
  } catch { Write-MethodFailure 'Node.js per-user copy' $_.Exception.Message }
  $result.Phase = 'failed'
  $result.Now = ''
  return $result
}

# npm after Node.js: the release the decision named, by number. A failed install is undone: the global copy that npm wrote is
# removed, so the npm that ships inside the Node.js folder answers again.
function Invoke-NpmUpgrade($Item) {
  $result = @{ Phase = 'kept'; Code = 0; Now = "$($Item.from)" }
  $before = Get-Version 'npm.cmd' @('--version')
  if (-not $before) {
    Write-Step 'npm does not answer, so it is not updated'
    $result.Phase = 'failed'
    $result.Now = ''
    return $result
  }
  Write-Step "npm $before -> $($Item.to) (npm install --global npm@$($Item.to))"
  $saved = $global:LASTEXITCODE
  # A line npm writes to stderr must not end the pipeline under 'Stop' (Windows PowerShell 5.1 turns it into an error).
  $savedPreference = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try { & npm.cmd install --global "npm@$($Item.to)" --no-audit --no-fund *>> $script:UpgradeLog; $result.Code = $LASTEXITCODE } catch { $result.Code = -1 } finally { $ErrorActionPreference = $savedPreference; $global:LASTEXITCODE = $saved }
  Write-NodeUpgradeLog "npm install --global npm@$($Item.to) exit $($result.Code)"
  Refresh-Path
  $now = Get-Version 'npm.cmd' @('--version')
  if ($now -and (Test-SupportedVersion $now "$($Item.to)")) {
    $result.Phase = 'updated'
    $result.Now = $now
    Write-DoneRow "npm $now answers (updated from $before)"
    return $result
  }
  if (-not $now) {
    $global = Join-Path $env:APPDATA 'npm'
    foreach ($leftover in @((Join-Path $global 'node_modules\npm'), (Join-Path $global 'npm'), (Join-Path $global 'npm.cmd'), (Join-Path $global 'npm.ps1'))) {
      Remove-Item -LiteralPath $leftover -Recurse -Force -ErrorAction SilentlyContinue
    }
    $now = Get-Version 'npm.cmd' @('--version')
    Write-Step 'the npm update did not finish; the npm of the Node.js folder answers'
    $result.Phase = if ($now) { 'restored' } else { 'failed' }
  } else {
    $result.Phase = 'kept'
  }
  $result.Now = "$now"
  return $result
}

# The visible window setup starts when it ends (-NodeUpgradeState <file>). It says what it does, waits for the setup that started
# it, runs the safe upgrade of each item in the file, writes one result line per item, and ends with one line that names the way
# back when Node.js does not answer. The window stays open (powershell -NoExit) so the lines can be read.
function Invoke-NodeUpgradeHelper([string]$StateFile) {
  $state = $null
  try { $state = Get-Content -LiteralPath $StateFile -Raw -Encoding UTF8 | ConvertFrom-Json } catch { }
  if (-not $state -or -not $state.items) {
    Write-NodeNote "the Node.js update file $StateFile could not be read; nothing was changed. Run scripts\update-node.cmd" Red
    Remove-Item -LiteralPath $script:UpgradeLock -Force -ErrorAction SilentlyContinue
    return 1
  }
  try { $Host.UI.RawUI.WindowTitle = 'FRIDAY - Node.js update' } catch { }
  try { Set-Content -LiteralPath $script:UpgradeLock -Value $PID } catch { }
  Write-NodeUpgradeLog 'update of the running tools started'
  Write-Step 'FRIDAY Node.js update'
  Write-Step ('This window updates: ' + ((@($state.items) | ForEach-Object { "$($_.label) $($_.from) -> $($_.to)" }) -join ' and '))
  Write-Step 'The installer was downloaded and checked while setup ran'
  Write-Step 'It runs as ONE Windows Installer upgrade, with ONE prompt: choose Yes'
  Write-Step 'The old Node.js is copied aside and put back if node does not answer'
  Write-Step "If anything goes wrong, $($script:NodeRecoveryHint) installs it again"
  foreach ($id in @($state.waitPids)) {
    $other = Get-Process -Id ([int]$id) -ErrorAction SilentlyContinue
    if ($other -and [int]$id -ne $PID) {
      Write-Step "waiting for the setup that started this window to end (process $id)"
      try { Wait-Process -Id ([int]$id) -Timeout 900 -ErrorAction SilentlyContinue } catch { }
    }
  }
  Refresh-Path
  $code = 0
  foreach ($item in @($state.items)) {
    $r = $null
    try {
      if ("$($item.label)" -eq 'Node.js') { $r = Invoke-NodeUpgrade $item }
      elseif ("$($item.label)" -eq 'npm') { $r = Invoke-NpmUpgrade $item }
    } catch {
      Write-MethodFailure "$($item.label) update" $_.Exception.Message
      $r = @{ Phase = 'failed'; Code = -1; Now = '' }
    }
    if ($r) {
      Write-NodeUpgradeResult "$($item.label)" "$($item.from)" "$($item.to)" $r.Code "$($r.Now)" "$($r.Phase)"
      if ($r.Phase -eq 'failed') { $code = 1 }
    }
  }
  Remove-Item -LiteralPath $script:UpgradeLock -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $StateFile -Force -ErrorAction SilentlyContinue
  $null = Write-NodeFinalLine
  Write-Step 'You can close this window. Open a new terminal to use the new version.'
  return $code
}

# A sentence of the Node.js update in the colour of its meaning, wrapped to the console like every other line.
function Write-NodeNote([string]$Text, [string]$Color) {
  foreach ($part in (Format-Wrapped '[FRIDAY] ' $Text (Get-LineWidth))) { Write-Host $part -ForegroundColor $Color }
}

# The last line of every Node.js update: whether Node.js answers, and if it does not, the one command that works without npm.
function Write-NodeFinalLine {
  Refresh-Path
  $now = Get-Version 'node.exe' @('--version')
  if ($now) {
    Write-NodeNote "Node.js $now answers. If npm is ever 'not recognized', run $($script:NodeRecoveryHint)." Green
    return $true
  }
  Write-NodeNote "Node.js is NOT installed on this PC. Run $($script:NodeRecoveryHint): it installs Node.js again." Red
  return $false
}

# `scripts\update-node.cmd`: install, repair or update ONLY Node.js. No Node.js and no npm are needed to run it.
function Invoke-NodeUpdateByHand {
  Write-Step 'Node.js: install, repair or update (this needs no Node.js and no npm)'
  Refresh-Path
  $line = "$($Versions.nodeLine)".Trim()
  $target = Get-NodeTargetVersion
  if (-not $target) {
    $target = "$($Versions.nodeMinimum)"
    Write-Step "the newest $line Node.js could not be read: the floor $target is used"
  }
  $folder = Get-NodeMsiFolder
  $now = Get-Version 'node.exe' @('--version')
  $nowNpm = Get-Version 'npm.cmd' @('--version')
  $npmOk = [bool]$nowNpm
  if ($now -and (Test-SupportedVersion $now "$($Versions.nodeMinimum)") -and $npmOk) {
    $order = Compare-ToolVersion $target $now
    if ($null -eq $order -or $order -le 0) {
      Write-DoneRow "Node.js $now and npm $nowNpm answer and are the newest of the $line line - nothing to do"
      return 0
    }
    $path = ''
    try { $path = "$((Get-Command node.exe -ErrorAction Stop).Source)" } catch { }
    if (-not $folder -or -not $path -or -not $path.StartsWith($folder, [StringComparison]::OrdinalIgnoreCase)) {
      Write-Step "Node.js $now at $path is not the installer copy: kept"
      Write-Step "For a machine copy install the MSI from nodejs.org/en/download"
      return 0
    }
    Write-Step "Node.js $now is supported; $target is newest: updating it safely"
    try {
      $staged = Get-VerifiedNodeInstaller $target
    } catch {
      Write-MethodFailure 'Node.js installer' $_.Exception.Message
      Write-Step "Node.js $now is kept (nothing was changed)"
      return 0
    }
    $item = @{ label = 'Node.js'; from = $now; to = $target; folder = $folder; msi = $staged.Path; sha256 = $staged.Sha256 }
    $r = Invoke-NodeUpgrade $item
    $null = Write-NodeFinalLine
    return $(if ($r.Phase -eq 'failed') { 1 } else { 0 })
  }
  # Missing, not answering, below the floor, or npm gone: the checked installer of the line is run (a Windows Installer upgrade
  # over whatever is there), then the floor, then the per-user zip.
  if ($now) {
    Write-Step "Node.js $now / npm $nowNpm do not answer well: installing $target"
  }
  else { Write-Step "Node.js is not installed (or does not answer): installing Node.js $target" }
  $script:CurrentTool = 'Node.js'
  $done = $false
  foreach ($version in @($target, "$($Versions.nodeMinimum)" | Select-Object -Unique)) {
    try {
      $staged = Get-VerifiedNodeInstaller $version
      Install-Package $staged.Path @('/qn', '/norestart') @('OpenJS Foundation') $true
      Refresh-Path
      if (Get-Version 'node.exe' @('--version')) { $done = $true; break }
    } catch {
      Write-MethodFailure "Node.js $version MSI" $_.Exception.Message
    }
  }
  if (-not $done) {
    try { Install-NodePerUserZip $target } catch { Write-MethodFailure 'Node.js per-user copy' $_.Exception.Message }
  }
  return $(if (Write-NodeFinalLine) { 0 } else { 1 })
}

function Write-RunningToolNote([string]$Label, [string]$Installed, [string]$Latest, [string]$Command) {
  if (-not $Installed -or -not $Latest) { return }
  $order = Compare-ToolVersion $Latest $Installed
  if ($null -eq $order) {
    Write-Step "$Label $Installed cannot be compared with '$Latest'; kept"
    return
  }
  try {
    if ($order -gt 0) {
      if ($ToolchainOnly) {
        # The build runs on this Node.js and starts no background helper, so nothing is installed after it ends.
        Write-Step "$Label $Installed is used as it is for this build ($Latest is out)"
        Write-Step "scripts\update-node.cmd installs the newer Node.js safely"
        return
      }
      Write-Step "$Label $Latest is installed safely after setup; $Installed is used"
      $script:RunningUpgrades.Add(@{ Label = $Label; Installed = $Installed; Latest = $Latest; Command = $Command }) | Out-Null
    }
  } catch { }
}

# The helper from the last setup may still be running its update: starting another run underneath it would use half-replaced
# files. A setup that runs under a node.exe (npm run setup) cannot wait, because that node.exe is a file the helper replaces: it
# says the window is still open and ends (75). A setup started by scripts\setup-windows.cmd holds no node.exe and waits (15 minutes).
# When the update did not finish and Node.js is gone, the result is read here WITHOUT node.exe and Node.js is installed again.
function Wait-RunningToolsUpgrade {
  if (Test-Path -LiteralPath $script:UpgradeLock) { Wait-RunningToolsHelper }
  # A window that was open before the update sees the old PATH: the real one is read before saying Node.js is gone.
  Refresh-Path
  if (Get-Command node.exe -ErrorAction SilentlyContinue) {
    # Whether the last helper's update took effect is said once, from its result file.
    try { & node.exe (Join-Path $Root 'scripts\running-tools-upgrade.cjs') --report } catch { }
    return
  }
  # No node.exe: the result file is read here, and what is still open is said.
  $lines = @()
  try { if (Test-Path -LiteralPath $script:UpgradeResult) { $lines = @(Get-Content -LiteralPath $script:UpgradeResult) } } catch { }
  foreach ($row in $lines) {
    $f = "$row".Trim().Split('|')
    if ($f.Count -ge 5) {
      $phase = if ($f.Count -ge 6) { $f[5] } else { 'unknown' }
      Write-Step "last update of $($f[0]) $($f[1]) -> $($f[2]): $phase, now $($f[4])"
    }
  }
  if ($lines.Count -gt 0) { Remove-Item -LiteralPath $script:UpgradeResult -Force -ErrorAction SilentlyContinue }
  if ($lines.Count -gt 0 -or (Test-Path -LiteralPath $script:NodeStateFile)) {
    Write-Step 'Node.js is gone after the last update, so it is installed again now'
    Write-Step "$($script:NodeRecoveryHint) does the same without npm"
    Remove-Item -LiteralPath $script:NodeStateFile -Force -ErrorAction SilentlyContinue
  }
}

function Wait-RunningToolsHelper {
  $pending = 0
  try { $pending = [int]((Get-Content -LiteralPath $script:UpgradeLock -Raw).Trim()) } catch { }
  $process = $null
  $lockAge = 0
  try { $lockAge = ((Get-Date) - (Get-Item -LiteralPath $script:UpgradeLock).LastWriteTime).TotalSeconds } catch { }
  # A lock older than 15 minutes is stale (the same rule as scripts\running-tools-upgrade.cjs): a window kept open by a helper that
  # failed does not stop a later setup.
  if ($pending -gt 0 -and $pending -ne $PID -and $lockAge -lt 900) { $process = Get-Process -Id $pending -ErrorAction SilentlyContinue }
  if ($process -and $process.ProcessName -match 'powershell|pwsh') {
    if (Test-RunningUnderNode) {
      Write-Step 'the Node.js / npm update window of the last setup is still open'
      Write-Step 'answer its Windows prompt and wait until it says it is done'
      Write-Step 'This setup runs under npm (a node.exe) that update replaces: no waiting'
      Write-Step 'Run npm run setup again afterwards, or scripts\setup-windows.cmd'
      exit 75
    }
    Write-Step "the Node.js / npm update window is still open: waiting up to 15 min"
    Write-Step "log: $($script:UpgradeLog)"
    # The helper window stays open (-NoExit) after it is done, so its process never ends: the wait ends when the helper removes
    # its lock (or dies, or 15 minutes pass).
    $deadline = (Get-Date).AddSeconds(900)
    while ((Test-Path -LiteralPath $script:UpgradeLock) -and (Get-Process -Id $pending -ErrorAction SilentlyContinue) -and ((Get-Date) -lt $deadline)) { Start-Sleep -Seconds 1 }
  }
  Remove-Item -LiteralPath $script:UpgradeLock -Force -ErrorAction SilentlyContinue
}

# This process and the processes that started it and only wait for it (npm, the cmd.exe that runs the script).
function Get-WaitIds {
  $ids = @($PID)
  try {
    $current = $PID
    for ($depth = 0; $depth -lt 6; $depth++) {
      $row = Get-CimInstance Win32_Process -Filter "ProcessId=$current" -ErrorAction Stop
      $parent = [int]$row.ParentProcessId
      if ($parent -le 0) { break }
      $up = Get-CimInstance Win32_Process -Filter "ProcessId=$parent" -ErrorAction Stop
      if (-not $up) { break }
      $line = "$($up.CommandLine)"
      $waits = ($up.Name -ieq 'node.exe') -or (($up.Name -ieq 'cmd.exe') -and ($line -match '\s/c\s'))
      if (-not $waits) { break }
      $ids += $parent
      $current = $parent
    }
  } catch { }
  return $ids
}

# Starts the safe upgrade of a newer Node.js and npm once this setup has ended (see "the safe Node.js upgrade" above). Everything
# that can be done without touching the installed copy is done HERE, while setup runs: the installer is downloaded and checked
# (SHA-256 against nodejs.org, signature) and the state file the helper reads is written. The helper is a VISIBLE window, never a
# hidden one: it asks Windows for permission once, and says what it does. Nothing changes while this setup runs. A copy that is
# not the Node.js installer's (nvm, a zip), a failed check, a console that is not interactive, or
# FRIDAY_SETUP_UPDATE_RUNNING_TOOLS=0 leave the installed copy as it is and name scripts\update-node.cmd in the closing block.
function Start-RunningToolUpgrades {
  if ($script:RunningUpgrades.Count -eq 0) { return }
  $started = $false
  $queue = New-Object System.Collections.Generic.List[object]
  $left = New-Object System.Collections.Generic.List[object]
  $switchedOff = ("$env:FRIDAY_SETUP_UPDATE_RUNNING_TOOLS".Trim() -eq '0')
  $interactive = ((Test-LiveConsole) -and [Environment]::UserInteractive)
  # Under npm run build:win the build waits for the helper while the helper waits for the build's own cmd.exe and npm: neither could
  # end first. The Node.js update is then left for scripts\update-node.cmd (the follow-up below names it).
  $underBuild = (("$env:FRIDAY_RUN_BY" -eq 'build') -and (@(Get-WaitIds).Count -gt 1))
  if (-not $switchedOff -and -not $underBuild -and $interactive) {
    foreach ($item in $script:RunningUpgrades.ToArray()) {
      if ($item.Label -ne 'Node.js') { $queue.Add(@{ label = "$($item.Label)"; from = "$($item.Installed)"; to = "$($item.Latest)"; folder = ''; msi = ''; sha256 = '' }); continue }
      $folder = Get-NodeMsiFolder
      $path = ''
      try { $path = "$((Get-Command node.exe -ErrorAction Stop).Source)" } catch { }
      if (-not $folder -or -not $path -or -not $path.StartsWith($folder, [StringComparison]::OrdinalIgnoreCase)) {
        Add-FollowUp "Node.js $($item.Latest) is out (you have $($item.Installed) at $path, which is not the Node.js installer's copy). It is kept as it is: update it the way you installed it, or run scripts\update-node.cmd for a machine copy"
        $left.Add($item)
        continue
      }
      try {
        $staged = Get-VerifiedNodeInstaller "$($item.Latest)"
        $queue.Add(@{ label = 'Node.js'; from = "$($item.Installed)"; to = "$($item.Latest)"; folder = $folder; msi = "$($staged.Path)"; sha256 = "$($staged.Sha256)" })
      } catch {
        Write-MethodFailure 'Node.js installer download and check' $_.Exception.Message
        Add-FollowUp "Node.js $($item.Latest) is out (you have $($item.Installed)). The installer could not be downloaded and checked, so Node.js $($item.Installed) is kept as it is. To update it safely later run scripts\update-node.cmd"
        $left.Add($item)
      }
    }
    foreach ($item in $left) { $script:RunningUpgrades.Remove($item) | Out-Null }
    if ($queue.Count -gt 0) {
      try {
        $state = @{ waitPids = @(Get-WaitIds); items = @($queue.ToArray()) }
        $json = ($state | ConvertTo-Json -Depth 5)
        [IO.File]::WriteAllText($script:NodeStateFile, $json, (New-Object Text.UTF8Encoding $false))
        Remove-Item -LiteralPath $script:UpgradeResult -Force -ErrorAction SilentlyContinue
        # The lock exists BEFORE the helper starts (it holds this setup's own id, which is alive), so a command that starts in the
        # gap sees it; the helper's own id replaces it as soon as the window is up.
        Set-Content -LiteralPath $script:UpgradeLock -Value $PID
        $helperArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-NoExit', '-File', ('"' + $PSCommandPath + '"'), '-NodeUpgradeState', ('"' + $script:NodeStateFile + '"'))
        $helper = Start-Process -FilePath 'powershell.exe' -ArgumentList $helperArgs -PassThru
        if ($helper) {
          Set-Content -LiteralPath $script:UpgradeLock -Value $helper.Id
          $started = $true
          $names = ($queue | ForEach-Object { "$($_.label) $($_.from) -> $($_.to)" }) -join ' and '
          Write-Step "${names}: a Node.js update window opens when this setup has ended"
          Write-Step 'The installer was checked first; the installed copy is never uninstalled'
          Write-Step 'The window asks Windows for permission ONCE (choose Yes) and upgrades'
          Write-Step 'Then it checks that node and npm answer'
          Write-Step 'If they do not answer, the old copy is put back'
          Write-Step 'The next npm command says it is still open, or what it did'
          Write-Step 'Open a new terminal after it to use the new version'
          Write-Step "Log: $($script:UpgradeLog)"
        }
      } catch {
        Write-MethodFailure 'Node.js / npm update window' $_.Exception.Message
        Remove-Item -LiteralPath $script:UpgradeLock -Force -ErrorAction SilentlyContinue
      }
    }
  }
  if (-not $started) {
    foreach ($item in $script:RunningUpgrades.ToArray()) {
      Add-FollowUp "$($item.Label) $($item.Latest) is out (you have $($item.Installed)). It is kept as it is and keeps working. To update it safely run: $($item.Command)"
    }
  }
}

function Show-NodeAndNpmLatest {
  # The newest Node.js (of the line this app is built on) and npm were read once in step 1 and recorded in the setup ledger (Ensure-Tool printed
  # the one line per tool); this reads that record (scripts\toolchain-newest.cjs asks nobody a second time in a run) and queues only
  # a supported copy that has a newer release. A copy below its floor was installed in step 1 and is not queued.
  foreach ($row in @(
      @{ Item = 'node'; Label = 'Node.js'; Command = 'node.exe'; Upgrade = 'scripts\update-node.cmd' },
      @{ Item = 'npm'; Label = 'npm'; Command = 'npm.cmd'; Upgrade = 'npm install --global npm@latest' }
    )) {
    $installed = Get-Version $row.Command @('--version')
    $decision = Get-ToolDecision $row.Item $installed (Get-ToolPath $row.Item $row.Command) '' ''
    if (-not $decision) { continue }
    Write-ToolDecisionNote $decision
    if ($decision.action -eq 'update' -and "$($decision.newest)" -match '^\d+(\.\d+){1,3}$') {
      Write-RunningToolNote $row.Label $installed $decision.newest $row.Upgrade
    }
  }
}

# The training kit is step 10 (the last download, after everything the app needs to run). scripts\setup-training.cjs decides what is built
# (R10, capability-driven): the Lite kit on every PC with 2.2 GB free; voice and memory (CPU torch) with 16 GB of memory and
# 25 GB free; the brain environment on an NVIDIA card with 6 GB or more video memory and 60 GB free; LLaMA-Factory with 12 GB
# of video memory and 80 GB free. -Training or FRIDAY_SETUP_TRAINING=1 forces the Full kit and FRIDAY_SETUP_TRAINING=0 turns it
# off. It builds under <FRIDAY_ROOT>\training\envs and writes its own run tally: one row per environment it builds; one this
# PC does not qualify for is not part of its plan and has no row. A failure is a notice and setup carries on; a checkout
# without the script is one skipped row.
function Get-FridayRootPath {
  if ($env:FRIDAY_ROOT) { return "$env:FRIDAY_ROOT" }
  try {
    # Node writes the root as Base64 of its UTF-8 bytes: a folder under a Hindi or accented user name must not be decoded
    # with the console's code page (PowerShell 5.1 reads native output with [Console]::OutputEncoding).
    $encoded = (& node.exe -p "Buffer.from(require('./scripts/friday-root.cjs').workspaceRootOrDev({record:false}).root,'utf8').toString('base64')" 2>$null | Out-String).Trim()
    if ($encoded -match '^[A-Za-z0-9+/]+={0,2}$') {
      $found = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($encoded)).Trim()
      if ($found) { return $found }
    }
  } catch { }
  return ''
}

# What waited for the end of the run (steps 6 and 7 wrote runtime\deferred-pulls.json: the GPU build of llama.cpp on a slow
# line, the larger chat model) comes last, after every download
# the app needs to run: each part is optional, and a failure is a notice with the one command that finishes it.
function Invoke-DeferredChatPulls {
  $record = Join-Path "$(Get-FridayRootPath)" 'runtime\deferred-pulls.json'
  if ($env:FRIDAY_DEFERRED_PULLS -and (Test-Path -LiteralPath $record)) {
    Write-Step 'Fetching what waited for the end of the run (optional)'
    & node.exe scripts\prefetch-models.cjs --phase deferred-pulls
    Assert-NotInterrupted
    $global:LASTEXITCODE = 0
  }
  Remove-Item Env:FRIDAY_DEFERRED_PULLS -ErrorAction SilentlyContinue
}

function Invoke-TrainingKit {
  $cli = Join-Path $PSScriptRoot 'setup-training.cjs'
  if (-not (Test-Path -LiteralPath $cli)) {
    Write-Step 'Training kit: scripts\setup-training.cjs is not in this checkout'
    Write-StageTally 'training-envs' 0 0 1 -Bytes 0 -SkipRows @('Training kit|scripts\setup-training.cjs is not in this checkout')
    return
  }
  $trainingSwitch = "$env:FRIDAY_SETUP_TRAINING".Trim()
  $how = ''
  if ($trainingSwitch -eq '0') { $how = ' (FRIDAY_SETUP_TRAINING=0: the Lite kit only)' }
  elseif ($trainingSwitch -eq '1') { $how = ' (forced by -Training or FRIDAY_SETUP_TRAINING=1)' }
  Write-Step "Building the training kit$how"
  $saved = $global:LASTEXITCODE
  $code = 1
  try {
    $trainingRoot = Get-FridayRootPath
    if ($trainingRoot) { & node.exe $cli --root $trainingRoot } else { & node.exe $cli }
    $code = $LASTEXITCODE
  } catch {
    $code = 1
  }
  # Ctrl+C in the training kit ends setup (exit 130), it is not a notice.
  if ($code -eq 130) { $global:LASTEXITCODE = 130; Assert-NotInterrupted }
  if ($code -ne 0) {
    Write-Notice 'The training environments could not be completed.' 'run npm run setup:training again, or look at FRIDAY > Install Manager.' (Get-NoticeId 'training kit') 'Training kit'
  } else {
    Clear-Notice (Get-NoticeId 'training kit')
  }
  $global:LASTEXITCODE = $saved
}

# ---------------------------------------------------------------- Visual C++ runtime
# The version of vcruntime140.dll (major.minor.build, for example 14.40.33810), or $null when it cannot be read.
function Get-VcRuntimeVersion([string]$Dll) {
  try {
    $info = (Get-Item -LiteralPath $Dll -ErrorAction Stop).VersionInfo
    if ($info.FileMajorPart -gt 0) { return ('{0}.{1}.{2}' -f $info.FileMajorPart, $info.FileMinorPart, $info.FileBuildPart) }
  } catch { }
  return $null
}

# winget is the App Installer package: it is not replaced from here (winget cannot update itself while it runs), but its version
# is read and compared with the newest release once per run, and an older one is named once with where the update comes from.
function Test-WingetFresh {
  if (-not (Get-Command winget.exe -ErrorAction SilentlyContinue)) { return }
  $installed = Get-Version 'winget.exe' @('--version')
  $decision = Get-ToolDecision 'winget' $installed (Get-ToolPath 'winget' 'winget.exe') '' ''
  if (-not $decision) { return }
  Write-ToolDecisionNote $decision
  if ($decision.action -eq 'update' -and $decision.newest) {
    Write-Step "winget $installed is older than $($decision.newest) - updating"
    # winget updates its own package (Microsoft.AppInstaller) from the winget source; the answer of that one call is what is said.
    $askedBefore = $script:UpdateWanted
    $script:UpdateWanted = $true
    try { Update-IfNewer 'winget' @('Microsoft.AppInstaller') 'winget.exe' @('--version') } finally { $script:UpdateWanted = $askedBefore }
    Refresh-Path
    $after = Get-Version 'winget.exe' @('--version')
    if ($after -and $installed -and ((Compare-ToolVersion $after $installed) -gt 0)) {
      Write-Step "winget $after installed and verified (was $installed)"
      Confirm-ToolInstalled 'winget' $after (Get-ToolPath 'winget' 'winget.exe')
    } else {
      Add-FollowUp "winget $installed is older than the newest App Installer $($decision.newest), and updating it from here did not change it. Update App Installer in the Microsoft Store (or from https://github.com/microsoft/winget-cli/releases) so winget reads the current package sources."
    }
  }
}

# ---------------------------------------------------------------- generic ensure
# True when a process that waits for this one (npm, the cmd.exe that runs the script) is a running node.exe.
function Test-RunningUnderNode {
  try {
    foreach ($id in @(Get-WaitIds | Where-Object { $_ -ne $PID })) {
      $process = Get-Process -Id $id -ErrorAction SilentlyContinue
      if ($process -and $process.ProcessName -ieq 'node') { return $true }
    }
  } catch { }
  return $false
}

# Step 1, one line per tool (Node.js and npm): the installed version, whether it is supported, the newest release (of the Node.js
# line this app is built on) read from the official source at the start of setup, and what happens to the installed copy. A
# supported copy is used and never uninstalled; a newer release is installed only by the safe upgrade after setup.
function Write-NodeToolLine([string]$Label, [string]$Found, [string]$Minimum, $Decision) {
  $on = if ($Label -eq 'Node.js' -and "$($Versions.nodeLine)") { " of the $($Versions.nodeLine) line" } else { '' }
  $line = "$Label $Found is installed and supported (minimum $Minimum)"
  if ($Decision -and "$($Decision.newest)") {
    $order = Compare-ToolVersion "$($Decision.newest)" $Found
    if ($null -ne $order -and $order -gt 0) {
      $off = ("$env:FRIDAY_SETUP_UPDATE_RUNNING_TOOLS".Trim() -eq '0') -or $ToolchainOnly
      $then = if ($off) { 'it is used as it is; update it with scripts\update-node.cmd' } else { 'it is used as it is and replaced safely after setup' }
      $line += "; newest$on is $($Decision.newest) - $then"
    } else {
      $line += "; newest$on is $($Decision.newest) - it is the newest, kept"
    }
  } else {
    $line += '; the newest release was not checked (offline, CI or FRIDAY_SETUP_UPDATE=0) - kept'
  }
  Write-Step $line
}

function Ensure-Tool(
  [string]$Label,
  [string]$Command,
  [string[]]$VersionArguments,
  [string]$MinimumVersion,
  [System.Collections.IDictionary[]]$Methods,
  [string[]]$UpdateIds = @(),
  [bool]$Blocking = $true,
  [string]$Item = '',
  [string]$Series = ''
) {
  $found = Get-Version $Command $VersionArguments
  $removedBy = ''
  # The run's one version check: the newest stable from the official source against what is installed (by number). The floor
  # (MinimumVersion) only says "cannot run at all"; an installed copy above it is still updated when a newer release exists.
  $decision = $null
  if ($found -and $Item) { $decision = Get-ToolDecision $Item $found (Get-ToolPath $Item $Command) $MinimumVersion $Series }
  $mustImprove = $false
  if (Test-SupportedVersion $found $MinimumVersion) {
    Write-ToolDecisionNote $decision
    # Node.js and npm run this very setup: a newer release is named by Show-NodeAndNpmLatest and installed after it, not here.
    if (-not $decision -or $decision.action -ne 'update' -or $Item -eq 'node' -or $Item -eq 'npm') {
      if ($Item -eq 'node' -or $Item -eq 'npm') {
        # One line per tool: what is installed, the newest release read from the official source, and what happens to it.
        Write-NodeToolLine $Label $found $MinimumVersion $decision
      } else {
        Write-Step "$Label $found is supported (minimum $MinimumVersion) - detected, kept"
      }
      $script:ToolsKept++
      Clear-Notice (Get-NoticeId $Label)
      if ($decision -and "$($decision.note)" -match 'could not be read') {
        # The newest release could not be read: no update method runs and nothing is named as checked, so step 3 asks again.
      } elseif ($decision) {
        # Read and compared: step 3 does not ask again (the ledger holds the answer).
        Set-ToolChecked $Label $false $true
      } else {
        Update-IfNewer $Label $UpdateIds $Command $VersionArguments
      }
      return
    }
    Write-Step "$Label $found is older than the newest $($decision.newest) - updating"
    if (Get-Command winget.exe -ErrorAction SilentlyContinue) {
      $askedBefore = $script:UpdateWanted
      $script:UpdateWanted = $true
      try { Update-IfNewer $Label $UpdateIds $Command $VersionArguments } finally { $script:UpdateWanted = $askedBefore }
    }
    Refresh-Path
    $after = Get-Version $Command $VersionArguments
    if ($after -and ((Compare-ToolVersion $after $found) -gt 0)) {
      Write-Step "$Label $after installed and verified (was $found)"
      $script:ToolsInstalled++
      Clear-Notice (Get-NoticeId $Label)
      Set-ToolChecked $Label $true
      Confirm-ToolInstalled $Item $after (Get-ToolPath $Item $Command)
      return
    }
    if (-not $after -and $script:ToolVanished) {
      # The update removed the tool and could not put it back: nothing is installed now, so the install methods below run as for
      # a missing tool, and the closing text says what happened (never "$found is installed").
      $removedBy = "$found"
      $script:ToolVanished = ''
      Write-Step "$Label $removedBy was removed by its update: installing it again"
      $found = $null
    } else {
      $mustImprove = $true
      Write-Step "$Label is still $found - trying the official downloads"
    }
  } elseif ($found) {
    Write-Step "$Label $found is below $MinimumVersion - installing the latest stable"
    if ($Command -eq 'node.exe' -and (Test-RunningUnderNode)) {
      # The npm command that started this setup is a running node.exe: the installer may be unable to replace it.
      Write-Step 'This setup runs under a live node.exe (npm); Windows may keep that file'
      Write-Step 'No new version? Open a NEW window, run setup-windows.cmd again'
    }
  } else {
    Write-Step "$Label not found - installing the latest stable release"
  }
  # An update of the installed series: only methods that can produce a newer release of that series run. A method of
  # another series (a Series key on the method) can never satisfy it and is not run.
  $updateSeries = if ($mustImprove -and $found -match '^(\d+\.\d+)\.') { $Matches[1] } else { '' }
  $script:ToolMustImprove = [bool]$mustImprove
  $script:ToolInstalledVersion = if ($mustImprove) { "$found" } else { '' }
  $script:ToolUpdateSeries = if ($Item -eq 'python') { $updateSeries } else { '' }
  # What the methods failed with: a failure that is only "the network did not answer" or "nothing newer exists" is told once below.
  $networkFailures = 0
  $notNewerFailures = 0
  $otherFailures = 0
  foreach ($method in $Methods) {
    if ($updateSeries -and $method.Series -and "$($method.Series)" -ne $updateSeries) { continue }
    # A winget method whose catalogue holds nothing newer than the installed copy is not run (one line, no failure row).
    if ($mustImprove -and $method.WingetId -and (Test-WingetNothingNewer $Label "$($method.WingetId)" "$found")) { $notNewerFailures++; continue }
    $script:CurrentTool = $Label
    Write-Step "$Label - trying $($method.Label)"
    try {
      & $method.Action
      Refresh-Path
      $verified = Get-Version $Command $VersionArguments
      # An update counts only when the version that answers is newer than the one it started from.
      $improved = (-not $mustImprove) -or ($verified -and ((Compare-ToolVersion $verified $found) -gt 0))
      if ((Test-SupportedVersion $verified $MinimumVersion) -and $improved) {
        $script:ToolMustImprove = $false
        $script:ToolUpdateSeries = ''
        Write-Step "$Label $verified installed and verified via $($method.Label)"
        $script:ToolsInstalled++
        Clear-Notice (Get-NoticeId $Label)
        Confirm-ToolInstalled $Item $verified (Get-ToolPath $Item $Command)
        return
      }
      $why = if ($mustImprove -and $verified -and (Test-SupportedVersion $verified $MinimumVersion)) { "the version that answers is still $verified" } else { "found '$verified', minimum $MinimumVersion" }
      $otherFailures++
      Write-MethodFailure $method.Label "verification failed ($why)"
    } catch {
      $reason = $_.Exception.Message
      if ($mustImprove -and (Test-NetworkReason $reason)) { $networkFailures++ }
      elseif ($mustImprove -and $reason -match 'is not newer than the installed|winget has nothing newer') { $notNewerFailures++ }
      else { $otherFailures++; Write-MethodFailure $method.Label $reason }
    }
  }
  $script:ToolMustImprove = $false
  $script:ToolInstalledVersion = ''
  $script:ToolUpdateSeries = ''
  if ($mustImprove -and $otherFailures -eq 0 -and ($networkFailures + $notNewerFailures) -gt 0) {
    $script:ToolsKept++
    Clear-Notice (Get-NoticeId $Label)
    if ($networkFailures -eq 0) {
      # Every method said the newest stable release is not newer than this copy: it is the newest.
      Write-Step "$Label $found is already the newest stable release - kept"
      Set-ToolChecked $Label $false $true
    } else {
      # The network did not answer: one line, no notice, and the tool is not named as checked (the next run asks again).
      Write-Step "$Label $found - could not check for newer versions (network)"
      Write-Step 'The installed, supported version stays; the next run asks again'
    }
    return
  }
  # An update that no method could finish leaves the working copy in place: a notice, never a stop.
  if ($mustImprove) {
    Stop-OrNotice "$Label $found is installed, but the newest release $($decision.newest) could not be installed by any official method. Update it from the official source (see INSTALL.md) and run setup again." '' (Get-NoticeId $Label) $Label
    return
  }
  # Node.js, npm and Python stop the setup (the build cannot run without them); the rest is a notice.
  $message = "$Label could not be installed by any official method. Install it manually from the official source (see INSTALL.md) and run setup again."
  if ($removedBy) {
    $message = "$Label $removedBy was removed by its update and could not be installed again by any official method, so it is NOT installed now. Install it from the official source (see INSTALL.md) and run setup again."
    if ($Command -eq 'node.exe') { $message += " Without Node.js npm does not start: run $($script:NodeRecoveryHint)." }
  }
  if ($Command -eq 'node.exe' -and $found) {
    $message += " If an installer reported success, Windows is still holding the old node.exe that runs this setup: open a new window (or restart Windows) and run scripts\setup-windows.cmd again."
  }
  if ($Blocking) { throw $message }
  Stop-OrNotice $message '' (Get-NoticeId $Label) $Label
}

# A click inside a Windows console turns on text selection (QuickEdit) and freezes the program that is printing
# until a key is pressed, so a setup that downloads for minutes looks stuck. QuickEdit is switched off for the
# length of the setup and the previous console mode is put back at the end. Best effort: no console, no change.
function Disable-ConsoleQuickEdit([switch]$LoadOnly) {
  try {
    if (-not ('FridayConsoleMode' -as [type])) {
      Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FridayConsoleMode {
  [DllImport("kernel32.dll")] static extern IntPtr GetConsoleWindow();
  public static long Window() { return (long)GetConsoleWindow(); }
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr GetStdHandle(int nStdHandle);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool GetConsoleMode(IntPtr handle, out uint mode);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetConsoleMode(IntPtr handle, uint mode);
  public static long DisableQuickEdit() {
    IntPtr handle = GetStdHandle(-10);
    uint mode;
    if (!GetConsoleMode(handle, out mode)) return -1;
    uint next = (mode | 0x80u) & ~0x40u;
    if (next == mode) return -1;
    return SetConsoleMode(handle, next) ? (long)mode : -1;
  }
  public static void Restore(long mode) {
    if (mode < 0) return;
    SetConsoleMode(GetStdHandle(-10), (uint)mode);
  }
}
'@
    }
    if ($LoadOnly) { return -1 }
    return [FridayConsoleMode]::DisableQuickEdit()
  } catch {
    return -1
  }
}

function Restore-ConsoleQuickEdit([long]$Mode) {
  try {
    if ($Mode -ge 0 -and ('FridayConsoleMode' -as [type])) { [FridayConsoleMode]::Restore($Mode) }
  } catch {
    # The console mode is a convenience; a failure here changes nothing for the setup.
  }
}

# `-QuickEdit off|restore`: the same switch for another program that owns this console (scripts\build-windows.cmd and
# `npm run doctor`). The mode before is kept in a file named after this console window, so `restore` in a later
# powershell.exe finds it; nothing else is done and the exit code is 0. Best effort: no console means no change.
function Set-ConsoleQuickEditSwitch([string]$Mode) {
  try {
    $previous = -1
    if ($Mode -eq 'off') {
      $previous = Disable-ConsoleQuickEdit
    } else {
      $null = Disable-ConsoleQuickEdit -LoadOnly
    }
    if (-not ('FridayConsoleMode' -as [type])) { return }
    $window = [FridayConsoleMode]::Window()
    if ($window -eq 0) { return }
    $file = Join-Path ([IO.Path]::GetTempPath()) ('friday-quickedit-{0}.txt' -f $window)
    if ($Mode -eq 'off') {
      if ($previous -ge 0) { Set-Content -LiteralPath $file -Value "$previous" -Encoding ASCII }
    } elseif (Test-Path -LiteralPath $file) {
      $saved = [long]((Get-Content -LiteralPath $file -Raw).Trim())
      Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
      Restore-ConsoleQuickEdit $saved
    }
  } catch {
    # A convenience: a failure changes nothing.
  }
}

# The console is prepared for the glyphs of the setup bars (best effort, never fatal): virtual terminal processing on the output
# handle, and the UTF-8 code page when the console understands escape sequences. The code page in force is handed to the child
# processes as FRIDAY_CODEPAGE (scripts\console-probe.cjs reads it: 65001 means the unicode bars), and both settings are put back
# at the end. A redirected output (a log file) is not touched.
function Initialize-ConsoleOutput {
  try {
    if ([Console]::IsOutputRedirected) { return $false }
    if (-not ('FridayConsoleOutput' -as [type])) {
      Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FridayConsoleOutput {
  [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int nStdHandle);
  [DllImport("kernel32.dll")] static extern bool GetConsoleMode(IntPtr handle, out uint mode);
  [DllImport("kernel32.dll")] static extern bool SetConsoleMode(IntPtr handle, uint mode);
  [DllImport("kernel32.dll")] static extern uint GetConsoleOutputCP();
  [DllImport("kernel32.dll")] static extern bool SetConsoleOutputCP(uint codePage);
  static uint modeBefore;
  static uint codePageBefore;
  static bool changedMode;
  static bool changedCodePage;
  public static uint CodePage() { return GetConsoleOutputCP(); }
  public static bool EnableVt() {
    IntPtr handle = GetStdHandle(-11);
    uint mode;
    if (!GetConsoleMode(handle, out mode)) return false;
    if ((mode & 4u) != 0) return true;
    modeBefore = mode;
    changedMode = SetConsoleMode(handle, mode | 4u);
    return changedMode;
  }
  public static bool Utf8() {
    codePageBefore = GetConsoleOutputCP();
    if (codePageBefore == 65001u) return true;
    changedCodePage = SetConsoleOutputCP(65001u);
    return changedCodePage;
  }
  public static void Restore() {
    if (changedMode) SetConsoleMode(GetStdHandle(-11), modeBefore);
    if (changedCodePage) SetConsoleOutputCP(codePageBefore);
  }
}
'@
    }
    $env:FRIDAY_CODEPAGE = [string][FridayConsoleOutput]::CodePage()
    $script:ConsoleVt = [bool][FridayConsoleOutput]::EnableVt()
    if ($script:ConsoleVt -and "$env:FRIDAY_CODEPAGE" -ne '65001') {
      if ([FridayConsoleOutput]::Utf8()) { $env:FRIDAY_CODEPAGE = '65001' }
    }
    return $true
  } catch {
    return $false
  }
}

function Restore-ConsoleOutput {
  # A live host or a download board that was stopped with taskkill /F ran no exit hook: the cursor it hid and the colour it set
  # are put back here, on every way out of setup. Harmless when nothing was hidden.
  try {
    if ($script:ConsoleVt) { [Console]::Out.Write(([string][char]27) + '[0m' + ([string][char]27) + '[?25h') }
  } catch {
    # A closed console has nothing to restore.
  }
  try {
    if ('FridayConsoleOutput' -as [type]) { [FridayConsoleOutput]::Restore() }
  } catch {
    # The console look is a convenience; a failure here changes nothing for the setup.
  }
}

# A child that was stopped with Ctrl+C answers 130 (scripts\live-console.cjs, which printed the one line saying where setup
# continues). A step that turns a failed child into a notice must not carry on after it: this throws, and the catch block ends
# setup with exit 130.
function Assert-NotInterrupted {
  if ($global:LASTEXITCODE -eq 130) { throw 'stopped with Ctrl+C' }
}

# The names of the programs that run from a file below $Folder (a running FRIDAY or dev server holds files of node_modules open,
# and npm ci then fails with EBUSY or EPERM on every registry).
function Get-ProcessesUnder([string]$Folder) {
  $names = @()
  try {
    $prefix = [IO.Path]::GetFullPath($Folder).TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
    foreach ($candidate in @(Get-Process -ErrorAction SilentlyContinue)) {
      $path = ''
      try { $path = "$($candidate.Path)" } catch { }
      if ($path -and $candidate.Id -ne $PID -and $path.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { $names += $candidate.ProcessName }
    }
  } catch { }
  return @($names | Select-Object -Unique)
}

# A folder that a sync client (OneDrive, Dropbox, Google Drive) keeps in step locks files while npm and pip write thousands of them.
function Test-CloudSyncedPath([string]$Path) {
  return [bool]("$Path" -match '(?i)[\\/](OneDrive[^\\/]*|Dropbox|Google Drive|iCloudDrive)([\\/]|$)')
}

# The counts a stage wrote into its own run tally (<FRIDAY_ROOT>\runtime\setup-run.json, scripts\verified-stamp.cjs), or $null:
# the packs stage knows how many packs and wheels it fetched and how many it found whole.
function Get-StageTallyCounts([string]$Name) {
  $saved = $global:LASTEXITCODE
  try {
    $base = Get-FridayRootPath
    if (-not $base) { return $null }
    $file = Join-Path $base 'runtime\setup-run.json'
    if (-not (Test-Path -LiteralPath $file)) { return $null }
    $entry = (Get-Content -LiteralPath $file -Raw | ConvertFrom-Json).stages.$Name
    if (-not $entry -or -not $entry.counts) { return $null }
    return @{ installed = [int]$entry.counts.installed; kept = [int]$entry.counts.kept; skipped = [int]$entry.counts.skipped }
  } catch { return $null } finally { $global:LASTEXITCODE = $saved }
}

# Node.js and npm run every script of this setup, so they are made ready right after the PC check and before the plan:
# detected and kept when they meet the floors, installed from the official sources when missing (a real blocker when no
# method works). Step 1 reports them with the dependency install; their counts and notices are carried in
# $script:NodeRuntime* so that stage's tally holds them (the build, -ToolchainOnly, keeps them in the toolchain tally).
$script:NodeRuntimeInstalled = 0
$script:NodeRuntimeKept = 0
$script:NodeRuntimeNoticeBase = 0
function Initialize-NodeRuntime {
  $installedBefore = $script:ToolsInstalled
  $keptBefore = $script:ToolsKept
  $script:NodeRuntimeNoticeBase = $script:NoticeCount
  Ensure-Tool 'Node.js' 'node.exe' @('--version') $Versions.nodeMinimum @(
    @{ Label = 'official winget package (OpenJS.NodeJS.LTS)'; Action = { Install-NodeWinget } },
    @{ Label = 'official nodejs.org MSI download'; Action = { Install-NodeDirect } },
    @{ Label = 'official nodejs.org floor MSI (config/toolchain-versions.json)'; Action = { Install-NodeFloor } },
    @{ Label = 'official nodejs.org zip (per-user, no administrator)'; Action = { Install-NodePerUserZip } }
  ) @() $true 'node'
  Ensure-Tool 'npm' 'npm.cmd' @('--version') $Versions.npmMinimum @(
    @{ Label = 'npm bundled with the installed Node.js'; Action = { Refresh-Path } },
    @{ Label = 'official npm registry (npm install -g npm@latest)'; Action = {
        # The same limit as npm ci (no progress for 90 s, 20 minutes in all): exit 124 is a method failure.
        & node.exe (Join-Path $PSScriptRoot 'with-activity.cjs') --label 'npm install -g npm' --limit npm-ci -- npm.cmd install --global npm@latest --no-audit --no-fund
        if ($LASTEXITCODE -ne 0) { throw "npm exit code $LASTEXITCODE" }
      } }
  ) @() $true 'npm'
  $script:NodeRuntimeInstalled = $script:ToolsInstalled - $installedBefore
  $script:NodeRuntimeKept = $script:ToolsKept - $keptBefore
  if (-not $ToolchainOnly) {
    $script:ToolsInstalled = $installedBefore
    $script:ToolsKept = $keptBefore
  }
}

# The NVIDIA display driver (scripts\ensure-gpu-driver.cjs): installed only for an NVIDIA card whose driver is missing or below the
# floor, on a PC that is not an OEM laptop, in an administrator window, on an open line. Everything else is one true notice with the
# vendor page; a driver never stops setup (FRIDAY_SETUP_STRICT=1 does). Exit 10 = installed, Windows needs a restart; 20 = notice.
function Install-GpuDriver {
  if ($ToolchainOnly) { return }
  if (-not (Get-Command node.exe -ErrorAction SilentlyContinue)) { return }
  $resultFile = Join-Path ([IO.Path]::GetTempPath()) ("friday-gpu-driver.$PID.json")
  try {
    $admin = if (Test-Administrator) { '1' } else { '0' }
    & node.exe scripts\ensure-gpu-driver.cjs --admin $admin --result $resultFile
    $code = $LASTEXITCODE
    $result = $null
    if (Test-Path -LiteralPath $resultFile) { try { $result = Get-Content -LiteralPath $resultFile -Raw | ConvertFrom-Json } catch { } }
    if ($code -eq 10) {
      Set-RestartWanted 'the NVIDIA display driver' 3010
      Clear-Notice 'runtime:gpu-driver'
    } elseif ($code -eq 20 -and $result -and $result.line) {
      Stop-OrNotice "$($result.line)" '' 'runtime:gpu-driver' 'NVIDIA display driver'
    } else {
      Clear-Notice 'runtime:gpu-driver'
    }
  } catch {
    Write-Notice "The display-driver step could not run: $($_.Exception.Message)" '' 'runtime:gpu-driver' 'NVIDIA display driver'
  } finally {
    Remove-Item -LiteralPath $resultFile -Force -ErrorAction SilentlyContinue
    $global:LASTEXITCODE = 0
  }
}

# -QuickEdit off|restore: only this switch of the current console, no setup work (see the param block).
if ($QuickEdit) {
  Set-ConsoleQuickEditSwitch $QuickEdit
  exit 0
}
# -NodeUpgradeState <file>: the visible helper window of the safe Node.js upgrade, and -UpdateNode: the same upgrade by hand
# (scripts\update-node.cmd). Neither runs the setup steps.
if ($NodeUpgradeState -or $UpdateNode) {
  $script:ConsoleOutputPrepared = Initialize-ConsoleOutput
  $helperCode = 1
  # A click in this window starts text selection and freezes the output (and so the checks after the installer): off, like setup.
  $helperQuickEdit = Disable-ConsoleQuickEdit
  try {
    $helperCode = if ($NodeUpgradeState) { Invoke-NodeUpgradeHelper $NodeUpgradeState } else { Invoke-NodeUpdateByHand }
  } catch {
    Write-NodeNote "The Node.js update stopped: $($_.Exception.Message)" Red
    Write-NodeNote "$($script:NodeRecoveryHint) installs Node.js again" Yellow
    $helperCode = 1
  } finally {
    # The lock and the state file never outlive the helper's work, whatever stopped it (the window itself stays open to be read).
    if ($NodeUpgradeState) {
      Remove-Item -LiteralPath $script:UpgradeLock -Force -ErrorAction SilentlyContinue
      Remove-Item -LiteralPath $NodeUpgradeState -Force -ErrorAction SilentlyContinue
    }
    Restore-ConsoleQuickEdit $helperQuickEdit
    Restore-ConsoleOutput
  }
  exit ([int]$helperCode)
}
$script:ConsoleModeBefore = Disable-ConsoleQuickEdit
$script:ConsoleOutputPrepared = Initialize-ConsoleOutput
$script:RunEnded = $false
Push-Location -LiteralPath $Root
try {
  Initialize-SetupRun
  Wait-RunningToolsUpgrade
  Refresh-Path
  Test-PcPreflight
  Initialize-NodeRuntime
  Start-RunState
  Show-PcPlan
  Write-Stage 1 'Node + Electron'
  if (-not $ToolchainOnly) {
    $depsNotices = $script:NodeRuntimeNoticeBase
    $depsInstalled = $script:NodeRuntimeInstalled
    $depsKept = $script:NodeRuntimeKept
    # The tally is written by the catch block too when a step of this stage throws.
    $script:StageCounts = @{ Name = 'node-deps'; Installed = $depsInstalled; Kept = $depsKept; Skipped = 1 }
    $depsStarted = Get-Date
    Write-Step ('Node.js {0} and npm {1} are ready (found or installed above)' -f (Get-Version 'node.exe' @('--version')), (Get-Version 'npm.cmd' @('--version')))
    # The newest-release check of Node.js and npm sits next to their detection (once a day; the build asks it in step 2).
    Show-NodeAndNpmLatest
    # The newest stable packages inside the ranges of package.json (electron, electron-builder, vite, ...) come into package-lock.json first;
    # silent when the lockfile already holds them, once per run, and it never stops setup.
    & node.exe scripts\npm-newest.cjs
    Write-Step 'Installing the exact Node dependency lockfile'
    # A folder whose node_modules already matches package-lock.json is not wiped and installed again (the same check
    # Doctor and the build use); FRIDAY_FORCE_NPM_CI=1 installs anyway.
    & node.exe scripts\node-modules-current.cjs
    if ($LASTEXITCODE -eq 0) {
      Write-Step 'node_modules already matches package-lock.json; npm ci not needed'
      $depsKept++
    } else {
      # with-activity.cjs runs the same npm command and prints a "still working" line every few seconds, because npm
      # shows no progress when its output is piped and a quiet minute looks like a hung window.
      # The step has a limit (STEP_LIMITS "npm-ci" in scripts\live-console.cjs: 90 s without any sign of life, 20 minutes in all);
      # when it is reached the command and its children are stopped (exit 124) and the next registry is tried: the default one,
      # the npm registry itself, then the npmmirror mirror (the same integrity hashes, from package-lock.json).
      # A program that runs from node_modules (FRIDAY, a dev server) holds files open: npm ci would fail on every registry, so it is
      # named now and not after three long tries.
      $holders = Get-ProcessesUnder (Join-Path $Root 'node_modules')
      if ($holders.Count -gt 0) {
        throw "npm ci cannot replace node_modules while $($holders -join ', ') runs from it. Close FRIDAY and any dev server, then run npm run setup again."
      }
      foreach ($registry in @('', 'https://registry.npmjs.org/', 'https://registry.npmmirror.com/')) {
        $registryArgs = @()
        if ($registry) { $registryArgs = @('--registry', $registry) }
        # npm does not retry a name that does not resolve, so the registry's name is waited for first (a minute at most, the
        # DNS cache flushed once); exit 3 means only IPv4 answers, and npm then runs with IPv4 first. It never stops setup.
        $registryHost = if ($registry) { ([Uri]$registry).Host } else { 'registry.npmjs.org' }
        & node.exe scripts\net-env.cjs --wait $registryHost
        $ipv4First = ($LASTEXITCODE -eq 3)
        $savedNodeOptions = $env:NODE_OPTIONS
        if ($ipv4First -and "$env:NODE_OPTIONS" -notmatch 'dns-result-order') { $env:NODE_OPTIONS = ("$env:NODE_OPTIONS --dns-result-order=ipv4first").Trim() }
        & node.exe scripts\with-activity.cjs --label 'npm ci' --limit npm-ci --watch node_modules -- npm.cmd ci --no-audit --no-fund @registryArgs
        $npmExit = $LASTEXITCODE
        $env:NODE_OPTIONS = $savedNodeOptions
        if ($npmExit -eq 0) { break }
        # Ctrl+C ends setup here: the next registry is not tried.
        Assert-NotInterrupted
        # A locked file fails the same way on every registry: it is named and the other registries are not tried.
        $holders = Get-ProcessesUnder (Join-Path $Root 'node_modules')
        if ($holders.Count -gt 0) {
          throw "npm ci stopped: $($holders -join ', ') runs from node_modules and holds files open. Close FRIDAY and any dev server (and pause OneDrive if this folder is synced), then run npm run setup again."
        }
        $why = if ($LASTEXITCODE -eq 124) { 'no progress for too long, trying the next source' } else { "exit code $LASTEXITCODE, trying the next source" }
        Write-MethodFailure 'npm ci' $why
        # The cache check has the same limit as npm ci, and its own exit code never stands for the install.
        if (-not $registry) { & node.exe scripts\with-activity.cjs --label 'npm cache verify' --limit npm-ci -- npm.cmd cache verify }
      }
      if ($LASTEXITCODE -ne 0) { throw 'npm ci failed. See the output above for the failing package.' }
      $depsInstalled++
    }
    Write-Step 'Installing the Electron binary when npm ci did not download it'
    & node.exe scripts\ensure-electron.cjs
    $nsisFailed = 0
    if ($LASTEXITCODE -eq 3) {
      # Exit 3: Electron is installed and verified, only the NSIS installer tools could not be fetched. That is one open required item
      # (ensure-electron.cjs recorded it for the closing table), not a stop: steps 2 to 8 do not need those tools, and step 9 asks again.
      if ($script:SetupStrict) { throw 'The NSIS installer tools could not be fetched (Electron is verified).' }
      foreach ($part in (Format-Wrapped '[FRIDAY] FAILED - ' 'Electron is verified and only the NSIS installer tools failed; step 9 tries them once more, or run npm run setup:electron.' (Get-LineWidth) 9)) { Write-Host $part -ForegroundColor Yellow }
      $script:NoticeCount++
      $script:InstallerToolsOpen = $true
      $nsisFailed = 1
      $global:LASTEXITCODE = 0
    }
    elseif ($LASTEXITCODE -eq 130) { throw 'stopped with Ctrl+C' }
    elseif ($LASTEXITCODE -ne 0) { throw 'Electron binary installation failed after every official method.' }
    # Measured: what this install wrote into node_modules (the Electron binary included); a kept folder wrote nothing.
    $depsBytes = if ($depsInstalled -gt 0) { Get-GrownBytes @((Join-Path $Root 'node_modules')) $depsStarted } else { [long]0 }
    if ($nsisFailed -gt 0) {
      # The NSIS tools are counted as failed, not also as skipped; any other notice of this stage stays a skip.
      Write-StageTally 'node-deps' $depsInstalled $depsKept ($script:NoticeCount - $depsNotices - 1) -Unpacked $depsBytes -Failed 1
    } else {
      Write-StageTally 'node-deps' $depsInstalled $depsKept ($script:NoticeCount - $depsNotices) -Unpacked $depsBytes
    }
    $script:StageCounts = $null
    Save-StageStamp 'node-deps' $depsNotices $depsInstalled $depsKept
  }

  Write-Stage 2 'Toolchain'
  Write-Step 'Preparing the toolchain: each tool is detected, kept, or updated'
  if ($script:UpdateWanted) {
    # Per item, as it really runs: each tool's newest stable is read from its own official source and recorded in the setup
    # ledger (scripts\toolchain-newest.cjs), and a later step or a run soon after reuses that one answer for the same installed
    # version; winget is asked about a tool only when its catalogue offers something newer. Nothing here is once a day for all.
    Write-Step 'latest-release check: on, per tool (its official source)'
    Write-Step 'a recent answer of the same source is reused'
    Write-Step 'FRIDAY_SETUP_UPDATE=1 asks every source now, =0 turns it off'
  } elseif ((Get-UpdateOffReason) -eq 'asked less than a day ago') {
    Write-Step 'latest-release check: the vendor answer of the last run is reused'
    Write-Step '(asked less than a day ago)'
  } else {
    Write-Step "latest-release check: off ($(Get-UpdateOffReason))"
  }

  $toolchainNotices = if ($ToolchainOnly) { $script:NodeRuntimeNoticeBase } else { $script:NoticeCount }
  Clear-StaleFridayPython
  Test-WingetFresh
  # winget names each Python series on its own (Python.Python.3.14), so the installed series decides the id.
  # The newest allowed series (pythonPrefer of the versions file up to the python-fit answer) is asked first, and is the one the
  # installed Python is measured against: an installed older series is not kept because it meets the floor.
  $pythonSeries = @(Get-PythonSeries)
  $pythonTarget = if ($pythonSeries.Count -gt 0) { "$($pythonSeries[0])" } else { '' }
  $pythonIds = @()
  $pythonNow = Get-Version 'py.exe' @('-3', '--version')
  # py -3 is the default build, which may be ARM64 or 32-bit. setup-python uses only x64 (win-amd64), so such a build is not
  # counted as Python here: an x64 Python beside it is checked instead, or the x64 build is installed beside it (never removed).
  $pythonCommand = 'py.exe'
  $pythonBuild = if ($pythonNow) { Get-PythonBuild 'py.exe' @('-3') } else { $null }
  if ($pythonBuild -and $pythonBuild.Platform -ne 'win-amd64') {
    $script:PythonX64Series = @($pythonSeries)
    $pythonCommand = 'Invoke-PythonX64'
    $otherBuild = "$(Get-PythonBuildLabel $pythonBuild.Platform) Python $($pythonBuild.Version)"
    $pythonNow = Get-Version $pythonCommand @('-3', '--version')
    if ($pythonNow) {
      Write-Step "$otherBuild is not used; the x64 Python $pythonNow is checked"
    } else {
      Write-Step "$otherBuild is not used; installing the x64 build"
    }
  }
  if ($pythonNow) {
    $series = $pythonNow.Split('.')
    # The same series is upgraded in place; an older series gets the newest allowed one installed beside it (py -3 then answers with it).
    if (-not $pythonTarget -or "$($series[0]).$($series[1])" -eq $pythonTarget) { $pythonIds = @("Python.Python.$($series[0]).$($series[1])") }
    # Beside another build of the series, winget upgrade (no architecture) may upgrade that build, not the x64 one: the
    # x64 update then comes from the install methods below (python.org amd64, winget --architecture x64).
    if ($pythonCommand -ne 'py.exe') { $pythonIds = @() }
  }
  $pythonMethods = New-Object System.Collections.Generic.List[object]
  foreach ($series in $pythonSeries) {
    $wingetId = "Python.Python.$series"
    $pythonMethods.Add(@{ Label = "official winget package ($wingetId)"; Series = "$series"; WingetId = "$wingetId"; Action = [scriptblock]::Create("Install-WingetPackage '$wingetId' '' 'x64'") })
  }
  $pythonDirect = @{ Label = 'official python.org installer download'; Action = { Install-PythonDirect } }
  # Beside another build the python.org x64 installer goes first: it installs side by side, where winget may answer
  # "already installed" for the series.
  if ($pythonCommand -ne 'py.exe') { $pythonMethods.Insert(0, $pythonDirect) } else { $pythonMethods.Add($pythonDirect) }
  $script:PythonX64Wanted = ($pythonCommand -ne 'py.exe')
  try {
    Ensure-Tool 'Python' $pythonCommand @('-3', '--version') $Versions.pythonMinimum $pythonMethods.ToArray() $pythonIds $true 'python' $pythonTarget
  } finally { $script:PythonX64Wanted = $false }

  # The build does not run Git (only the optional runtime source builds clone with it), so a Git that cannot be
  # installed is a notice, like PowerShell 7 below.
  Ensure-Tool 'Git' 'git.exe' @('--version') $Versions.gitMinimum @(
    @{ Label = 'official winget package (Git.Git)'; WingetId = 'Git.Git'; Action = { Install-WingetPackage 'Git.Git' } },
    @{ Label = 'official Git for Windows release download'; Action = { Install-FromGitHubRelease 'git-for-windows/git' 'Git-*-64-bit.exe' @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/NOCANCEL', '/SP-', '/CLOSEAPPLICATIONS', '/RESTARTAPPLICATIONS', '/SKIPIFINUSE=1', '/SKIPDOWNGRADE=1', "/LOG=`"$(Join-Path (Get-DownloadFolder) ('git-install-{0}.log' -f [guid]::NewGuid().ToString('N')))`"") @('Johannes Schindelin') 'https://registry.npmmirror.com/-/binary/git-for-windows/{tag}/{asset}' } }
  ) @('Git.Git') $false 'git'

  Ensure-Tool 'PowerShell' 'pwsh.exe' @('-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()') $Versions.powershellMinimum @(
    @{ Label = 'official winget package (Microsoft.PowerShell)'; WingetId = 'Microsoft.PowerShell'; Action = { Install-WingetPackage 'Microsoft.PowerShell' } },
    @{ Label = 'official PowerShell release MSI download'; Action = { Install-FromGitHubRelease 'PowerShell/PowerShell' '*win-x64.msi' @('/qn', '/norestart') @('Microsoft Corporation') } },
    @{ Label = 'official PowerShell release ZIP download (per-user)'; Action = { Install-PwshArchive } }
  ) @('Microsoft.PowerShell') $false 'powershell'

  function Ensure-RequiredCommand(
    [string]$Label,
    [string]$Command,
    [System.Collections.IDictionary[]]$Methods,
    [string[]]$UpdateIds = @(),
    [string]$Item = '',
    [string[]]$VersionArguments = @()
  ) {
    $presentText = ''
    $where = ''
    if (Get-Command $Command -ErrorAction SilentlyContinue) {
      $presentText = 'already on PATH'
      $where = Get-ToolPath $Item $Command
    } elseif ($Command -eq 'tesseract.exe' -and (Test-TesseractPresent)) {
      $presentText = 'present at a well-known install folder'
      $where = "$(Get-TesseractExe)"
    }
    $found = $null
    $decision = $null
    $mustImprove = $false
    if ($presentText -and $Item -and $VersionArguments.Count -gt 0) {
      # The real version (and path) of the copy that is there, against the newest from its official source.
      $found = Get-Version $(if ($where) { $where } else { $Command }) $VersionArguments
      if ($found) { $decision = Get-ToolDecision $Item $found $where '' '' }
    }
    if ($presentText) {
      Write-ToolDecisionNote $decision
      if (-not $decision -or $decision.action -ne 'update') {
        Write-Step "$Label $presentText - detected, kept"
        $script:ToolsKept++
        Clear-Notice (Get-NoticeId $Label)
        if (-not $decision) { Update-IfNewer $Label $UpdateIds }
        return
      }
      Write-Step "$Label $found is older than the newest $($decision.newest) - updating"
      if (Get-Command winget.exe -ErrorAction SilentlyContinue) {
        $askedBefore = $script:UpdateWanted
        $script:UpdateWanted = $true
        try { Update-IfNewer $Label $UpdateIds $Command $VersionArguments } finally { $script:UpdateWanted = $askedBefore }
      }
      Refresh-Path
      $after = Get-Version $(if ($where) { $where } else { $Command }) $VersionArguments
      if ($after -and ((Compare-ToolVersion $after $found) -gt 0)) {
        Write-Step "$Label $after installed and verified (was $found)"
        $script:ToolsInstalled++
        Clear-Notice (Get-NoticeId $Label)
        Confirm-ToolInstalled $Item $after $where
        return
      }
      if (-not $after -and $script:ToolVanished) {
        $script:ToolVanished = ''
        Write-Step "$Label $found was removed by its update: installing it again"
        $found = $null
      } else {
        $mustImprove = $true
        Write-Step "$Label is still $found - trying the official downloads"
      }
    } else {
      Write-Step "$Label not found - installing the latest stable release"
    }
    $script:ToolMustImprove = [bool]$mustImprove
    $script:ToolInstalledVersion = if ($mustImprove) { "$found" } else { '' }
    $networkFailures = 0
    $notNewerFailures = 0
    $otherFailures = 0
    foreach ($method in $Methods) {
      # A winget method whose catalogue holds nothing newer than the installed copy is not run (one line, no failure row).
      if ($mustImprove -and $method.WingetId -and (Test-WingetNothingNewer $Label "$($method.WingetId)" "$found")) { $notNewerFailures++; continue }
      $script:CurrentTool = $Label
      Write-Step "$Label - trying $($method.Label)"
      try {
        & $method.Action
        Refresh-Path
        $nowPresent = [bool](Get-Command $Command -ErrorAction SilentlyContinue)
        if (-not $nowPresent -and $Command -eq 'tesseract.exe') { $nowPresent = [bool](Test-TesseractPresent) }
        if ($nowPresent) {
          $nowWhere = if (Get-Command $Command -ErrorAction SilentlyContinue) { Get-ToolPath $Item $Command } else { "$(Get-TesseractExe)" }
          $nowVersion = if ($Item -and $VersionArguments.Count -gt 0) { Get-Version $(if ($nowWhere) { $nowWhere } else { $Command }) $VersionArguments } else { $null }
          if ($mustImprove -and -not ($nowVersion -and ((Compare-ToolVersion $nowVersion $found) -gt 0))) {
            $otherFailures++
            Write-MethodFailure $method.Label "the version that answers is still $nowVersion"
            continue
          }
          $script:ToolMustImprove = $false
          $script:ToolInstalledVersion = ''
          Write-Step "$Label installed and verified via $($method.Label)"
          $script:ToolsInstalled++
          Clear-Notice (Get-NoticeId $Label)
          Confirm-ToolInstalled $Item $nowVersion $nowWhere
          return
        }
        $otherFailures++
        Write-MethodFailure $method.Label 'command still not on PATH'
      } catch {
        $reason = $_.Exception.Message
        if ($mustImprove -and (Test-NetworkReason $reason)) { $networkFailures++ }
        elseif ($mustImprove -and $reason -match 'is not newer than the installed|winget has nothing newer') { $notNewerFailures++ }
        else { $otherFailures++; Write-MethodFailure $method.Label $reason }
      }
    }
    $script:ToolMustImprove = $false
    $script:ToolInstalledVersion = ''
    if ($mustImprove -and $otherFailures -eq 0 -and ($networkFailures + $notNewerFailures) -gt 0) {
      $script:ToolsKept++
      Clear-Notice (Get-NoticeId $Label)
      if ($networkFailures -eq 0) {
        Write-Step "$Label $found is already the newest stable release - kept"
        Set-ToolChecked $Label $false $true
      } else {
        Write-Step "$Label $found - could not check for newer versions (network)"
      Write-Step 'The installed, supported version stays; the next run asks again'
      }
      return
    }
    # FFmpeg and Tesseract are not needed to build: a notice, and setup carries on (FRIDAY_SETUP_STRICT=1 stops).
    $failed = if ($mustImprove) { "$Label $found is installed, but the newest release $($decision.newest) could not be installed by any official method. Update it from the official source (see INSTALL.md) and run setup again." } else { "$Label could not be installed by any official method. Install it manually from the official source (see INSTALL.md) and run setup again." }
    Stop-OrNotice $failed '' (Get-NoticeId $Label) $Label
  }

  Ensure-RequiredCommand 'FFmpeg' 'ffmpeg.exe' @(
    @{ Label = 'official winget package (Gyan.FFmpeg)'; WingetId = 'Gyan.FFmpeg'; Action = { Install-WingetPackage 'Gyan.FFmpeg' } },
    @{ Label = 'official winget package (Gyan.FFmpeg.Essentials)'; WingetId = 'Gyan.FFmpeg.Essentials'; Action = { Install-WingetPackage 'Gyan.FFmpeg.Essentials' } },
    @{ Label = 'official Gyan.dev FFmpeg release archive (GitHub, per-user)'; Action = { Install-FfmpegArchive } }
  ) @('Gyan.FFmpeg', 'Gyan.FFmpeg.Essentials') 'ffmpeg' @('-version')

  Ensure-RequiredCommand 'Tesseract OCR' 'tesseract.exe' @(
    @{ Label = 'official winget package (tesseract-ocr.tesseract)'; WingetId = 'tesseract-ocr.tesseract'; Action = { Install-WingetPackage 'tesseract-ocr.tesseract' } },
    @{ Label = 'official winget package (UB-Mannheim.TesseractOCR)'; WingetId = 'UB-Mannheim.TesseractOCR'; Action = { Install-WingetPackage 'UB-Mannheim.TesseractOCR' } },
    @{ Label = 'official tesseract-ocr GitHub installer (published SHA-256)'; Action = { Install-FromGitHubRelease 'tesseract-ocr/tesseract' '*w64-setup*.exe' @('/S', $script:TesseractLanguagesArg) @($script:PublisherMannheim) 'https://digi.bib.uni-mannheim.de/tesseract/{asset}' } },
    @{ Label = 'official Tesseract installer found by the pin resolver'; Action = { Install-ResolvedTesseract } }
  ) @('tesseract-ocr.tesseract', 'UB-Mannheim.TesseractOCR') 'tesseract' @('--version')
  Install-TesseractHindi

  $vc = Join-Path $env:SystemRoot 'System32\vcruntime140.dll'
  # vcRedistMinimum (config\toolchain-versions.json) is a floor (cannot run below it). The newest runtime is read from Microsoft's
  # winget manifests once per run: a runtime that is the newest is reused, an older one is upgraded (winget, then the Microsoft
  # installer), and a missing one is installed.
  $vcFloor = "$($Versions.vcRedistMinimum)"
  $vcPresent = Test-Path -LiteralPath $vc
  $vcNow = if ($vcPresent) { Get-VcRuntimeVersion $vc } else { $null }
  $vcBefore = $vcNow
  $vcDecision = if ($vcNow) { Get-ToolDecision 'vcredist' $vcNow $vc $vcFloor '' } else { $null }
  Write-ToolDecisionNote $vcDecision
  $vcOld = [bool]($vcPresent -and $vcNow -and (($vcFloor -and -not (Test-SupportedVersion $vcNow $vcFloor)) -or ($vcDecision -and $vcDecision.action -eq 'update')))
  if ($vcPresent -and -not $vcOld) {
    $vcText = if ($vcNow) { "$vcNow, minimum $vcFloor" } else { 'version not read' }
    Write-Step "Visual C++ Redistributable present ($vcText) - reused, not modified"
    $script:ToolsKept++
    Clear-Notice (Get-NoticeId 'Visual C++ Redistributable')
  } else {
    $vcInstalled = $false
    # 3010 and 1641 of an installer or of winget (Set-RestartWanted) mean: installed, and Windows reads the new DLL only after a restart.
    $script:RestartWanted = $false
    if ($vcOld) {
      $vcWhy = if ($vcFloor -and -not (Test-SupportedVersion $vcNow $vcFloor)) { "below $vcFloor" } else { "older than the newest $($vcDecision.newest)" }
      Write-Step "Visual C++ Redistributable $vcNow is $vcWhy - upgrading it"
      # winget upgrades a copy it installed; the daily question of Update-IfNewer does not apply to a runtime below its floor.
      $askedBefore = $script:UpdateWanted
      $script:UpdateWanted = ("$env:FRIDAY_OFFLINE".Trim() -ne '1')
      try { Update-IfNewer 'Visual C++ Redistributable' @('Microsoft.VCRedist.2015+.x64') } finally { $script:UpdateWanted = $askedBefore }
      Refresh-Path
      $vcNow = Get-VcRuntimeVersion $vc
      $vcInstalled = [bool]($vcNow -and (Test-SupportedVersion $vcNow $vcFloor) -and (-not $vcDecision -or ((Compare-ToolVersion $vcNow $vcBefore) -gt 0) -or ((Compare-ToolVersion $vcNow $vcDecision.newest) -ge 0)))
    } else {
      Write-Step 'Visual C++ Redistributable not detected - installing the latest'
      try {
        Install-WingetPackage 'Microsoft.VCRedist.2015+.x64'
        $vcInstalled = $true
        Write-Step 'Visual C++ Redistributable winget install finished'
      } catch {
        Write-MethodFailure 'official winget package (Microsoft.VCRedist.2015+.x64)' $_.Exception.Message
      }
    }
    if (-not $vcInstalled) {
      try {
        # aka.ms/vs/17/release is Microsoft's own address of the current build; no older build is pinned as a second road.
        # Microsoft publishes no SHA-256 beside it, so the installer runs only with Microsoft's valid signature.
        $vcFile = Invoke-OfficialDownload 'https://aka.ms/vs/17/release/vc_redist.x64.exe' 'vc_redist.x64.exe'
        Install-Package $vcFile @('/install', '/quiet', '/norestart') @('Microsoft Corporation')
        Write-Step 'Visual C++ Redistributable installed (vc_redist.x64.exe from aka.ms)'
        $vcInstalled = $true
      } catch {
        Write-MethodFailure 'official Microsoft VC++ redistributable (aka.ms)' $_.Exception.Message
      }
    }
    $vcNow = if (Test-Path -LiteralPath $vc) { Get-VcRuntimeVersion $vc } else { $null }
    $vcStillOld = [bool]($vcNow -and (($vcFloor -and -not (Test-SupportedVersion $vcNow $vcFloor)) -or ($vcOld -and $vcDecision -and $vcDecision.action -eq 'update' -and ((Compare-ToolVersion $vcNow $vcBefore) -le 0) -and ((Compare-ToolVersion $vcNow $vcDecision.newest) -lt 0))))
    if ($vcStillOld -and $script:RestartWanted -and (Test-Path -LiteralPath $vc)) {
      # The upgrade finished and asked for a restart; the old DLL stays in use until then. That is said, not called a failure.
      Write-Notice 'The Visual C++ Redistributable was upgraded, but Windows reads the new runtime only after a restart' 'restart Windows, then run npm run setup again.' (Get-NoticeId 'Visual C++ Redistributable') 'Visual C++ Redistributable'
      $script:ToolsInstalled++
    } elseif (-not $vcInstalled -or -not (Test-Path -LiteralPath $vc) -or $vcStillOld) {
      # Native Python wheels and model runtimes need it, the build does not: a notice, and setup carries on.
      if ($script:SetupStrict) { throw 'The Visual C++ Redistributable could not be installed by any official method. Native Python wheels and model runtimes need it; install it from https://aka.ms/vs/17/release/vc_redist.x64.exe and run setup again.' }
      Write-Notice 'The Visual C++ Redistributable could not be installed or upgraded by any official method. Native Python wheels and model runtimes need it' 'install it from https://aka.ms/vs/17/release/vc_redist.x64.exe and run npm run setup again.' (Get-NoticeId 'Visual C++ Redistributable') 'Visual C++ Redistributable'
    } else {
      Clear-Notice (Get-NoticeId 'Visual C++ Redistributable')
      $script:ToolsInstalled++
      Confirm-ToolInstalled 'vcredist' $vcNow $vc
    }
  }

  # Node.js and npm are running this setup: a newer release is named, not swapped under it. Setup asks in step 1, next to their
  # detection; the build (-ToolchainOnly) has no step 1 and asks here.
  if ($ToolchainOnly) { Show-NodeAndNpmLatest }
  # The daily stamp is written only by a pass that finished with no new notice: a pass that failed (the network) is asked again.
  if ($script:UpdateWanted -and ($script:NoticeCount - $toolchainNotices) -le 0) { Set-UpdateChecked }
  Write-StageTally 'toolchain' $script:ToolsInstalled $script:ToolsKept ($script:NoticeCount - $toolchainNotices) ([long]$script:DownloadedBytes)
  Save-StageStamp 'toolchain' $toolchainNotices $script:ToolsInstalled $script:ToolsKept

  if ($ToolchainOnly) {
    # The verdict comes from the stage tally: PASS only when no notice was raised in this stage, else the count that is open.
    $toolchainOpen = $script:NoticeCount - $toolchainNotices
    $toolchainText = if ($toolchainOpen -le 0) { "TOOLCHAIN PASS - $($script:ToolsInstalled + $script:ToolsKept) tools ready ($($script:ToolsInstalled) installed, $($script:ToolsKept) kept)." } else { "TOOLCHAIN NOTICE - $toolchainOpen item(s) open, listed above; the toolchain is not verified." }
    $toolchainColor = if ($toolchainOpen -le 0) { 'Green' } else { 'Yellow' }
    foreach ($part in (Format-Wrapped '[FRIDAY] ' $toolchainText (Get-LineWidth))) { Write-Host $part -ForegroundColor $toolchainColor } # TOOLCHAIN PASS
    Write-FollowUps
    $script:RunEnded = $true
    return
  }

  # The agent tools need no Python (they are Node.js scripts and winget packages), so they come before the Python step.
  Write-Stage 3 'Agent tools'
  Write-Step 'Installing the agent tools: search, Git, compilers, .NET, WSL 2, Docker'
  Write-Step 'CUDA comes with an NVIDIA PC; big models and model runners come later'
  # Under the live wrapper with the toolkit limit (no idle stop, 45 minutes in all): its own arguments are unchanged.
  & node.exe scripts\with-activity.cjs --label 'agent toolkit' --limit toolkit -- node.exe scripts\prefetch-toolkit.cjs
  if ($LASTEXITCODE -ne 0) { Stop-OrNotice 'The agent toolkit is not complete (see ACTION REQUIRED above).' 'Fix it from FRIDAY > Install Manager, or run npm run doctor.' (Get-NoticeId 'agent toolkit') 'Agent toolkit' } else { Clear-Notice (Get-NoticeId 'agent toolkit') }

  # From here on every stage is one or two phases of scripts\setup-python.cjs (--phase <csv>), in the order of what depends on what:
  # the Python packages and the voice runtimes (step 4), the GPU libraries (5), the model runners (6), the chat models (7), the
  # voice packs and the voice models (8); the build-only packs for the EXE (9) and the tuning kits (10) come last, after every
  # download the app needs to run. A phase that was verified a short while ago prints one line instead of its work, and none of
  # them runs a second time inside this setup.
  Write-Stage 4 'Python packages and runtimes'
  Install-GpuDriver
  # A fresh PC had no Node.js (or no dependencies) before Step 1: the plan that was not printed there is printed now.
  Show-PcPlan -Late
  Write-Step 'Setting up Python, the packages and the voice runtimes'
  & node.exe scripts\setup-python.cjs --phase runtimes
  # A hard stop of the package install (pip made no progress within its time limit) ends setup here: steps 5 to 11 do not run on an
  # incomplete Python environment, and the next run continues at this step.
  if ($LASTEXITCODE -ne 0) { throw 'Python environment setup failed. Steps 5 to 11 were not started on an incomplete environment: fix what the lines above name (or check the network), then run npm run setup again, it continues at step 4.' }
  Write-Step 'Preparing the runtime folders and the database'
  & node.exe scripts\init-runtime.cjs
  if ($LASTEXITCODE -ne 0) { throw 'FRIDAY runtime initialization failed.' }

  Write-Stage 5 'GPU libraries'
  Write-Step 'The packages are in: only plan changes since the start print'
  & node.exe scripts\prefetch-models.cjs --plan --delta --scope gpu
  Write-Step 'Installing the CUDA and ONNX GPU libraries, then the GPU check'
  & node.exe scripts\setup-python.cjs --phase gpu-libs
  if ($LASTEXITCODE -ne 0) { Stop-OrFailed 'The GPU libraries could not be set up' 'runtime:gpu-libs' 'GPU libraries' } else { Clear-Notice 'runtime:gpu-libs' }

  Write-Stage 6 'Model runners'
  Write-Step 'The plan of the runners: only changes since the start print'
  & node.exe scripts\prefetch-models.cjs --plan --delta --scope engines
  Write-Step 'Installing llama.cpp (main runner), Ollama and the Hugging Face tools'
  # What a slow line would hold up (the GPU build of llama.cpp, a larger second chat model) waits for the last step of setup.
  $env:FRIDAY_DEFERRED_PULLS = 'last-step'
  & node.exe scripts\setup-python.cjs --phase engines
  if ($LASTEXITCODE -ne 0) { Stop-OrFailed 'llama.cpp and Ollama could not be set up' 'runtime:engines' 'llama.cpp + Ollama' } else { Clear-Notice 'runtime:engines' }
  # Every later stage starts setup-python.cjs again: the FRIDAY folder is named once, by this first model stage.
  $env:FRIDAY_FOLDER_ANNOUNCED = '1'

  Write-Stage 7 'Chat models (fast + best)'
  Write-Step 'The models plan: only changes since the start print'
  & node.exe scripts\prefetch-models.cjs --plan --delta --scope models
  Write-Step 'Fetching the two chat models (fast and best) for llama.cpp'
  Write-Step 'A small fallback chat model comes only if one cannot be fetched'
  & node.exe scripts\setup-python.cjs --phase 'ollama-models,local-models'
  if ($LASTEXITCODE -ne 0) { Stop-OrFailed 'The chat models could not be set up' 'model:chat-models' 'Chat models' } else { Clear-Notice 'model:chat-models' }
  # The candidate models are not part of any PC's plan (R10) and are not a phase of setup-python.cjs. Only the owner's
  # override (-Candidates or FRIDAY_SETUP_CANDIDATES=1) fetches them here, last, through their own phase of
  # prefetch-models.cjs (the one writer of the candidates tally); without it nothing runs, prints or is counted.
  # A failure is a notice and setup carries on.
  if ("$env:FRIDAY_SETUP_CANDIDATES".Trim() -eq '1') {
    Write-Step 'Fetching the candidate models (they are never made active)'
    & node.exe scripts\prefetch-models.cjs --phase candidates
    Assert-NotInterrupted
    if ($LASTEXITCODE -ne 0) { Write-Notice 'The candidate models could not all be fetched.' 'run npm run setup -- -Candidates again.' (Get-NoticeId 'candidate models') 'Candidate models' } else { Clear-Notice (Get-NoticeId 'candidate models') }
  }

  Write-Stage 8 'Voice packs and models'
  Write-Step 'The voice plan: only changes since the start print'
  & node.exe scripts\prefetch-models.cjs --plan --delta --scope models
  Write-Step 'Fetching the voice packs, tools and libraries first'
  & node.exe scripts\setup-python.cjs --phase voice-packs
  if ($LASTEXITCODE -ne 0) { Stop-OrFailed 'The voice packs could not be set up' 'voice:voice-packs' 'Voice packs' } else { Clear-Notice 'voice:voice-packs' }
  Write-Step 'Fetching the voice models, then the GPU speech proof and voice smoke'
  & node.exe scripts\setup-python.cjs --phase voice-models
  if ($LASTEXITCODE -ne 0) { Stop-OrFailed 'The voice models could not be set up' 'voice:voice-models' 'Voice models' } else { Clear-Notice 'voice:voice-models' }

  # The build-only packs and then the optional tuning kits: the last downloads, after everything the app needs to run. The packs
  # are skipped by their own stamp (exe-packs); the kit has no stamp and always asks setup-training.cjs, which keeps every
  # environment that is already built.
  Write-Stage 9 'Packs for the EXE'
  if (Test-StageFresh 'exe-packs' @('.cache\wheelhouse') -PacksWhole) {
    Write-Step 'The packs for the EXE are in .cache (checked a short while ago)'
    Write-Step 'FRIDAY_FORCE=1 fetches them again'
    Write-StageTally 'exe-packs' 0 1 0
  } else {
    Write-Step 'Fetching the packs for the EXE into .cache'
    Write-Step 'The build reuses them and does not download again'
    $packsStarted = Get-Date
    & node.exe scripts\stage-toolchain.cjs
    if ($LASTEXITCODE -ne 0) { Stop-OrNotice 'The packs for the EXE could not be downloaded.' 'The build fetches them again and stops if that fails too: check the network, then run npm run doctor.' (Get-NoticeId 'packs') 'Packs for the EXE' '' 9 } else { Clear-Notice (Get-NoticeId 'packs') }
    $packsBytes = Get-GrownBytes @((Join-Path $Root '.cache')) $packsStarted
    if ($LASTEXITCODE -eq 0) {
      # The counts are the ones stage-toolchain.cjs wrote (packs and wheels fetched, packs and wheels found whole); the fixed
      # 1 0 0 is only the answer when that record cannot be read.
      $packsCounts = Get-StageTallyCounts 'exe-packs'
      if ($packsCounts) { Write-StageTally 'exe-packs' $packsCounts.installed $packsCounts.kept $packsCounts.skipped $packsBytes } else { Write-StageTally 'exe-packs' 1 0 0 $packsBytes }
    } else { Write-StageTally 'exe-packs' 0 0 0 $packsBytes -Failed 1 }
  }

  # The NSIS installer tools that failed in step 1 get one more try here, after the long steps (the network may be back); step 11
  # downloads nothing. The notice ensure-electron.cjs recorded is cleared by its own success.
  if ($script:InstallerToolsOpen) {
    Write-Step 'Fetching the NSIS installer tools once more (they failed in step 1)'
    & node.exe scripts\ensure-electron.cjs --installer-tools
    if ($LASTEXITCODE -eq 130) { throw 'stopped with Ctrl+C' }
    if ($LASTEXITCODE -eq 0) { $script:InstallerToolsOpen = $false }
    $global:LASTEXITCODE = 0
  }

  Write-Stage 10 'Tuning kits'
  Invoke-TrainingKit
  Invoke-DeferredChatPulls

  Write-Stage 11 'Final check (no downloads)'
  Write-Step 'This step downloads and installs nothing: it checks steps 1 to 10'
  Write-Step 'Every open item is listed with the command that fixes it'
  # Report only: nothing is repaired or installed here. The phases above left their stamps, and every row that is still open becomes a notice with the exact
  # command to run. --in-setup records the rows once and prints the table once, with no list of names (the closing table below
  # is the only list).
  Write-Step 'Checking the Electron and Python components (report only)'
  & node.exe scripts\check-environment.cjs --summary --in-setup
  if ($LASTEXITCODE -ne 0) { throw 'A required component is still missing (see the rows above, each names the command that fixes it). Run that command, then npm run setup again.' }
  # The ONE result table (stage, done, kept, skipped, failed, needs you), then the one table of reasons with the next command of
  # each item, the bytes downloaded and the verdict: scripts\setup-notices.cjs reads this run's tallies and the notice record.
  # Setup runs no Doctor: what failed is named there, and `npm run doctor` fixes it.
  Write-Host ''
  & node.exe scripts\setup-notices.cjs --result setup
  # The verdict comes from one place (scripts\setup-readiness.cjs): the number of REQUIRED items still open (the build or the app
  # cannot work without them) and of items FRIDAY installs later from Install Manager / Models. The table above already printed
  # READY TO BUILD or NOT READY FOR BUILD with the fix of each item; PASS is printed only when nothing required is open.
  $requiredText = (& node.exe scripts\setup-notices.cjs --result setup --count required 2>$null | Out-String).Trim()
  $requiredCount = if ($requiredText -match '^\d+$') { [int]$requiredText } else { 0 }
  $laterText = (& node.exe scripts\setup-notices.cjs --result setup --count later 2>$null | Out-String).Trim()
  $laterCount = if ($laterText -match '^\d+$') { [int]$laterText } else { 0 }
  $global:LASTEXITCODE = 0
  Write-Step ("versions - node {0}, npm {1}, python {2}, git {3}, pwsh {4}" -f `
    (Get-Version 'node.exe' @('--version')), `
    (Get-Version 'npm.cmd' @('--version')), `
    (Get-Version 'py.exe' @('-3', '--version')), `
    (Get-Version 'git.exe' @('--version')), `
    (Get-Version 'pwsh.exe' @('-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()')))
  if ($requiredCount -gt 0) {
    # Never PASS and never READY while a required item is open: setup ends with a failing exit code, the build goes on to its
    # one Doctor pass, and the table above lists the fix of each item.
    $requiredWords = if ($requiredCount -eq 1) { '1 required item' } else { "$requiredCount required items" }
    foreach ($part in (Format-Wrapped '[FRIDAY] ' "SETUP FAIL - NOT READY FOR BUILD: $requiredWords still open; the table above gives the fix of each." (Get-LineWidth))) { Write-Host $part -ForegroundColor Red }
    Set-RunState 'failed' 1 0 $requiredCount $laterCount
    $script:RunEnded = $true
    Write-FollowUps
    exit 1
  }
  if ($laterCount -gt 0) {
    $laterWords = if ($laterCount -eq 1) { '1 item installs' } else { "$laterCount items install" }
    foreach ($part in (Format-Wrapped '[FRIDAY] ' "SETUP PASS - FRIDAY is ready to build and run. $laterWords later from FRIDAY > Install Manager / Models." (Get-LineWidth))) { Write-Host $part -ForegroundColor Yellow }
  } else {
    Write-Host '[FRIDAY] SETUP PASS - FRIDAY is ready to test, build and run.' -ForegroundColor Green
  }
  Set-RunState 'done' 0 1 0 $laterCount
  $script:RunEnded = $true
  Start-RunningToolUpgrades
  Write-FollowUps
} catch {
  $failMessage = $_.Exception.Message
  # The stage that was running did not finish clean: its older stamp must not stay fresh.
  # The build runs the toolchain alone (-ToolchainOnly), which is stage 1 and prints no stage header.
  $failStamp = if ($ToolchainOnly) { 'toolchain' } else { $script:StampOfStage[[int]$script:CurrentStage] }
  if ($failStamp) { Clear-StageStamp $failStamp }
  # A stage that threw still leaves its tally, so the closing table shows its real counts and not "not run".
  if ($script:CurrentStage -eq 2) { Write-StageTally 'toolchain' $script:ToolsInstalled $script:ToolsKept 1 ([long]$script:DownloadedBytes) }
  if ($script:StageCounts) { Write-StageTally $script:StageCounts.Name $script:StageCounts.Installed $script:StageCounts.Kept $script:StageCounts.Skipped }
  $script:RunEnded = $true
  Set-RunState 'failed' $(if ($global:LASTEXITCODE -eq 130) { 130 } else { 1 })
  # A child that was stopped with Ctrl+C answers 130 and has already printed the one line saying where setup continues
  # (scripts\live-console.cjs): setup stops the same way and does not print it a second time.
  if ($global:LASTEXITCODE -eq 130 -and $script:CurrentStage -gt 0) {
    exit 130
  }
  Write-FailureResult $failMessage
  foreach ($part in (Format-Wrapped '[FRIDAY] ' "SETUP FAIL - $failMessage" (Get-LineWidth))) { Write-Host $part -ForegroundColor Red }
  exit 1
} finally {
  if ($script:NoticeListFile) { Remove-Item -LiteralPath $script:NoticeListFile -Force -ErrorAction SilentlyContinue }
  # Ctrl+C in this window ends the script without a catch: the way to continue is said once, and the console is put back.
  # A child that answered 130 printed it already; only a Ctrl+C that reached PowerShell first is said here.
  $stopSaid = $script:StopNoteFile -and (Test-Path -LiteralPath $script:StopNoteFile)
  if (-not $script:RunEnded -and $script:CurrentStage -gt 0 -and $global:LASTEXITCODE -ne 130 -and -not $stopSaid) {
    foreach ($part in (Format-Wrapped '[FRIDAY] ' ("Ctrl+C: stopped safely, run npm run setup again, it continues at step {0} (npm not found? powershell -NoProfile -ExecutionPolicy Bypass -File scripts\setup-windows.ps1)" -f $script:CurrentStage) (Get-LineWidth))) { Write-Host $part -ForegroundColor Yellow }
    foreach ($part in (Format-Wrapped '[FRIDAY] ' 'Kept on this PC: finished steps and downloads. A partial download of an Ollama model, a wheel or a file continues from where it stopped. If Windows asks Terminate batch job (Y/N)?, answer Y.' (Get-LineWidth))) { Write-Host $part -ForegroundColor Yellow }
  }
  if ($script:StopNoteFile) { Remove-Item -LiteralPath $script:StopNoteFile -Force -ErrorAction SilentlyContinue }
  Remove-Item Env:FRIDAY_STOP_NOTE_FILE -ErrorAction SilentlyContinue
  Remove-Item Env:FRIDAY_STEP -ErrorAction SilentlyContinue
  Restore-ConsoleQuickEdit $script:ConsoleModeBefore
  Restore-ConsoleOutput
  Pop-Location
}
