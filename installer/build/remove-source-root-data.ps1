# FRIDAY - remove FRIDAY's own data from a source checkout that is also the FRIDAY folder.
#
# "Delete all FRIDAY data" normally removes the whole FRIDAY folder. When that folder is the Git checkout FRIDAY
# was built from, the folder also holds the owner's source code, Git history and build output, which are not FRIDAY
# data and must never be deleted by an uninstall. This keeps the source and what the build made, and removes the rest of
# FRIDAY's: the data folders, the owner's own items, models and installations, his settings and keys in config with their
# safety copies, and the records at the root. A .gitkeep file of an older checkout is left in place.
#
# Every list below is held equal to the one table of folders (PATHS in electron/friday-contract.cjs) by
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
  'workspace', 'sandbox', 'browser', 'cache', 'runtime', 'updates', 'assets', 'glossary', '.friday-dev'
)
# What else is the owner's or was put here by FRIDAY, in folders that also hold source or that no data list names. Build output
# (release, dist-desktop, node_modules, .venv, installer\installers) and the update records (system) stay with the code.
$otherFolders = @(
  '.cache', '.friday-trash', 'agents\custom', 'agents\installed', 'agents\manifests', 'Character',
  'config\connector-imports', 'config\security', 'config\user', 'debug', 'engines',
  'installer\logs', 'installer\packs', 'models', 'modules\ai', 'modules\custom', 'modules\manifests',
  'modules\system\usage-analytics', 'modules\ui', 'plugins\data', 'plugins\disabled', 'plugins\installed',
  'plugins\manifests', 'plugins\marketplace', 'plugins\sandbox', 'plugins\updates', 'reports',
  'resources\assets', 'resources\fonts', 'resources\sounds', 'resources\voices', 'Restored', 'samples',
  'skills\custom', 'skills\experimental', 'skills\installed', 'skills\manifests', 'tools\custom',
  'tools\developer\log-tailer', 'tools\filesystem\fs-archive', 'tools\filesystem\fs-search', 'tools\manifests',
  'tools\network\http-client', 'tools\system\clipboard', 'training', 'voice-eval', 'workflows\active',
  'workflows\history', 'workflows\manifests', 'workflows\saved', 'workflows\schedules', 'workflows\templates'
)
# An older FRIDAY made these and never put anything in them: one goes only while no file is in it. A file in one is the owner's.
$emptyFolders = @(
  'ai', 'backend', 'experimental', 'frontend', 'providers'
)
# The data of FRIDAY Test goes too, unless FRIDAY Test is installed here or an update set its data aside.
$testData = Join-Path $full 'profiles'
$testStays = (Test-Path -LiteralPath (Join-Path $full 'TestApp\FRIDAY.exe')) -or
  [bool](Get-ChildItem -LiteralPath $testData -Force | Where-Object { $_.Name -like '.test-keep-*' })
if (-not $testStays) { $otherFolders += 'profiles' }
$configState = @(
  '.seed-state.json', 'build-root.json', 'builtins-last.json', 'capabilities.json', 'capability-packs.json',
  'companion-features.json', 'companion.json', 'connectors.json', 'dev-changesets.json', 'feeds.json', 'first-run.json',
  'friday-camera.json', 'friday-preferences.json', 'friday-screen-vision.json', 'friday-settings.json',
  'friday-storage.json', 'friday.json', 'github.json', 'http-collections.json', 'install-extensions.user.json',
  'mcp-servers.json', 'models.json', 'paths.json', 'permissions.json', 'provider-access.json', 'provider-endpoints.json',
  'provider-keys.json', 'providers.json', 'radio-favourites.json', 'reading-list.json', 'services.json',
  'voice-ear-usage.json', 'window-layouts.json', 'work-setups.json'
)
$rootFiles = @(
  '.friday-boot-probe', 'boot.json', 'friday.json', 'FRIDAY-FOLDERS.txt', 'integrity.json', 'inventory.json',
  'manifest.json', 'permissions.json', 'registry.json', 'root.json', 'storage.json', 'transfers.json', 'version.json',
  'workspace.json'
)
# A safety copy or a half-written file beside one of these holds the same keys and settings.
$copyEnding = '(?:\.\d+){0,2}(?:\.(?:bak|partial|part|tmp|stale|swap|corrupt-.*))+$'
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

# The files of these names in a folder, each with its safety copies.
function Get-Named([string]$Folder, [string[]]$Names) {
  return @(Get-ChildItem -LiteralPath $Folder -Force | Where-Object {
    (-not $_.PSIsContainer) -and ($Names -contains ($_.Name -replace $copyEnding, ''))
  })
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

foreach ($name in ($dataFolders + $otherFolders)) { Remove-Contents (Join-Path $full $name) }
foreach ($name in $emptyFolders) {
  if (@(Get-LeftIn (Join-Path $full $name) $false).Count -eq 0) { Remove-Contents (Join-Path $full $name) }
}
$config = Join-Path $full 'config'
# The owner's own list for the memory test, beside FRIDAY's.
$bench = Join-Path $full 'testing\memory-bench'
foreach ($item in (@(Get-Named $config $configState) + @(Get-Named $full $rootFiles))) {
  Remove-Item -LiteralPath $item.FullName -Force
}
foreach ($item in @(Get-ChildItem -LiteralPath $bench -Filter 'owner*' -Force)) {
  if (-not $item.PSIsContainer) { Remove-Item -LiteralPath $item.FullName -Force }
}

$left = @()
foreach ($name in ($dataFolders + $otherFolders)) { $left += @(Get-LeftIn (Join-Path $full $name) $false) }
foreach ($item in (@(Get-Named $config $configState) + @(Get-Named $full $rootFiles))) { $left += $item.FullName }
Exit-WithVerdict $left
