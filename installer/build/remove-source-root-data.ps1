# FRIDAY - remove FRIDAY's own data from a source checkout that is also the FRIDAY folder.
#
# "Delete all FRIDAY data" normally removes the whole FRIDAY folder. When that folder is the Git checkout FRIDAY
# was built from, the folder also holds the owner's source code, Git history and build output, which are not FRIDAY
# data and must never be deleted by an uninstall. This keeps every source and shared folder and removes only what
# FRIDAY itself created: the data folders, downloaded model weights, the owner's settings and keys in config, and the
# index files at the root. A .gitkeep file is left in place so the checkout still has the folder layout it tracks.
#
# The folder lists below are pinned to electron/friday-contract.cjs (OWNERSHIP.data) and the config state files by
# core/__tests__/uninstall-source-root.test.ts.
#
# -Folders "memory,database," (a checkout FRIDAY did not make): only those of FRIDAY's eight data folders are emptied, their
# placeholders kept, and in models only downloaded weights go. Nothing else in the checkout is touched.
#
# Exit codes: 0 done; 1 something this run should have removed is still there (each is named on a "Still present:"
# line, so the uninstaller keeps the pointer and says so); 2 refused (a drive root, a folder that is itself
# a link, or a folder that is not FRIDAY's source checkout), nothing touched.
param(
  [Parameter(Mandatory = $true)]
  [string]$Root,
  [string]$Folders = ''
)

$ErrorActionPreference = 'SilentlyContinue'
$full = [IO.Path]::GetFullPath($Root).TrimEnd('\')

function Test-Link($Item) {
  return [bool]($Item.Attributes -band [IO.FileAttributes]::ReparsePoint)
}

# A junction or a symbolic link is never followed: the link itself goes and what it points to is not touched.
function Remove-Link($Item) {
  if ($Item.PSIsContainer) {
    try { [IO.Directory]::Delete($Item.FullName) } catch { }
  } else {
    Remove-Item -LiteralPath $Item.FullName -Force
  }
}

# The folder as an item (a link that points nowhere included), or nothing when it is not there.
function Get-Self([string]$Path) {
  return (Get-Item -LiteralPath $Path -Force)
}

# Only FRIDAY's own source checkout is handled here: the folder that holds FRIDAY's build script. A ".git" folder alone is
# every project's, so a foreign repository (and any drive root) is refused and nothing in it is touched.
$isSource = Test-Path -LiteralPath (Join-Path $full 'scripts\build-windows.cmd')
if ($full.Length -le 3 -or -not $isSource) { exit 2 }

# A FRIDAY folder that is itself a junction or a symbolic link is never cleaned through: what it points at may be any folder.
# The uninstaller hands over the folder as Windows really spells it, so a link here means something else changed it.
$self = Get-Item -LiteralPath $full -Force
if ($self -and ($self.Attributes -band [IO.FileAttributes]::ReparsePoint)) { exit 2 }

$dataFolders = @(
  'memory', 'conversations', 'brain-data', 'database', 'security', 'voices', 'downloads', 'logs', 'backup',
  'backups', 'temporary', 'library', 'knowledge', 'data', 'state', 'preferences', 'tasks', 'projects',
  'workspace', 'sandbox', 'browser', 'cache', 'runtime', 'updates', '.friday-dev'
)
$configState = @(
  'build-root.json', 'capabilities.json', 'connectors.json', 'dev-changesets.json', 'first-run.json',
  'friday-camera.json', 'friday-preferences.json', 'friday-screen-vision.json', 'friday-settings.json',
  'friday-storage.json', 'github.json', 'install-extensions.user.json', 'provider-access.json',
  'provider-endpoints.json', 'provider-keys.json'
)
$configFolders = @('user', 'security')
$rootFiles = @('inventory.json', 'integrity.json')
$weightPatterns = @('*.gguf', '*.bin', '*.onnx', '*.safetensors')

# Files go, except Git's placeholders (.gitkeep, .gitignore); folders go once they are empty, deepest first; a folder that still
# holds a placeholder stays.
$placeholders = @('.gitkeep', '.gitignore')
function Remove-Tree([string]$Folder) {
  foreach ($item in @(Get-ChildItem -LiteralPath $Folder -Force)) {
    if (Test-Link $item) { Remove-Link $item; continue }
    if ($item.PSIsContainer) { Remove-Tree $item.FullName; continue }
    if ($placeholders -notcontains $item.Name) { Remove-Item -LiteralPath $item.FullName -Force }
  }
  if (-not (Get-ChildItem -LiteralPath $Folder -Force)) { Remove-Item -LiteralPath $Folder -Force }
}

function Remove-Contents([string]$Folder) {
  $self = Get-Self $Folder
  if (-not $self) { return }
  if (Test-Link $self) { Remove-Link $self; return }
  Remove-Tree $Folder
}

function Test-Weight($item) {
  foreach ($pattern in $weightPatterns) { if ($item.Name -like $pattern) { return $true } }
  return $false
}

# Downloaded model weights only, found without following a link.
function Remove-Weights([string]$Folder) {
  foreach ($item in @(Get-ChildItem -LiteralPath $Folder -Force)) {
    if (Test-Link $item) { continue }
    if ($item.PSIsContainer) { Remove-Weights $item.FullName; continue }
    if (Test-Weight $item) { Remove-Item -LiteralPath $item.FullName -Force }
  }
}

# What a removal left behind, found the same way it was removed (no link is entered): every file other than a placeholder,
# and every link, in a data folder; with -WeightsOnly, only the weight files. A program that still holds a file (a model
# server, the kernel's database) is the usual reason, so the uninstaller must hear about it.
function Get-LeftIn([string]$Folder, [bool]$WeightsOnly) {
  $self = Get-Self $Folder
  if (-not $self) { return @() }
  if (Test-Link $self) {
    if ($WeightsOnly) { return @() }
    return @($self.FullName)
  }
  if (-not $self.PSIsContainer) { return @($self.FullName) }
  $left = @()
  foreach ($item in @(Get-ChildItem -LiteralPath $Folder -Force)) {
    if (Test-Link $item) {
      if (-not $WeightsOnly) { $left += $item.FullName }
      continue
    }
    if ($item.PSIsContainer) { $left += @(Get-LeftIn $item.FullName $WeightsOnly); continue }
    if ($WeightsOnly) {
      if (Test-Weight $item) { $left += $item.FullName }
    } elseif ($placeholders -notcontains $item.Name) {
      $left += $item.FullName
    }
  }
  return $left
}

function Exit-WithVerdict($Left) {
  $all = @($Left)
  if ($all.Count -eq 0) { exit 0 }
  foreach ($path in ($all | Select-Object -First 20)) { Write-Output "Still present: $path" }
  if ($all.Count -gt 20) { Write-Output ("Still present: {0} more" -f ($all.Count - 20)) }
  exit 1
}

if ($Folders) {
  $named = @('memory', 'conversations', 'brain-data', 'database', 'security', 'voices', 'models', 'runtime')
  $chosen = @()
  foreach ($name in ($Folders -split ',')) {
    if ($named -notcontains $name) { continue }
    $chosen += $name
    $folder = Join-Path $full $name
    if (-not (Get-Self $folder)) { continue }
    if ($name -eq 'models') {
      if (-not (Test-Link (Get-Item -LiteralPath $folder -Force))) { Remove-Weights $folder }
    } else { Remove-Contents $folder }
  }
  $left = @()
  foreach ($name in $chosen) { $left += @(Get-LeftIn (Join-Path $full $name) ($name -eq 'models')) }
  Exit-WithVerdict $left
}

foreach ($name in $dataFolders) { Remove-Contents (Join-Path $full $name) }
foreach ($name in $configFolders) { Remove-Contents (Join-Path $full "config\$name") }
foreach ($name in $configState) { Remove-Item -LiteralPath (Join-Path $full "config\$name") -Force }
foreach ($name in $rootFiles) { Remove-Item -LiteralPath (Join-Path $full $name) -Force }

$models = Join-Path $full 'models'
if (Test-Path -LiteralPath $models) {
  if (-not (Test-Link (Get-Item -LiteralPath $models -Force))) { Remove-Weights $models }
}

$left = @()
foreach ($name in $dataFolders) { $left += @(Get-LeftIn (Join-Path $full $name) $false) }
foreach ($name in $configFolders) { $left += @(Get-LeftIn (Join-Path $full "config\$name") $false) }
foreach ($name in $configState) { $left += @(Get-LeftIn (Join-Path $full "config\$name") $false) }
foreach ($name in $rootFiles) { $left += @(Get-LeftIn (Join-Path $full $name) $false) }
$left += @(Get-LeftIn $models $true)
Exit-WithVerdict $left
