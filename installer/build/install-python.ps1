# FRIDAY - Python provisioning helper used by the Windows installer.
#
# Contract:
#   1. Detect any already installed, REAL, runnable x64 CPython >= the floor
#      (FRIDAY's own copies in her folder first, then PATH, py launcher,
#      registry, per-user/machine install folders, every user profile). If one
#      exists, print its path and exit 0 WITHOUT downloading or installing
#      anything.
#   2. Only when none exists, install a compatible stable CPython from the
#      official python.org Windows installer, with retry and version fallback,
#      then re-validate by executing python.exe and reading its version.
#
# The resolved interpreter path is written to -OutFile so the installer can
# use it directly even when PATH has not been refreshed in the running session.

param(
  [string]$Floor = "3.12.10",
  # Last resort only (mirrors pythonFallback in config/toolchain-versions.json): the shipped config and the series the
  # build packed (python-fit answered it) replace it. A newer series is still used when it is the only Python installed.
  [string]$WheelProven = "3.14",
  [string]$OutFile = "$env:TEMP\friday-python-path.txt",
  [string]$InstallDir = ""
)

$ErrorActionPreference = "SilentlyContinue"
$ProgressPreference = "SilentlyContinue"

# The floor is the value of the config the EXE ships (resources\config\toolchain-versions.json: pythonMinimum). The
# wheel-proven series is the one the build packed (resources\toolchain\toolchain-packs.json; python-fit chose it from
# PyPI), else pythonFallback of that config. The parameter defaults above are only the last resort of an install whose
# files cannot be read; a value passed on the command line always wins.
function Read-ShippedVersion([string]$name) {
  if (-not $InstallDir) { return "" }
  try {
    $config = Get-Content -LiteralPath (Join-Path $InstallDir 'resources\config\toolchain-versions.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $value = "$($config.$name)"
    if ($value -match '^\d+\.\d+(\.\d+)?$') { return $value }
  } catch { }
  return ""
}
# The candidate series (pythonPrefer, newest first) of the shipped config, or an empty list.
function Read-ShippedPrefer {
  if (-not $InstallDir) { return @() }
  try {
    $config = Get-Content -LiteralPath (Join-Path $InstallDir 'resources\config\toolchain-versions.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    return @($config.pythonPrefer | Where-Object { "$_" -match '^\d+\.\d+$' } | ForEach-Object { "$_" })
  } catch { }
  return @()
}

# The Python version the build recorded in resources\toolchain\toolchain-packs.json (scripts/stage-toolchain.cjs resolves it
# from python.org when the EXE is built), or "" when there is no record. Read only; a damaged record is no record.
function Recorded-PythonVersion {
  if (-not $InstallDir) { return "" }
  try {
    $record = Get-Content -LiteralPath (Join-Path $InstallDir 'resources\toolchain\toolchain-packs.json') -Raw -Encoding UTF8 | ConvertFrom-Json
    $version = "$($record.packs.'python-embed'.version)"
    if ($version -match '^\d+\.\d+\.\d+$') { return $version }
  } catch { }
  return ""
}

foreach ($pair in @(@('Floor', 'pythonMinimum'), @('WheelProven', 'pythonFallback'))) {
  if (-not $PSBoundParameters.ContainsKey($pair[0])) {
    $shipped = Read-ShippedVersion $pair[1]
    if ($shipped) { Set-Variable -Name $pair[0] -Value $shipped }
  }
}
if (-not $PSBoundParameters.ContainsKey('WheelProven')) {
  $packed = Recorded-PythonVersion
  if ($packed) { $WheelProven = ([version]$packed).ToString(2) }
}

function Test-Floor([string]$version) {
  if (-not $version) { return $false }
  try { return ([version]$version) -ge ([version]$Floor) } catch { return $false }
}

function Test-WheelProven([string]$version) {
  if (-not $version) { return $false }
  try {
    $v = [version]$version
    return ([version]"$($v.Major).$($v.Minor)") -le ([version]$WheelProven)
  } catch { return $false }
}

# Runs the candidate and requires a real on-disk sys.executable, so Windows
# App Execution Alias stubs and broken shims can never pass.
function Probe([string]$exe, [string[]]$prefix) {
  if (-not $exe) { return $null }
  $code = "import sys,sysconfig;print(sys.executable);print('.'.join(map(str,sys.version_info[:3])));print(sysconfig.get_platform())"
  $probeArgs = @()
  if ($prefix) { $probeArgs += $prefix }
  $probeArgs += @("-c", $code)
  try { $out = & $exe @probeArgs 2>$null } catch { return $null }
  if ($LASTEXITCODE -ne 0 -or -not $out) { return $null }
  $lines = @($out)
  if ($lines.Count -lt 3) { return $null }
  $executable = $lines[0].Trim()
  $version = $lines[1].Trim()
  if (-not (Test-Path -LiteralPath $executable)) { return $null }
  if (-not (Test-Floor $version)) { return $null }
  # A 32-bit or ARM64 Python starts as well, but FRIDAY's packages exist for the x64 build only.
  if ($lines[2].Trim() -ine 'win-amd64') { return $null }
  return $executable
}

function Registry-Pythons {
  $found = @()
  foreach ($key in @(
      "HKCU:\Software\Python\PythonCore",
      "HKLM:\Software\Python\PythonCore",
      "HKLM:\Software\Wow6432Node\Python\PythonCore")) {
    foreach ($child in (Get-ChildItem -Path $key -ErrorAction SilentlyContinue)) {
      $path = (Get-ItemProperty -Path "$($child.PSPath)\InstallPath" -ErrorAction SilentlyContinue)."(default)"
      if ($path) { $found += (Join-Path $path "python.exe") }
    }
  }
  return $found
}

# The Pythons FRIDAY keeps in her own folder (<root>\runtime\FRIDAY_Python*, <root>\runtime\python-uv\cpython-x.y.z-*), newest
# first: the same two places as electron/python-places.cjs ownBases. The uv folder without a patch number is a junction that
# a move of the folder leaves dead, so it is not taken.
function Own-Pythons {
  if (-not $InstallDir) { return @() }
  $runtime = Join-Path (Split-Path -Parent $InstallDir) 'runtime'
  $found = @()
  foreach ($dir in (Get-ChildItem -Directory -LiteralPath (Join-Path $runtime 'python-uv') -ErrorAction SilentlyContinue)) {
    if ($dir.Name -match '^cpython-(\d+\.\d+\.\d+)-') {
      $found += [pscustomobject]@{ Version = [version]$Matches[1]; Exe = (Join-Path $dir.FullName 'python.exe') }
    }
  }
  $list = @($found | Sort-Object Version -Descending | ForEach-Object { $_.Exe })
  foreach ($dir in (Get-ChildItem -Directory -LiteralPath $runtime -Filter 'FRIDAY_Python*' -ErrorAction SilentlyContinue)) {
    if ($dir.Name -match '^FRIDAY_Python\d*$') { $list += (Join-Path $dir.FullName 'python\python.exe') }
  }
  return @($list | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf })
}

function Folder-Pythons {
  $roots = @()
  foreach ($base in @($env:LOCALAPPDATA, $env:ProgramFiles, ${env:ProgramFiles(x86)}, "C:\")) {
    if (-not $base) { continue }
    $roots += $base
    $roots += (Join-Path $base "Programs\Python")
  }
  # Other user profiles: an installer running elevated sees a different HKCU.
  $users = Split-Path -Parent $env:USERPROFILE
  foreach ($userDir in (Get-ChildItem -Directory -Path $users -ErrorAction SilentlyContinue)) {
    $roots += (Join-Path $userDir.FullName "AppData\Local\Programs\Python")
  }

  $found = @()
  foreach ($root in ($roots | Select-Object -Unique)) {
    if (-not (Test-Path -LiteralPath $root)) { continue }
    $direct = Join-Path $root "python.exe"
    if (Test-Path -LiteralPath $direct) { $found += $direct }
    foreach ($dir in (Get-ChildItem -Directory -Path $root -Filter "Python3*" -ErrorAction SilentlyContinue)) {
      $found += (Join-Path $dir.FullName "python.exe")
    }
  }
  # Newest-looking folders first.
  return ($found | Select-Object -Unique | Sort-Object -Descending)
}

function Find-Python {
  foreach ($exe in (Own-Pythons)) {
    $hit = Probe $exe @()
    if ($hit) { return $hit }
  }
  # A wheel-proven series first, newest first; then any newer series.
  $proven = [version]$WheelProven
  $order = @()
  for ($m = $proven.Minor; $m -ge 12; $m--) { $order += "-3.$m" }
  $order += @("-3", "-3.16", "-3.15")
  foreach ($minor in ($order | Select-Object -Unique)) {
    $hit = Probe "py" @($minor)
    if ($hit) { return $hit }
  }
  foreach ($cmd in @("python", "python3")) {
    $hit = Probe $cmd @()
    if ($hit) { return $hit }
  }
  foreach ($exe in (Registry-Pythons)) {
    $hit = Probe $exe @()
    if ($hit) { return $hit }
  }
  foreach ($exe in (Folder-Pythons)) {
    $hit = Probe $exe @()
    if ($hit) { return $hit }
  }
  return $null
}

function Official-Versions {
  # Newest stable python.org releases that satisfy the floor, newest first.
  $versions = @()
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    $index = Invoke-WebRequest -UseBasicParsing -TimeoutSec 30 -Uri "https://www.python.org/ftp/python/"
    $versions = ([regex]::Matches($index.Content, 'href="(\d+\.\d+\.\d+)/"') |
        ForEach-Object { $_.Groups[1].Value } |
        Where-Object { (Test-Floor $_) -and (Test-WheelProven $_) } |
        Sort-Object { [version]$_ } -Descending |
        Select-Object -First 3)
  } catch { $versions = @() }
  # Last resort when the index is unreachable: the interpreter the build recorded for this EXE, then the floor itself
  # (the last 3.12 release python.org ships a Windows installer for). Nothing else is written down here.
  foreach ($fallback in @((Recorded-PythonVersion), $Floor)) {
    if ($fallback -and (Test-Floor $fallback) -and (Test-WheelProven $fallback) -and ($versions -notcontains $fallback)) {
      $versions += $fallback
    }
  }
  return $versions
}

# The installer runs with the owner's rights, so it must be the Python Software Foundation's own, unaltered file: a
# download that is not validly signed by them is deleted and not run (the next version, then winget, are tried).
function Test-PythonInstallerSignature([string]$file) {
  try {
    $signature = Get-AuthenticodeSignature -LiteralPath $file
    return (($signature.Status -eq 'Valid') -and $signature.SignerCertificate -and
      ($signature.SignerCertificate.GetNameInfo('SimpleName', $false) -ceq 'Python Software Foundation'))
  } catch { return $false }
}

function Install-Official([string]$version) {
  # Always the x64 build, also on Windows on ARM (it runs there emulated): FRIDAY's packages exist for no other.
  $arch = 'amd64'
  $url = "https://www.python.org/ftp/python/$version/python-$version-$arch.exe"
  # A unique random folder per run, so the file name cannot be guessed or planted ahead of the download.
  $runDir = Join-Path $env:TEMP ('friday-python-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Force -Path $runDir | Out-Null
  $file = Join-Path $runDir "python-$version-$arch.exe"
  Write-Host "FRIDAY: downloading official Python $version installer..."
  $downloaded = $false
  try {
    [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    Invoke-WebRequest -UseBasicParsing -TimeoutSec 900 -Uri $url -OutFile $file
    if ((Test-Path -LiteralPath $file) -and ((Get-Item -LiteralPath $file).Length -gt 0)) {
      $downloaded = $true
    }
  } catch {
    Write-Host "FRIDAY: Invoke-WebRequest failed for $version"
  }
  if (-not $downloaded -and (Get-Command curl.exe -ErrorAction SilentlyContinue)) {
    if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue }
    & curl.exe --fail --location --silent --show-error --retry 3 --retry-delay 2 --output $file $url
    if ($LASTEXITCODE -eq 0 -and (Test-Path -LiteralPath $file) -and ((Get-Item -LiteralPath $file).Length -gt 0)) {
      $downloaded = $true
    } else {
      Write-Host "FRIDAY: curl.exe failed for $version"
    }
  }
  if (-not $downloaded) {
    Write-Host "FRIDAY: download failed for $version"
    Remove-Item -LiteralPath $runDir -Recurse -Force -ErrorAction SilentlyContinue
    return $false
  }
  if (-not (Test-PythonInstallerSignature $file)) {
    Write-Host "FRIDAY: the Python $version installer is not validly signed by the Python Software Foundation - not run"
    Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $runDir -Recurse -Force -ErrorAction SilentlyContinue
    return $false
  }
  Write-Host "FRIDAY: installing Python $version silently..."
  # Per-user install keeps Setup unattended and needs no extra elevation.
  $process = Start-Process -FilePath $file -Wait -PassThru -ArgumentList @(
    "/quiet", "InstallAllUsers=0", "PrependPath=1", "Include_pip=1",
    "Include_launcher=1", "Include_test=0", "SimpleInstall=1"
  )
  Remove-Item -LiteralPath $runDir -Recurse -Force -ErrorAction SilentlyContinue
  return ($process -and ($process.ExitCode -eq 0 -or $process.ExitCode -eq 3010 -or $process.ExitCode -eq 1638))
}

# winget names each Python series on its own (Python.Python.3.14): the series the build packed in this EXE
# (Recorded-PythonVersion), else the newest pythonPrefer series of the shipped config that is not above the wheel-proven
# one (WheelProven only when the config cannot be read), then every older series down to the floor.
function Winget-Ids {
  $top = [version]$WheelProven
  $recorded = Recorded-PythonVersion
  if ($recorded) {
    $top = [version]$recorded
  } else {
    $first = @(Read-ShippedPrefer | Where-Object { Test-WheelProven $_ } | Sort-Object { [version]$_ } -Descending) | Select-Object -First 1
    if ($first) { $top = [version]$first }
  }
  $ids = @()
  for ($m = $top.Minor; $m -ge ([version]$Floor).Minor; $m--) { $ids += "Python.Python.$($top.Major).$m" }
  return $ids
}

function Install-WingetPython {
  if (-not (Get-Command winget.exe -ErrorAction SilentlyContinue)) { return $false }
  foreach ($id in (Winget-Ids)) {
    Write-Host "FRIDAY: trying winget $id"
    & winget.exe install --id $id --exact --source winget --silent --accept-package-agreements --accept-source-agreements --disable-interactivity
    $code = $LASTEXITCODE
    if ($code -eq 0 -or $code -eq -1978335189 -or $code -eq -1978335212 -or $code -eq -1978335135) {
      if (Find-Python) { return $true }
    }
  }
  return $false
}

# The interpreter path goes to the result file as UTF-8 without a BOM: an ASCII file would turn every non-ASCII
# character of a profile folder (a Hindi user name) into '?', and the path would no longer exist. repair-runtime.ps1
# reads it back as UTF-8 (Read-PathFile).
function Write-PathFile([string]$path, [string]$text) {
  [IO.File]::WriteAllText($path, $text, (New-Object Text.UTF8Encoding($false)))
}

# ----------------------------------------------------------------- main flow
$existing = Find-Python
if ($existing) {
  Write-Host "FRIDAY: reusing installed Python at $existing"
  Write-PathFile $OutFile $existing
  exit 0
}

foreach ($version in (Official-Versions)) {
  foreach ($attempt in 1..2) {
    if (Install-Official $version) {
      $found = Find-Python
      if ($found) {
        Write-Host "FRIDAY: installed Python at $found"
        Write-PathFile $OutFile $found
        exit 0
      }
    }
    Start-Sleep -Seconds 2
  }
  # A partially successful install may still have registered an interpreter.
  $found = Find-Python
  if ($found) {
    Write-PathFile $OutFile $found
    exit 0
  }
}

Write-Host "FRIDAY: no supported Python could be installed from python.org"
if (Install-WingetPython) {
  $found = Find-Python
  if ($found) {
    Write-Host "FRIDAY: installed Python at $found"
    Write-PathFile $OutFile $found
    exit 0
  }
}

Write-Host "FRIDAY: no supported Python could be installed"
exit 1
