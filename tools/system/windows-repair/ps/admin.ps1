# FRIDAY - tools/system/windows-repair - ps/admin.ps1
# The one helper that runs as administrator, after the owner approves the Windows UAC prompt himself. It knows a
# fixed list of operations; parameters arrive only as -Json <base64 JSON> and are checked again here, and no text
# from them ever reaches a command line except a drive letter that was matched first. The answer goes to a result
# file in FRIDAY's own temp folder (an elevated console cannot be read), progress to a second file, and a "cancel"
# file asks it to stop.
param([string]$Json = '')
$ErrorActionPreference = 'Stop'
$utf8 = New-Object System.Text.UTF8Encoding($false)
$p = $utf8.GetString([System.Convert]::FromBase64String($Json)) | ConvertFrom-Json
$system32 = Join-Path $env:SystemRoot 'System32'

# The three files live together in a folder FRIDAY made for this one run, and are created, never replaced.
$folder = [System.IO.Path]::GetDirectoryName([string]$p.result)
if ([System.IO.Path]::GetFileName($folder) -notlike 'friday-job-*') { throw 'Not a FRIDAY job folder.' }
foreach ($file in @($p.cancel, $p.progress)) {
  if ([System.IO.Path]::GetDirectoryName([string]$file) -ne $folder) { throw 'Not a FRIDAY job file.' }
}

function New-JobFile([string]$path) {
  return (New-Object System.IO.FileStream($path, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::ReadWrite))
}

function Send($value) {
  $bytes = $utf8.GetBytes((ConvertTo-Json -InputObject $value -Depth 6 -Compress))
  $stream = New-JobFile ([string]$p.result)
  try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Dispose() }
}

$script:ProgressStream = $null
function Show-Progress([string]$number) {
  try {
    if ($null -eq $script:ProgressStream) { $script:ProgressStream = New-JobFile ([string]$p.progress) }
    $bytes = $utf8.GetBytes($number.PadRight(8).Substring(0, 8))
    [void]$script:ProgressStream.Seek(0, [System.IO.SeekOrigin]::Begin)
    $script:ProgressStream.Write($bytes, 0, $bytes.Length)
    $script:ProgressStream.Flush()
  } catch { }
}

function Test-Cancel { return (Test-Path -LiteralPath ([string]$p.cancel)) }

# Runs one Windows program, follows its percentages and ends it when FRIDAY asks to stop.
function Invoke-Tool([string]$exe, [string]$arguments, [System.Text.Encoding]$encoding) {
  $info = New-Object System.Diagnostics.ProcessStartInfo
  $info.FileName = $exe
  $info.Arguments = $arguments
  $info.UseShellExecute = $false
  $info.CreateNoWindow = $true
  $info.RedirectStandardOutput = $true
  $info.StandardOutputEncoding = $encoding
  $proc = [System.Diagnostics.Process]::Start($info)
  $text = New-Object System.Text.StringBuilder
  $buffer = New-Object 'char[]' 4096
  $cancelled = $false
  $last = ''
  $task = $proc.StandardOutput.ReadAsync($buffer, 0, $buffer.Length)
  while ($true) {
    if ($task.Wait(500)) {
      $n = $task.Result
      if ($n -le 0) { break }
      [void]$text.Append((New-Object string($buffer, 0, $n)))
      $from = [Math]::Max(0, $text.Length - 400)
      $found = [regex]::Matches($text.ToString($from, $text.Length - $from), '(\d{1,3}(?:[.,]\d+)?)\s*%')
      if ($found.Count -gt 0) {
        $now = $found[$found.Count - 1].Groups[1].Value.Replace(',', '.')
        if ($now -ne $last) { $last = $now; Show-Progress $now }
      }
      $task = $proc.StandardOutput.ReadAsync($buffer, 0, $buffer.Length)
    }
    if (Test-Cancel) {
      $cancelled = $true
      try { & (Join-Path $system32 'taskkill.exe') /PID $proc.Id /T /F 2>&1 | Out-Null } catch { }
      break
    }
  }
  [void]$proc.WaitForExit(15000)
  $code = $null
  if ($proc.HasExited) { $code = $proc.ExitCode }
  $all = $text.ToString()
  if ($all.Length -gt 60000) { $all = $all.Substring($all.Length - 60000) }
  return @{ code = $code; text = $all; cancelled = $cancelled }
}

# What sfc itself wrote to the servicing log since it started: these [SR] lines are English on every Windows.
function Read-SfcLog([string]$since) {
  $log = Join-Path $env:SystemRoot 'Logs\CBS\CBS.log'
  $broken = New-Object System.Collections.Generic.List[string]
  $repaired = 0
  $seen = $false
  if (-not (Test-Path -LiteralPath $log)) { return @{ read = $false } }
  $stream = New-Object System.IO.FileStream($log, [System.IO.FileMode]::Open, [System.IO.FileAccess]::Read, [System.IO.FileShare]::ReadWrite)
  $reader = New-Object System.IO.StreamReader($stream)
  try {
    while ($null -ne ($line = $reader.ReadLine())) {
      if ($line.IndexOf('[SR]') -lt 0 -or $line.Length -lt 20) { continue }
      if ([string]::CompareOrdinal($line.Substring(0, 19), $since) -lt 0) { continue }
      $seen = $true
      if ($line -match 'Cannot repair member file') {
        # The name stands in single or double quotes, depending on the Windows build. A line without one still counts.
        $name = 'a file without a name in the log'
        if ($line -match '[''"]([^''"]+)[''"]') { $name = $Matches[1] }
        if (-not $broken.Contains($name) -and $broken.Count -lt 40) { $broken.Add($name) }
      } elseif ($line -match 'Repair(ed|ing) (corrupted )?file') { $repaired++ }
    }
  } finally { $reader.Dispose() }
  return @{ read = $seen; notRepaired = @($broken); repaired = $repaired }
}

function Get-Points {
  return @(Get-ComputerRestorePoint | ForEach-Object {
      @{ id = [int]$_.SequenceNumber; description = [string]$_.Description; type = [int]$_.RestorePointType; time = [System.Management.ManagementDateTimeConverter]::ToDateTime($_.CreationTime).ToString('o') }
    })
}

function Set-Hosts([string]$change, [string]$ip, [string]$name) {
  $address = $null
  if ($change -eq 'add' -and -not [System.Net.IPAddress]::TryParse($ip, [ref]$address)) { throw 'Not an IP address.' }
  if ($change -ne 'clear' -and $name -notmatch '^(?=.{1,253}$)[A-Za-z0-9]([A-Za-z0-9-]{0,62})(\.[A-Za-z0-9]([A-Za-z0-9-]{0,62}))*$') { throw 'Not a host name.' }
  $file = Join-Path $system32 'drivers\etc\hosts'
  # Latin-1 keeps every byte the file already has, whatever encoding it was saved in.
  $bytesAsText = [System.Text.Encoding]::GetEncoding(28591)
  $old = ''
  if (Test-Path -LiteralPath $file) { $old = [System.IO.File]::ReadAllText($file, $bytesAsText) }
  $begin = '# BEGIN FRIDAY'
  $end = '# END FRIDAY'
  $kept = New-Object System.Collections.Generic.List[string]
  $mine = New-Object System.Collections.Generic.List[string]
  $inside = $false
  $lines = @($old -split "\r?\n")
  if ($lines.Count -gt 0 -and $lines[$lines.Count - 1] -eq '') { $lines = @($lines | Select-Object -First ($lines.Count - 1)) }
  $begins = @($lines | Where-Object { $_.Trim() -eq $begin }).Count
  $ends = @($lines | Where-Object { $_.Trim() -eq $end }).Count
  if ($begins -ne $ends -or $begins -gt 1) { throw 'The FRIDAY block in the hosts file was changed by hand. Repair its BEGIN and END lines first.' }
  foreach ($line in $lines) {
    if ($line.Trim() -eq $begin) { $inside = $true; continue }
    if ($line.Trim() -eq $end) { $inside = $false; continue }
    if ($inside) { if ($line.Trim()) { $mine.Add($line.Trim()) } } else { $kept.Add($line) }
  }
  $next = New-Object System.Collections.Generic.List[string]
  $removed = 0
  foreach ($line in $mine) {
    $parts = @($line -split '\s+')
    if ($change -eq 'clear' -or ($parts.Count -gt 1 -and $parts[1] -ieq $name)) { $removed++ } else { $next.Add($line) }
  }
  if ($change -eq 'remove' -and $removed -eq 0) { return @{ ok = $false; error = ('FRIDAY has no hosts entry for ' + $name + '. Entries it did not write are left alone.') } }
  if ($change -eq 'add') {
    # An earlier line of the owner's would win over this one, so the change would do nothing.
    foreach ($line in $kept) {
      if (@(($line -split '#')[0].Trim() -split '\s+' | Select-Object -Skip 1) -contains $name) { return @{ ok = $false; error = ('The hosts file already has its own line for ' + $name + ', which FRIDAY did not write. Change that line by hand.') } }
    }
  }
  if ($change -eq 'add') { $next.Add($address.ToString() + "`t" + $name.ToLowerInvariant()) }
  while ($kept.Count -gt 0 -and -not $kept[$kept.Count - 1].Trim()) { $kept.RemoveAt($kept.Count - 1) }
  if ($next.Count -gt 0) {
    if ($kept.Count -gt 0) { $kept.Add('') }
    $kept.Add($begin); foreach ($line in $next) { $kept.Add($line) }; $kept.Add($end)
  }
  $new = ($kept -join "`r`n") + "`r`n"
  $backup = Join-Path $system32 'drivers\etc\hosts.friday.bak'
  $readOnly = $false
  if (Test-Path -LiteralPath $file) {
    Copy-Item -LiteralPath $file -Destination $backup -Force
    $readOnly = (Get-Item -LiteralPath $file -Force).IsReadOnly
    if ($readOnly) { Set-ItemProperty -LiteralPath $file -Name IsReadOnly -Value $false }
  }
  try { [System.IO.File]::WriteAllText($file, $new, $bytesAsText) }
  finally { if ($readOnly) { Set-ItemProperty -LiteralPath $file -Name IsReadOnly -Value $true } }
  $check = [System.IO.File]::ReadAllText($file, $bytesAsText)
  if ($check -cne $new) { return @{ ok = $false; error = 'Windows or an antivirus changed the hosts file back.' } }
  return @{ ok = $true; entries = @($next); removed = $removed; backup = $backup }
}

try {
  if (Test-Cancel) { Send @{ ok = $false; cancelled = $true; error = 'Stopped before it started.' }; exit 0 }
  switch ([string]$p.op) {
    'sfc' {
      $since = [DateTime]::Now.ToString('yyyy-MM-dd HH:mm:ss', [System.Globalization.CultureInfo]::InvariantCulture)
      $run = Invoke-Tool (Join-Path $system32 'sfc.exe') '/scannow' ([System.Text.Encoding]::Unicode)
      $log = @{ read = $false }
      try { $log = Read-SfcLog $since } catch { }
      Send @{ ok = (-not $run.cancelled); cancelled = $run.cancelled; code = $run.code; text = $run.text; log = $log }
    }
    'image' {
      $verb = @{ check = '/CheckHealth'; scan = '/ScanHealth'; repair = '/RestoreHealth' }[[string]$p.mode]
      if (-not $verb) { throw 'Not an image operation.' }
      $run = Invoke-Tool (Join-Path $system32 'dism.exe') ('/Online /English /Cleanup-Image ' + $verb) ([System.Text.Encoding]::UTF8)
      Send @{ ok = (-not $run.cancelled); cancelled = $run.cancelled; code = $run.code; text = $run.text }
    }
    'print_queue' {
      $spool = $null
      try { $spool = [string](Get-ItemProperty -LiteralPath 'HKLM:\SYSTEM\CurrentControlSet\Control\Print\Printers' -Name DefaultSpoolDirectory).DefaultSpoolDirectory } catch { }
      if (-not $spool) { $spool = Join-Path $system32 'spool\PRINTERS' }
      $removed = 0
      $left = 0
      Stop-Service -Name Spooler -Force
      try {
        foreach ($file in @(Get-ChildItem -LiteralPath $spool -File -Force | Where-Object { @('.spl', '.shd') -contains $_.Extension.ToLowerInvariant() })) {
          try { Remove-Item -LiteralPath $file.FullName -Force; $removed++ } catch { $left++ }
        }
      } finally { Start-Service -Name Spooler }
      Send @{ ok = $true; removed = $removed; left = $left; spooler = [string](Get-Service -Name Spooler).Status }
    }
    'disk' {
      $letter = [string]$p.drive
      if ($letter -notmatch '^[A-Za-z]$') { throw 'Not a drive letter.' }
      $volume = Get-Volume -DriveLetter $letter
      $job = Repair-Volume -DriveLetter $letter -Scan -AsJob
      while ($job.State -eq 'Running' -or $job.State -eq 'NotStarted') {
        if (Test-Cancel) { Stop-Job $job; Send @{ ok = $false; cancelled = $true }; exit 0 }
        Start-Sleep -Milliseconds 500
      }
      $answer = [string](Receive-Job $job -ErrorAction Stop | Select-Object -First 1)
      $disks = @()
      try {
        $disks = @(Get-Partition -DriveLetter $letter | Get-Disk | Get-PhysicalDisk | ForEach-Object {
            $row = @{ name = [string]$_.FriendlyName; media = [string]$_.MediaType; health = [string]$_.HealthStatus }
            try { $count = $_ | Get-StorageReliabilityCounter; $row.wearPercent = $count.Wear; $row.temperatureC = $count.Temperature; $row.readErrors = $count.ReadErrorsUncorrected } catch { }
            $row
          })
      } catch { }
      Send @{ ok = $true; answer = $answer; fileSystem = [string]$volume.FileSystem; volumeHealth = [string]$volume.HealthStatus; disks = $disks }
    }
    'restore_point' {
      $description = ([string]$p.description -replace '[\x00-\x1f]', ' ').Trim()
      if (-not $description) { $description = 'FRIDAY restore point' }
      $enabled = $null
      try { $enabled = [int](Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\SystemRestore' -Name RPSessionInterval).RPSessionInterval } catch { }
      if ($enabled -eq 0) { Send @{ ok = $false; protectionOff = $true }; exit 0 }
      $before = @(Get-Points | ForEach-Object { $_.id })
      $warnings = @()
      Checkpoint-Computer -Description $description -RestorePointType 'MODIFY_SETTINGS' -WarningAction SilentlyContinue -WarningVariable warnings
      $points = @(Get-Points)
      $new = @($points | Where-Object { $before -notcontains $_.id })
      Send @{ ok = $true; created = ($new.Count -gt 0); points = $points; warnings = @($warnings | ForEach-Object { [string]$_ }) }
    }
    'hosts' { Send (Set-Hosts ([string]$p.change) ([string]$p.ip) ([string]$p.host)) }
    default { Send @{ ok = $false; error = 'Unknown operation.' } }
  }
} catch {
  try { Send @{ ok = $false; error = [string]$_.Exception.Message } } catch { exit 1 }
} finally {
  if ($null -ne $script:ProgressStream) { $script:ProgressStream.Dispose() }
}
exit 0
