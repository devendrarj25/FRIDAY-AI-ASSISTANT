# FRIDAY - tools/developer/dev-env - ps/env.ps1
# Reads the user and machine environment as the registry holds it (%VARS% not expanded) and writes this user's own
# variables only: HKCU\Environment, never the machine's. A write first checks that the old values are the ones the
# toolkit saw, keeps the value kind, reads everything back and tells running programs. Parameters arrive only as
# -Json <base64 JSON>; output is one JSON object on stdout.
param([string]$Json = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Send($value) { [Console]::Out.Write((ConvertTo-Json -InputObject $value -Depth 6 -Compress)) }

$p = New-Object PSObject
if ($Json) { $p = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($Json)) | ConvertFrom-Json }
$raw = [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames

function Read-One($key, [string]$name) {
  $value = $key.GetValue($name, $null, $raw)
  if ($null -eq $value) { return $null }
  return @{ name = $name; value = [string]$value; kind = [string]$key.GetValueKind($name) }
}

function Announce {
  if (-not ('FridayEnv' -as [type])) {
    Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
public static class FridayEnv {
  [DllImport("user32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
  static extern IntPtr SendMessageTimeout(IntPtr window, uint message, UIntPtr w, string l, uint flags, uint timeout, out UIntPtr result);
  public static void Tell() {
    UIntPtr result;
    SendMessageTimeout((IntPtr)0xffff, 0x1A, UIntPtr.Zero, "Environment", 2, 3000, out result);
  }
}
"@
  }
  [FridayEnv]::Tell()
}

try {
  switch ([string]$p.op) {
    'read' {
      $user = @()
      $key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')
      if ($key) { try { $user = @($key.GetValueNames() | Where-Object { $_ } | ForEach-Object { Read-One $key $_ }) } finally { $key.Close() } }
      $machine = @()
      $key = [Microsoft.Win32.Registry]::LocalMachine.OpenSubKey('SYSTEM\CurrentControlSet\Control\Session Manager\Environment')
      if ($key) { try { $machine = @($key.GetValueNames() | Where-Object { $_ } | ForEach-Object { Read-One $key $_ }) } finally { $key.Close() } }
      Send @{ ok = $true; user = $user; machine = $machine }
    }
    'write' {
      $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey('Environment')
      try {
        foreach ($change in @($p.changes)) {
          $now = Read-One $key ([string]$change.name)
          $seen = $change.expect
          $same = (($null -eq $now) -and ($null -eq $seen)) -or (($null -ne $now) -and ($null -ne $seen) -and ([string]$now.value -ceq [string]$seen))
          if (-not $same) { Send @{ ok = $false; moved = [string]$change.name }; exit 0 }
        }
        foreach ($change in @($p.changes)) {
          if ($null -eq $change.value) { $key.DeleteValue([string]$change.name, $false) }
          else {
            $kind = [Microsoft.Win32.RegistryValueKind]::String
            if ([string]$change.kind -eq 'ExpandString') { $kind = [Microsoft.Win32.RegistryValueKind]::ExpandString }
            $key.SetValue([string]$change.name, [string]$change.value, $kind)
          }
        }
        $wrong = @()
        foreach ($change in @($p.changes)) {
          $now = Read-One $key ([string]$change.name)
          $good = (($null -eq $now) -and ($null -eq $change.value)) -or (($null -ne $now) -and ($null -ne $change.value) -and ([string]$now.value -ceq [string]$change.value))
          if (-not $good) { $wrong += [string]$change.name }
        }
      } finally { $key.Close() }
      $told = $true
      try { Announce } catch { $told = $false }
      Send @{ ok = ($wrong.Count -eq 0); wrong = $wrong; told = $told }
    }
    default { Send @{ ok = $false; error = 'Unknown operation.' } }
  }
} catch {
  Send @{ ok = $false; error = [string]$_.Exception.Message }
}
