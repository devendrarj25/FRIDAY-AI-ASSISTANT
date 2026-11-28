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
param(
  [Parameter(Mandatory = $true)]
  [string]$Root,
  [string]$Folders = ''
)

$ErrorActionPreference = 'SilentlyContinue'
$full = [IO.Path]::GetFullPath($Root).TrimEnd('\')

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

function Test-Link($Item) {
  return [bool]($Item.Attributes -band [IO.FileAttributes]::ReparsePoint)
}

# A junction or a symbolic link is never followed: the link itself goes and what it points to is not touched.
function Remove-Link($Item) {
  if ($Item.PSIsContainer) { [IO.Directory]::Delete($Item.FullName) } else { Remove-Item -LiteralPath $Item.FullName -Force }
}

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
  if (-not (Test-Path -LiteralPath $Folder)) { return }
  $self = Get-Item -LiteralPath $Folder -Force
  if (Test-Link $self) { Remove-Link $self; return }
  Remove-Tree $Folder
}

# Downloaded model weights only, found without following a link.
function Remove-Weights([string]$Folder) {
  foreach ($item in @(Get-ChildItem -LiteralPath $Folder -Force)) {
    if (Test-Link $item) { continue }
    if ($item.PSIsContainer) { Remove-Weights $item.FullName; continue }
    foreach ($pattern in $weightPatterns) { if ($item.Name -like $pattern) { Remove-Item -LiteralPath $item.FullName -Force; break } }
  }
}

if ($Folders) {
  $named = @('memory', 'conversations', 'brain-data', 'database', 'security', 'voices', 'models', 'runtime')
  foreach ($name in ($Folders -split ',')) {
    if ($named -notcontains $name) { continue }
    $folder = Join-Path $full $name
    if (-not (Test-Path -LiteralPath $folder)) { continue }
    if ($name -eq 'models') {
      if (-not (Test-Link (Get-Item -LiteralPath $folder -Force))) { Remove-Weights $folder }
    } else { Remove-Contents $folder }
  }
  exit 0
}

foreach ($name in $dataFolders) { Remove-Contents (Join-Path $full $name) }
foreach ($name in $configFolders) { Remove-Contents (Join-Path $full "config\$name") }
foreach ($name in $configState) { Remove-Item -LiteralPath (Join-Path $full "config\$name") -Force }
foreach ($name in $rootFiles) { Remove-Item -LiteralPath (Join-Path $full $name) -Force }

$models = Join-Path $full 'models'
if (Test-Path -LiteralPath $models) {
  if (-not (Test-Link (Get-Item -LiteralPath $models -Force))) { Remove-Weights $models }
}
exit 0
