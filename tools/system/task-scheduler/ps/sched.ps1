# FRIDAY - tools/system/task-scheduler - ps/sched.ps1
# Reads every scheduled task; changes only tasks in the \FRIDAY\ folder (the path is fixed here, never taken
# from the caller for a change). A created task can only open a file with its default app or start FRIDAY with
# --run-workflow <id>; never an arbitrary command. Parameters arrive only as -Json <base64 JSON>.
param([string]$Json = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Send($value) { [Console]::Out.Write((ConvertTo-Json -InputObject $value -Depth 6 -Compress)) }

$p = New-Object PSObject
if ($Json) { $p = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($Json)) | ConvertFrom-Json }

$Folder = '\FRIDAY\'
# The same list as lib/parse-sched.cjs PROGRAM_TYPE: file types Windows runs rather than opens.
$ProgramType = '\.(exe|com|bat|cmd|pif|scr|cpl|msi|msp|mst|msc|msix|msixbundle|appx|appxbundle|appinstaller|application|appref-ms|gadget|ps1|psm1|psd1|ps1xml|psc1|vb|vbs|vbe|js|jse|ws|wsf|wsc|wsh|hta|jar|py|pyw|pyc|lnk|url|website|scf|inf|reg|chm|hlp|xll|xbap|iqy|slk|diagcab|settingcontent-ms|library-ms|search-ms|searchconnector-ms|theme|themepack|deskthemepack|sys|dll|ocx)$'
$NamePattern = '^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$'
$FolderPattern = '^\\([A-Za-z0-9 ._-]+\\)*$'

function Check-Name($name) { if ([string]$name -notmatch $NamePattern) { throw 'Task names use letters, digits, space . _ - (up to 64).' } }
function Iso($when) { if ($when -and $when.Year -gt 1999) { return $when.ToString('o') } return $null }

function Info($task) {
  try {
    $i = Get-ScheduledTaskInfo -TaskName $task.TaskName -TaskPath $task.TaskPath
    return @{ lastRun = (Iso $i.LastRunTime); nextRun = (Iso $i.NextRunTime); lastResult = $i.LastTaskResult; missedRuns = $i.NumberOfMissedRuns }
  } catch { return @{ lastRun = $null; nextRun = $null; lastResult = $null; missedRuns = $null } }
}

function Row($task, $withInfo) {
  $row = @{ name = $task.TaskName; folder = $task.TaskPath; state = [string]$task.State; author = $task.Author; description = $(if ($task.Description) { ([string]$task.Description).Substring(0, [Math]::Min(300, ([string]$task.Description).Length)) } else { $null }) }
  if ($withInfo) { $row += (Info $task) }
  return $row
}

function Own($name) {
  Check-Name $name
  return Get-ScheduledTask -TaskName $name -TaskPath $Folder -ErrorAction Stop
}

try {
  switch ([string]$p.op) {
    'tasks' {
      $folder = [string]$p.folder
      if ($folder) {
        if ($folder -notmatch $FolderPattern) { throw 'A task folder looks like \Microsoft\Windows\ .' }
        $tasks = @(Get-ScheduledTask -TaskPath $folder -ErrorAction SilentlyContinue)
      } else { $tasks = @(Get-ScheduledTask) }
      $withInfo = [bool]$folder -or $tasks.Count -le 60
      Send @{ ok = $true; tasks = @($tasks | ForEach-Object { Row $_ $withInfo }) }
    }
    'task' {
      Check-Name $p.name
      $folder = $(if ($p.folder) { [string]$p.folder } else { $Folder })
      if ($folder -notmatch $FolderPattern) { throw 'A task folder looks like \Microsoft\Windows\ .' }
      $task = Get-ScheduledTask -TaskName ([string]$p.name) -TaskPath $folder -ErrorAction Stop
      $xml = Export-ScheduledTask -TaskName $task.TaskName -TaskPath $task.TaskPath
      Send (@{ ok = $true; xml = [string]$xml } + (Row $task $true))
    }
    'history' {
      Check-Name $p.name
      $folder = $(if ($p.folder) { [string]$p.folder } else { $Folder })
      if ($folder -notmatch $FolderPattern) { throw 'A task folder looks like \Microsoft\Windows\ .' }
      $log = Get-WinEvent -ListLog 'Microsoft-Windows-TaskScheduler/Operational'
      if (-not $log.IsEnabled) {
        Send @{ ok = $true; enabled = $false; events = @() }
      } else {
        $full = $folder + [string]$p.name
        $xpath = "*[EventData[Data[@Name='TaskName']='" + $full + "']]"
        $limit = [Math]::Max(1, [Math]::Min(200, [int]$p.limit))
        $events = @(Get-WinEvent -LogName 'Microsoft-Windows-TaskScheduler/Operational' -FilterXPath $xpath -MaxEvents $limit -ErrorAction SilentlyContinue | ForEach-Object {
          $msg = [string]$_.Message
          @{ time = $_.TimeCreated.ToString('o'); id = $_.Id; level = [string]$_.LevelDisplayName; message = $msg.Substring(0, [Math]::Min(400, $msg.Length)) }
        })
        Send @{ ok = $true; enabled = $true; events = $events }
      }
    }
    'enable' { $t = Own $p.name; Enable-ScheduledTask -InputObject $t | Out-Null; Send (@{ ok = $true } + (Row (Own $p.name) $true)) }
    'disable' { $t = Own $p.name; Disable-ScheduledTask -InputObject $t | Out-Null; Send (@{ ok = $true } + (Row (Own $p.name) $true)) }
    'run' { $t = Own $p.name; Start-ScheduledTask -InputObject $t; Send (@{ ok = $true; started = $true } + (Row (Own $p.name) $false)) }
    'delete' { $t = Own $p.name; Unregister-ScheduledTask -TaskName $t.TaskName -TaskPath $Folder -Confirm:$false; Send @{ ok = $true; deleted = ($Folder + [string]$p.name) } }
    'create' {
      Check-Name $p.name
      $existing = Get-ScheduledTask -TaskName ([string]$p.name) -TaskPath $Folder -ErrorAction SilentlyContinue
      if ($existing) { throw 'A FRIDAY task with that name already exists; delete it first or pick another name.' }
      switch ([string]$p.kind) {
        'open_file' {
          $target = [string]$p.target
          if ($target -match '"' -or -not [System.IO.Path]::IsPathRooted($target) -or -not (Test-Path -LiteralPath $target -PathType Leaf)) { throw 'The file to open must be an existing file, given by its full path.' }
          if ($target -match $ProgramType -or $target -match '[. ]$' -or $target.IndexOf(':', 2) -ge 0) { throw 'A FRIDAY task opens documents, not programs or scripts.' }
          $action = New-ScheduledTaskAction -Execute (Join-Path $env:SystemRoot 'explorer.exe') -Argument ('"' + $target + '"')
        }
        'run_friday_workflow' {
          if ([string]$p.target -notmatch '^[A-Za-z0-9._-]{1,80}$') { throw 'A workflow id uses letters, digits . _ - only.' }
          $exe = [string]$p.exe
          if ($exe -match '"' -or -not (Test-Path -LiteralPath $exe -PathType Leaf)) { throw 'FRIDAY.exe was not found.' }
          $action = New-ScheduledTaskAction -Execute $exe -Argument ('--run-workflow ' + [string]$p.target)
        }
        default { throw 'The task can only open a file or run a FRIDAY workflow.' }
      }
      $user = $env:USERDOMAIN + '\' + $env:USERNAME
      switch ([string]$p.trigger) {
        'once' { $trigger = New-ScheduledTaskTrigger -Once -At ([datetime]$p.at) }
        'daily' { $trigger = New-ScheduledTaskTrigger -Daily -At ([datetime]$p.at) }
        'weekly' { $trigger = New-ScheduledTaskTrigger -Weekly -DaysOfWeek ([string]$p.day) -At ([datetime]$p.at) }
        'logon' { $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user }
        default { throw 'trigger must be once, daily, weekly or logon.' }
      }
      $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 2)
      $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
      try {
        $task = Register-ScheduledTask -TaskName ([string]$p.name) -TaskPath $Folder -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Description 'Created by FRIDAY.'
      } catch {
        if ([string]$_.Exception.Message -match 'denied|0x80070005') { Send @{ ok = $false; needsAdmin = $true; error = 'Windows refused to create the \FRIDAY\ task folder without administrator rights.' }; return }
        throw
      }
      Send (@{ ok = $true; created = ($Folder + [string]$p.name) } + (Row $task $true))
    }
    default { Send @{ ok = $false; error = ('Unknown op: ' + [string]$p.op) } }
  }
} catch {
  Send @{ ok = $false; error = [string]$_.Exception.Message }
}
