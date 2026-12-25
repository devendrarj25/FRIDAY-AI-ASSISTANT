# FRIDAY - tools/system/file-safety - ps/safety.ps1
# Digital signature, Microsoft Defender (state, scans, history, definitions), the "blocked" mark and the restore point
# log. No administrator, nothing here turns protection off or adds an exclusion. Parameters arrive only as
# -Json <base64 JSON>; output is one JSON object on stdout.
param([string]$Json = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Send($value) { [Console]::Out.Write((ConvertTo-Json -InputObject $value -Depth 6 -Compress)) }

$p = New-Object PSObject
if ($Json) { $p = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($Json)) | ConvertFrom-Json }

function Iso($date) {
  if ($null -eq $date) { return $null }
  try { if ($date.Year -lt 1980) { return $null }; return $date.ToString('o') } catch { return $null }
}

function Defender-Tool {
  $places = @()
  try { $places += [string](Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows Defender' -Name InstallLocation).InstallLocation } catch { }
  $places += (Join-Path $env:ProgramFiles 'Windows Defender')
  foreach ($place in $places) {
    if (-not $place) { continue }
    $exe = Join-Path $place 'MpCmdRun.exe'
    if (Test-Path -LiteralPath $exe) { return $exe }
  }
  return $null
}

function Read-Status {
  $s = Get-MpComputerStatus
  return @{
    mode = [string]$s.AMRunningMode; service = [bool]$s.AMServiceEnabled; antivirus = [bool]$s.AntivirusEnabled
    realTime = [bool]$s.RealTimeProtectionEnabled; tamper = [bool]$s.IsTamperProtected
    definitions = [string]$s.AntivirusSignatureVersion; definitionsAt = (Iso $s.AntivirusSignatureLastUpdated)
    quickScanAt = (Iso $s.QuickScanEndTime); fullScanAt = (Iso $s.FullScanEndTime)
  }
}

# Threats Defender recorded since a time, from its own store, else from its event log.
function Read-Threats([DateTime]$since, [int]$limit) {
  $rows = @()
  $source = 'Defender history'
  try {
    $names = @{}
    foreach ($t in @(Get-MpThreat)) { $names[[string]$t.ThreatID] = $t }
    $rows = @(Get-MpThreatDetection | Where-Object { $_.InitialDetectionTime -ge $since } | Sort-Object -Property InitialDetectionTime -Descending | Select-Object -First $limit | ForEach-Object {
        $t = $names[[string]$_.ThreatID]
        $name = $null; $severity = $null
        if ($t) { $name = [string]$t.ThreatName; $severity = [int]$t.SeverityID }
        @{ name = $name; threatId = [string]$_.ThreatID; severity = $severity; status = [int]$_.ThreatStatusID; time = (Iso $_.InitialDetectionTime); resources = @($_.Resources | Select-Object -First 5 | ForEach-Object { [string]$_ }) }
      })
  } catch { $rows = @() }
  if ($rows.Count -eq 0) {
    try {
      $events = @(Get-WinEvent -FilterHashtable @{ LogName = 'Microsoft-Windows-Windows Defender/Operational'; Id = @(1116, 1117); StartTime = $since } -MaxEvents ($limit * 2))
      $rows = @($events | Select-Object -First $limit | ForEach-Object {
          $data = @{}
          foreach ($node in ([xml]$_.ToXml()).Event.EventData.Data) { $data[[string]$node.Name] = [string]$node.'#text' }
          @{ name = $data['Threat Name']; threatId = $data['Threat ID']; severityName = $data['Severity Name']; acted = ($_.Id -eq 1117); time = (Iso $_.TimeCreated); resources = @($data['Path']) }
        })
      if ($rows.Count -gt 0) { $source = 'Defender event log' }
    } catch { }
  }
  return @{ rows = $rows; source = $source }
}

try {
  switch ([string]$p.op) {
    'signature' {
      $sig = Get-AuthenticodeSignature -LiteralPath ([string]$p.path)
      $cert = $sig.SignerCertificate
      $out = @{ ok = $true; status = [string]$sig.Status; message = [string]$sig.StatusMessage; windows = [bool]$sig.IsOSBinary; stamped = ($null -ne $sig.TimeStamperCertificate) }
      if ($cert) { $out.subject = [string]$cert.Subject; $out.issuer = [string]$cert.Issuer; $out.validUntil = (Iso $cert.NotAfter); $out.thumbprint = [string]$cert.Thumbprint }
      Send $out
    }
    'status' {
      $others = @()
      try { $others = @(Get-CimInstance -Namespace 'root/SecurityCenter2' -ClassName AntiVirusProduct | ForEach-Object { @{ name = [string]$_.displayName; state = [int]$_.productState } }) } catch { }
      $defender = $null; $why = $null
      try { $defender = Read-Status } catch { $why = [string]$_.Exception.Message }
      Send @{ ok = $true; defender = $defender; why = $why; products = $others }
    }
    'scan' {
      $exe = Defender-Tool
      if (-not $exe) { Send @{ ok = $false; noDefender = $true }; exit 0 }
      $started = [DateTime]::Now
      $arguments = '-Scan -ScanType 1'
      if ([string]$p.kind -eq 'path') {
        $target = ([string]$p.path).TrimEnd('\')
        if ($target.Contains('"') -or -not (Test-Path -LiteralPath $target)) { Send @{ ok = $false; error = 'That file or folder does not exist.' }; exit 0 }
        # "D:" alone means the current folder of D:. The root needs its backslash, doubled before the closing quote.
        if ($target -match '^[A-Za-z]:$') { $target += '\\' }
        # -DisableRemediation: Defender reports what it finds in this path and leaves the files as they are.
        $arguments = '-Scan -ScanType 3 -File "' + $target + '" -DisableRemediation'
      }
      $info = New-Object System.Diagnostics.ProcessStartInfo
      $info.FileName = $exe
      $info.Arguments = $arguments
      $info.UseShellExecute = $false
      $info.CreateNoWindow = $true
      $info.RedirectStandardOutput = $true
      $proc = [System.Diagnostics.Process]::Start($info)
      $reading = $proc.StandardOutput.ReadToEndAsync()
      $cancelled = $false
      while (-not $proc.WaitForExit(500)) {
        if (Test-Path -LiteralPath ([string]$p.cancel)) {
          $cancelled = $true
          if ([string]$p.kind -ne 'path') { try { & $exe -Scan -Cancel 2>&1 | Out-Null } catch { } }
          if (-not $proc.WaitForExit(5000)) { $proc.Kill() }
          break
        }
      }
      $text = ''
      if ($reading.Wait(5000)) { $text = [string]$reading.Result }
      if ($cancelled) { Send @{ ok = $false; cancelled = $true }; exit 0 }
      $threats = @{ rows = @(); source = $null }
      if ([string]$p.kind -ne 'path') { $threats = Read-Threats $started 50 }
      if ($text.Length -gt 30000) { $text = $text.Substring(0, 30000) }
      Send @{ ok = $true; code = $proc.ExitCode; text = $text; threats = $threats.rows; seconds = [int]([DateTime]::Now - $started).TotalSeconds }
    }
    'history' {
      $found = Read-Threats ([DateTime]::Now.AddDays(-[int]$p.days)) ([int]$p.limit)
      Send @{ ok = $true; threats = $found.rows; source = $found.source }
    }
    'update' {
      $before = Read-Status
      Update-MpSignature
      $after = Read-Status
      Send @{ ok = $true; before = $before.definitions; after = $after.definitions; updatedAt = $after.definitionsAt }
    }
    'restore_points' {
      $enabled = $null
      try { $enabled = [int](Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\SystemRestore' -Name RPSessionInterval).RPSessionInterval } catch { }
      $exact = $false
      $points = @()
      try {
        $points = @(Get-ComputerRestorePoint | ForEach-Object { @{ id = [int]$_.SequenceNumber; description = [string]$_.Description; type = [int]$_.RestorePointType; time = [System.Management.ManagementDateTimeConverter]::ToDateTime($_.CreationTime).ToString('o') } })
        $exact = $true
      } catch { }
      if (-not $exact) {
        try {
          $points = @(Get-WinEvent -FilterHashtable @{ LogName = 'Application'; ProviderName = 'System Restore'; Id = 8194 } -MaxEvents 20 | ForEach-Object {
              $parts = @($_.Properties | ForEach-Object { [string]$_.Value })
              $name = [string]$_.Message
              if ($parts.Count -gt 1 -and $parts[1]) { $name = $parts[1] }
              @{ description = $name; time = (Iso $_.TimeCreated) }
            })
        } catch { $points = @() }
      }
      Send @{ ok = $true; exact = $exact; enabled = $enabled; points = $points }
    }
    'unblock' {
      Unblock-File -LiteralPath ([string]$p.path)
      Send @{ ok = $true }
    }
    default { Send @{ ok = $false; error = 'Unknown operation.' } }
  }
} catch {
  Send @{ ok = $false; error = [string]$_.Exception.Message }
}
