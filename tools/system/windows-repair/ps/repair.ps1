# FRIDAY - tools/system/windows-repair - ps/repair.ps1
# The reads and the two small fixes that need no administrator: devices with a problem, signs of a waiting restart,
# stuck print jobs, the DNS cache, File Explorer and one Store app. Parameters arrive only as -Json <base64 JSON>.
# Output is one JSON object on stdout.
param([string]$Json = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Send($value) { [Console]::Out.Write((ConvertTo-Json -InputObject $value -Depth 6 -Compress)) }

$p = New-Object PSObject
if ($Json) { $p = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($Json)) | ConvertFrom-Json }

function Read-Value([string]$path, [string]$name) {
  try { return (Get-ItemProperty -LiteralPath $path -Name $name -ErrorAction Stop).$name } catch { return $null }
}

function Get-Shells {
  $session = (Get-Process -Id $PID).SessionId
  return @(Get-Process -Name explorer -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $session })
}

function App-Row($app) {
  return @{ name = [string]$app.Name; fullName = [string]$app.PackageFullName; version = [string]$app.Version; status = [string]$app.Status; framework = [bool]$app.IsFramework; signature = [string]$app.SignatureKind; folder = [string]$app.InstallLocation }
}

try {
  switch ([string]$p.op) {
    'drivers' {
      $rows = @(Get-CimInstance -ClassName Win32_PnPEntity -Filter 'ConfigManagerErrorCode <> 0' | ForEach-Object {
          @{ name = [string]$_.Name; kind = [string]$_.PNPClass; maker = [string]$_.Manufacturer; code = [int]$_.ConfigManagerErrorCode; id = [string]$_.DeviceID }
        })
      Send @{ ok = $true; devices = $rows }
    }
    'reboot' {
      $reasons = @()
      if (Test-Path -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending') { $reasons += 'servicing' }
      if (Test-Path -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\WindowsUpdate\Auto Update\RebootRequired') { $reasons += 'update' }
      $active = Read-Value 'HKLM:\SYSTEM\CurrentControlSet\Control\ComputerName\ActiveComputerName' 'ComputerName'
      $next = Read-Value 'HKLM:\SYSTEM\CurrentControlSet\Control\ComputerName\ComputerName' 'ComputerName'
      if ($active -and $next -and $active -ne $next) { $reasons += 'name' }
      $files = @(Read-Value 'HKLM:\SYSTEM\CurrentControlSet\Control\Session Manager' 'PendingFileRenameOperations' | Where-Object { $_ })
      $boot = $null
      try { $boot = (Get-CimInstance -ClassName Win32_OperatingSystem).LastBootUpTime.ToString('o') } catch { }
      Send @{ ok = $true; reasons = $reasons; pendingFiles = $files.Count; lastBoot = $boot }
    }
    'print' {
      $spooler = $null
      try { $spooler = [string](Get-Service -Name Spooler).Status } catch { }
      $jobs = @()
      if ($spooler -eq 'Running') {
        $jobs = @(Get-CimInstance -ClassName Win32_PrintJob | ForEach-Object {
            $at = $null; if ($_.TimeSubmitted) { $at = $_.TimeSubmitted.ToString('o') }
            @{ printer = ([string]$_.Name -replace ',\s*\d+$', ''); status = [string]$_.JobStatus; mask = [int]$_.StatusMask; submitted = $at }
          })
      }
      Send @{ ok = $true; spooler = $spooler; jobs = $jobs }
    }
    'dns' {
      $before = $null
      try { $before = @(Get-DnsClientCache).Count } catch { }
      Clear-DnsClientCache
      Send @{ ok = $true; cleared = $before }
    }
    'explorer' {
      $old = @(Get-Shells | ForEach-Object { $_.Id })
      foreach ($id in $old) { Stop-Process -Id $id -Force }
      $new = @()
      # Windows starts the shell again by itself; when it does not within five seconds, it is started here.
      for ($i = 0; $i -lt 20; $i++) {
        Start-Sleep -Milliseconds 500
        $new = @(Get-Shells | Where-Object { $old -notcontains $_.Id } | ForEach-Object { $_.Id })
        if ($new.Count -gt 0) { break }
        if ($i -eq 9) { Start-Process -FilePath (Join-Path $env:SystemRoot 'explorer.exe') }
      }
      if ($new.Count -gt 0) { Send @{ ok = $true; ended = $old.Count } }
      else { Send @{ ok = $false; error = 'File Explorer was ended but did not come back. Press Ctrl+Shift+Esc, choose Run new task and type explorer.' } }
    }
    'apps' {
      Send @{ ok = $true; apps = @(Get-AppxPackage | ForEach-Object { App-Row $_ }) }
    }
    'app_repair' {
      $app = Get-AppxPackage | Where-Object { $_.PackageFullName -ceq [string]$p.fullName } | Select-Object -First 1
      if (-not $app) { Send @{ ok = $false; error = 'That app is not installed for this Windows user.' } }
      else {
        if ([bool]$p.reset) {
          if (-not (Get-Command Reset-AppxPackage -ErrorAction SilentlyContinue)) { Send @{ ok = $false; noReset = $true }; exit 0 }
          Reset-AppxPackage -Package $app.PackageFullName
        } else {
          Add-AppxPackage -DisableDevelopmentMode -ForceApplicationShutdown -Register (Join-Path $app.InstallLocation 'AppxManifest.xml')
        }
        $now = Get-AppxPackage -Name $app.Name | Select-Object -First 1
        if ($now) { Send @{ ok = $true; app = (App-Row $now) } }
        else { Send @{ ok = $false; error = 'The app is no longer registered. Install it again from the Microsoft Store.' } }
      }
    }
    default { Send @{ ok = $false; error = 'Unknown operation.' } }
  }
} catch {
  Send @{ ok = $false; error = [string]$_.Exception.Message }
}
