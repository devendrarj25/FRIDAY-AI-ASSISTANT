# FRIDAY - two steps of the uninstaller that need more than NSIS can do.
#
# -Step autostart  Nothing may start FRIDAY again while she is removed: scheduled tasks, services, sign-in entries (Run, RunOnce)
#                  and Startup shortcuts that point into the program folder (-AppDir) are stopped and removed. With -Root (an
#                  erase) also those that point into one of FRIDAY's own folders in it. Entries that point at a file of the
#                  owner's beside them, at FRIDAY Test, or anywhere else on the PC are never touched.
# -Step clear      An uninstall that keeps the data: what FRIDAY makes again by herself (caches, scratch) is removed from -Root.
#                  The folders themselves, downloaded speech models and Python packages stay. A link is removed as a link.
#
# The folder lists are held equal to electron/friday-contract.cjs by core/__tests__/uninstall-contract.test.ts.
# Exit codes: 0 done; 1 something is left (each is named on a "Still there:" line); 2 refused, nothing touched.
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('autostart', 'clear')]
  [string]$Step,
  [Parameter(Mandatory = $true)]
  [string]$AppDir,
  [string]$Root = ''
)

$ErrorActionPreference = 'SilentlyContinue'

# The uninstaller is a 32-bit program: the scheduled-task commands and the 64-bit registry view need the 64-bit PowerShell.
if ([Environment]::Is64BitOperatingSystem -and -not [Environment]::Is64BitProcess) {
  $native = Join-Path $env:SystemRoot 'sysnative\WindowsPowerShell\v1.0\powershell.exe'
  if (Test-Path -LiteralPath $native -PathType Leaf) {
    $again = @('-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', $PSCommandPath, '-Step', $Step,
      '-AppDir', $AppDir)
    if ($Root) { $again += @('-Root', $Root) }
    & $native @again
    exit $LASTEXITCODE
  }
}

# FRIDAY's own folders at the top of the FRIDAY folder.
$ownFolders = @(
  '.cache', '.friday-dev', '.friday-trash', 'agents', 'ai', 'assets', 'backend', 'backup', 'backups', 'brain-data',
  'browser', 'cache', 'Character', 'config', 'conversations', 'core', 'data', 'database', 'debug', 'docs',
  'downloads', 'engines', 'experimental', 'frontend', 'glossary', 'installer', 'knowledge', 'library', 'logs',
  'memory', 'models', 'modules', 'plugins', 'preferences', 'projects', 'providers', 'releases', 'reports',
  'resources', 'Restored', 'runtime', 'samples', 'sandbox', 'security', 'skills', 'state', 'system', 'tasks',
  'temporary', 'testing', 'tools', 'training', 'updates', 'voice-eval', 'voices', 'workflows', 'workspace'
)
# Emptied by a keep, and what stays inside them.
$clearFolders = @(
  '.cache', 'cache', 'temporary'
)
$stayFolders = @(
  'cache\stt', 'cache\wheels'
)

$app = [IO.Path]::GetFullPath($AppDir).TrimEnd('\')
$full = ''
if ($Root) { $full = [IO.Path]::GetFullPath($Root).TrimEnd('\') }
$left = New-Object System.Collections.ArrayList

function Test-Link($Item) {
  return [bool]($Item.Attributes -band [IO.FileAttributes]::ReparsePoint)
}

if ($Step -eq 'clear') {
  # The program folder must be the "App" of this very folder, and the folder no drive and no link.
  $self = $null
  if ($full.Length -gt 3) { $self = Get-Item -LiteralPath $full -Force }
  if (-not $self -or (Test-Link $self)) { exit 2 }
  if (-not [string]::Equals([IO.Path]::GetDirectoryName($app), $full, [StringComparison]::OrdinalIgnoreCase)) { exit 2 }

  function Clear-Folder([string]$Folder, [string]$Relative) {
    foreach ($item in @(Get-ChildItem -LiteralPath $Folder -Force)) {
      $name = "$Relative\$($item.Name)"
      if ($stayFolders -contains $name) { continue }
      if (Test-Link $item) {
        # Only the link: what it points to is not in this folder.
        try { $item.Delete() } catch { }
      } elseif ($item.PSIsContainer) {
        Clear-Folder $item.FullName $name
        if (-not (Get-ChildItem -LiteralPath $item.FullName -Force)) { try { $item.Delete() } catch { } }
      } else {
        Remove-Item -LiteralPath $item.FullName -Force
        if (Test-Path -LiteralPath $item.FullName) { [void]$left.Add($item.FullName) }
      }
    }
  }
  foreach ($name in $clearFolders) {
    $folder = Get-Item -LiteralPath (Join-Path $full $name) -Force
    if (-not $folder -or -not $folder.PSIsContainer -or (Test-Link $folder)) { continue }
    Clear-Folder $folder.FullName $name
  }
} else {
  $targets = @($app)
  if ($full.Length -gt 3) { foreach ($name in $ownFolders) { $targets += "$full\$name" } }

  # Does this text name one of the folders, or something in it? The character after the folder must end its name, so
  # "D:\FRIDAY\App" is not found in "D:\FRIDAY\App-notes".
  function Test-PointsAt([string]$Text) {
    if (-not $Text) { return $false }
    $plain = [Environment]::ExpandEnvironmentVariables($Text).Replace('/', '\')
    foreach ($target in $targets) {
      $at = $plain.IndexOf($target, [StringComparison]::OrdinalIgnoreCase)
      while ($at -ge 0) {
        $after = $at + $target.Length
        if ($after -ge $plain.Length -or '\"'';,'.IndexOf($plain[$after]) -ge 0 -or [char]::IsWhiteSpace($plain[$after])) {
          return $true
        }
        $at = $plain.IndexOf($target, $at + 1, [StringComparison]::OrdinalIgnoreCase)
      }
    }
    return $false
  }

  foreach ($task in @(Get-ScheduledTask)) {
    $points = $false
    foreach ($action in @($task.Actions)) {
      if ((Test-PointsAt $action.Execute) -or (Test-PointsAt $action.Arguments) -or (Test-PointsAt $action.WorkingDirectory)) {
        $points = $true
      }
    }
    if (-not $points) { continue }
    $label = "scheduled task $($task.TaskPath)$($task.TaskName)"
    Stop-ScheduledTask -TaskName $task.TaskName -TaskPath $task.TaskPath
    Unregister-ScheduledTask -TaskName $task.TaskName -TaskPath $task.TaskPath -Confirm:$false
    if (Get-ScheduledTask -TaskName $task.TaskName -TaskPath $task.TaskPath) {
      [void]$left.Add("$label (remove it in Task Scheduler as administrator)")
    } else { Write-Output "Removed: $label" }
  }

  foreach ($service in @(Get-CimInstance Win32_Service)) {
    if (-not (Test-PointsAt $service.PathName)) { continue }
    $label = "service $($service.Name)"
    Stop-Service -Name $service.Name -Force
    & "$env:SystemRoot\System32\sc.exe" delete $service.Name | Out-Null
    if ($LASTEXITCODE -eq 0) { Write-Output "Removed: $label" }
    else { [void]$left.Add("$label (remove it as administrator: sc.exe delete $($service.Name))") }
  }

  $current = 'HKCU:\Software\Microsoft\Windows\CurrentVersion'
  foreach ($key in @("$current\Run", "$current\RunOnce")) {
    $values = Get-Item -LiteralPath $key
    if (-not $values) { continue }
    foreach ($name in @($values.GetValueNames())) {
      if (-not (Test-PointsAt ([string]$values.GetValue($name)))) { continue }
      Remove-ItemProperty -LiteralPath $key -Name $name -Force
      Remove-ItemProperty -LiteralPath "$current\Explorer\StartupApproved\Run" -Name $name -Force
      if (@((Get-Item -LiteralPath $key).GetValueNames()) -contains $name) { [void]$left.Add("sign-in entry $name") }
      else { Write-Output "Removed: sign-in entry $name" }
    }
  }

  $startup = [Environment]::GetFolderPath('Startup')
  if ($startup) {
    $shell = New-Object -ComObject WScript.Shell
    foreach ($file in @(Get-ChildItem -LiteralPath $startup -Filter '*.lnk' -Force)) {
      $link = $null
      if ($shell) { $link = $shell.CreateShortcut($file.FullName) }
      if (-not $link) { continue }
      if (-not ((Test-PointsAt $link.TargetPath) -or (Test-PointsAt $link.Arguments))) { continue }
      Remove-Item -LiteralPath $file.FullName -Force
      if (Test-Path -LiteralPath $file.FullName) { [void]$left.Add("Startup shortcut $($file.Name)") }
      else { Write-Output "Removed: Startup shortcut $($file.Name)" }
    }
  }
}

if ($left.Count -eq 0) { exit 0 }
foreach ($item in @($left | Select-Object -First 20)) { Write-Output "Still there: $item" }
if ($left.Count -gt 20) { Write-Output ("Still there: {0} more" -f ($left.Count - 20)) }
exit 1
