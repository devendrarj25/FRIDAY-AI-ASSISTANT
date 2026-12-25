# FRIDAY - tools/system/windows-settings - ps/settings.ps1
# Reads and changes this PC's own settings: theme, brightness, display adapters, battery, power plans
# and the Wi-Fi status. Parameters arrive only as -Json <base64 JSON>; nothing is ever interpolated into a
# command line. Wi-Fi keys are never read (netsh is never asked to show a key). Output is one JSON object on stdout.
param([string]$Json = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Send($value) { [Console]::Out.Write((ConvertTo-Json -InputObject $value -Depth 6 -Compress)) }

$p = New-Object PSObject
if ($Json) { $p = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($Json)) | ConvertFrom-Json }
$sys = [System.IO.Path]::Combine([Environment]::GetFolderPath('Windows'), 'System32')
$personalize = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'

function Get-Theme {
  $k = Get-ItemProperty -Path $personalize -ErrorAction SilentlyContinue
  $apps = $null; $system = $null
  if ($k) { $apps = $k.AppsUseLightTheme; $system = $k.SystemUsesLightTheme }
  return @{ appsLight = $apps; systemLight = $system }
}

function Send-ThemeChanged {
  if (-not ('FridayTheme' -as [type])) {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class FridayTheme {
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
  static extern IntPtr SendMessageTimeout(IntPtr hWnd, uint msg, UIntPtr wParam, string lParam, uint flags, uint timeout, out UIntPtr result);
  public static void Broadcast() {
    UIntPtr result;
    SendMessageTimeout((IntPtr)0xffff, 0x001A, UIntPtr.Zero, "ImmersiveColorSet", 0x0002, 2000, out result);
  }
}
"@
  }
  [FridayTheme]::Broadcast()
}

try {
  switch ([string]$p.op) {
    'theme_get' { Send (@{ ok = $true } + (Get-Theme)) }
    'theme_set' {
      $previous = Get-Theme
      if (-not (Test-Path $personalize)) { New-Item -Path $personalize -Force | Out-Null }
      $value = [int]$p.light
      if ($p.apps) { Set-ItemProperty -Path $personalize -Name 'AppsUseLightTheme' -Value $value -Type DWord }
      if ($p.system) { Set-ItemProperty -Path $personalize -Name 'SystemUsesLightTheme' -Value $value -Type DWord }
      Send-ThemeChanged
      Send (@{ ok = $true; previous = $previous } + @{ now = (Get-Theme) })
    }
    'brightness_get' {
      try {
        $b = Get-CimInstance -Namespace 'root/wmi' -ClassName 'WmiMonitorBrightness' | Select-Object -First 1
        if (-not $b) { throw 'no panel' }
        Send @{ ok = $true; level = [int]$b.CurrentBrightness }
      } catch {
        Send @{ ok = $false; unsupported = $true; error = 'This display does not report brightness to Windows (internal panels only; DDC/CI monitors are not supported).' }
      }
    }
    'brightness_set' {
      try {
        $before = Get-CimInstance -Namespace 'root/wmi' -ClassName 'WmiMonitorBrightness' | Select-Object -First 1
        $methods = Get-CimInstance -Namespace 'root/wmi' -ClassName 'WmiMonitorBrightnessMethods' | Select-Object -First 1
        if (-not $before -or -not $methods) { throw 'no panel' }
        Invoke-CimMethod -InputObject $methods -MethodName 'WmiSetBrightness' -Arguments @{ Timeout = [uint32]1; Brightness = [byte]([int]$p.level) } | Out-Null
        Send @{ ok = $true; previous = [int]$before.CurrentBrightness; level = [int]$p.level }
      } catch {
        Send @{ ok = $false; unsupported = $true; error = 'This display does not take brightness from Windows (internal panels only; DDC/CI monitors are not supported).' }
      }
    }
    'display' {
      # Win32_VideoController.AdapterRAM is a 32-bit number, wrong above 4 GB; the driver's registry key holds the real one.
      $memory = @{}
      $class = 'HKLM:\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}'
      foreach ($key in @(Get-ChildItem -Path $class -ErrorAction SilentlyContinue | Where-Object { $_.PSChildName -match '^\d{4}$' })) {
        $row = Get-ItemProperty -Path $key.PSPath -ErrorAction SilentlyContinue
        # A driver may keep something else there; then the size is left unknown.
        try { if ($row.DriverDesc -and $row.'HardwareInformation.qwMemorySize') { $memory[[string]$row.DriverDesc] = [long]$row.'HardwareInformation.qwMemorySize' } } catch { }
      }
      $adapters = @(Get-CimInstance -ClassName 'Win32_VideoController' | ForEach-Object {
        @{ name = $_.Name; driver = $_.DriverVersion; width = $_.CurrentHorizontalResolution; height = $_.CurrentVerticalResolution; refreshHz = $_.CurrentRefreshRate; bitsPerPixel = $_.CurrentBitsPerPixel; ramBytes = $memory[[string]$_.Name] }
      })
      Send @{ ok = $true; adapters = $adapters }
    }
    'battery' {
      $batteries = @(Get-CimInstance -ClassName 'Win32_Battery')
      if ($batteries.Count -eq 0) {
        Send @{ ok = $true; present = $false }
      } else {
        $tmp = Join-Path $env:TEMP ('friday-battery-' + [guid]::NewGuid().ToString('N') + '.xml')
        $xml = ''
        try {
          & (Join-Path $sys 'powercfg.exe') /batteryreport /xml /output $tmp | Out-Null
          if (Test-Path $tmp) { $xml = Get-Content -Raw -Path $tmp }
        } catch { $xml = '' } finally { if (Test-Path $tmp) { Remove-Item -Path $tmp -Force } }
        $b = $batteries[0]
        Send @{ ok = $true; present = $true; charge = $b.EstimatedChargeRemaining; status = $b.BatteryStatus; runtimeMinutes = $b.EstimatedRunTime; reportXml = $xml }
      }
    }
    'power_list' {
      $text = (& (Join-Path $sys 'powercfg.exe') /list) | Out-String
      Send @{ ok = $true; text = $text }
    }
    'power_set' {
      $guid = [string]$p.guid
      if ($guid -notmatch '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$') { throw 'Not a power plan GUID.' }
      & (Join-Path $sys 'powercfg.exe') /setactive $guid | Out-Null
      if ($LASTEXITCODE -ne 0) { throw ('powercfg exited with ' + $LASTEXITCODE) }
      Send @{ ok = $true; guid = $guid }
    }
    'wifi_interfaces' {
      $text = (& (Join-Path $sys 'netsh.exe') wlan show interfaces) | Out-String
      Send @{ ok = $true; text = $text }
    }
    'wifi_networks' {
      $text = (& (Join-Path $sys 'netsh.exe') wlan show networks mode=bssid) | Out-String
      Send @{ ok = $true; text = $text }
    }
    default { Send @{ ok = $false; error = ('Unknown op: ' + [string]$p.op) } }
  }
} catch {
  Send @{ ok = $false; error = [string]$_.Exception.Message }
}
