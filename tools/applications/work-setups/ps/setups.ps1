# FRIDAY - tools/applications/work-setups - ps/setups.ps1
# What a work setup needs to know about this PC: which program (or packaged app) owns a window, the folders open in
# Explorer, the apps on the Start menu, where a shortcut leads; and a polite close of windows named by handle (the
# same request as their X button, so an app can still ask to save). It starts nothing and ends no process.
# Parameters arrive only as -Json <base64 JSON>; one JSON object on stdout.
param([string]$Json = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Send($value) { [Console]::Out.Write((ConvertTo-Json -InputObject $value -Depth 5 -Compress)) }

$p = New-Object PSObject
if ($Json) { $p = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($Json)) | ConvertFrom-Json }

function Add-Native {
  if ('FridaySetup' -as [type]) { return }
  Add-Type -TypeDefinition @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class FridaySetup {
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string cls, string title);
  [DllImport("user32.dll", SetLastError = true)] static extern bool PostMessage(IntPtr h, uint msg, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("kernel32.dll", SetLastError = true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, uint flags, StringBuilder name, ref int size);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern int GetApplicationUserModelId(IntPtr h, ref int length, StringBuilder id);

  // A packaged app's window belongs to a frame process; the app itself owns the CoreWindow inside it.
  public static string[] Owner(long handle) {
    IntPtr hw = (IntPtr)handle;
    if (!IsWindow(hw)) return null;
    uint pid; GetWindowThreadProcessId(hw, out pid);
    IntPtr core = FindWindowEx(hw, IntPtr.Zero, "Windows.UI.Core.CoreWindow", null);
    if (core != IntPtr.Zero) { uint inner; GetWindowThreadProcessId(core, out inner); if (inner != 0) pid = inner; }
    string path = "", id = "";
    IntPtr process = OpenProcess(0x1000, false, pid);
    if (process != IntPtr.Zero) {
      try {
        StringBuilder sb = new StringBuilder(1024); int size = sb.Capacity;
        if (QueryFullProcessImageName(process, 0, sb, ref size)) path = sb.ToString();
        StringBuilder ab = new StringBuilder(512); int length = ab.Capacity;
        if (GetApplicationUserModelId(process, ref length, ab) == 0) id = ab.ToString();
      } finally { CloseHandle(process); }
    }
    return new string[] { pid.ToString(), path, id };
  }

  public static bool Close(long handle) {
    IntPtr hw = (IntPtr)handle;
    return IsWindow(hw) && PostMessage(hw, 0x0010, IntPtr.Zero, IntPtr.Zero);
  }
}
"@
}

function Link-Target([string]$file) {
  # The shell's own link reader keeps names in every script.
  $shell = New-Object -ComObject Shell.Application
  $space = $shell.NameSpace([string](Split-Path -Parent $file))
  if (-not $space) { return $null }
  $item = $space.ParseName([string](Split-Path -Leaf $file))
  if (-not $item -or -not $item.IsLink) { return $null }
  $link = $item.GetLink
  return @{ target = [string]$link.Path; args = [string]$link.Arguments }
}

try {
  switch ([string]$p.op) {
    'owners' {
      Add-Native
      $rows = @(foreach ($h in @($p.hwnds)) {
        $o = [FridaySetup]::Owner([long]$h)
        if ($o) { @{ hwnd = [long]$h; pid = [int]$o[0]; path = $o[1]; appId = $o[2] } }
      })
      Send @{ ok = $true; owners = $rows }
    }
    'explorer' {
      $shell = New-Object -ComObject Shell.Application
      $rows = @(foreach ($w in $shell.Windows()) {
        try {
          $folder = [string]$w.Document.Folder.Self.Path
          if ($folder -match '^[A-Za-z]:\\') { @{ hwnd = [long]$w.HWND; path = $folder } }
        } catch { }
      })
      Send @{ ok = $true; folders = $rows }
    }
    'apps' {
      Send @{ ok = $true; apps = @(Get-StartApps | ForEach-Object { @{ name = [string]$_.Name; appId = [string]$_.AppID } }) }
    }
    'shortcuts' {
      $links = @{}
      foreach ($root in @([Environment]::GetFolderPath('CommonPrograms'), [Environment]::GetFolderPath('Programs'))) {
        if (-not $root -or -not (Test-Path -LiteralPath $root)) { continue }
        foreach ($file in @(Get-ChildItem -LiteralPath $root -Filter '*.lnk' -Recurse -File -ErrorAction SilentlyContinue)) {
          if (@($p.names) -notcontains $file.BaseName) { continue }
          try {
            $found = Link-Target $file.FullName
            if ($found) { $links[[string]$file.BaseName] = $found }
          } catch { }
        }
      }
      Send @{ ok = $true; links = $links }
    }
    'links' {
      $rows = @(foreach ($file in @($p.paths)) {
        $found = $null
        try { $found = Link-Target ([string]$file) } catch { }
        if ($found) { @{ path = [string]$file; target = $found.target; args = $found.args } }
      })
      Send @{ ok = $true; links = $rows }
    }
    'close' {
      Add-Native
      $rows = @(foreach ($h in @($p.hwnds)) { @{ hwnd = [long]$h; asked = [FridaySetup]::Close([long]$h) } })
      Send @{ ok = $true; asked = $rows }
    }
    default { Send @{ ok = $false; error = ('Unknown op: ' + [string]$p.op) } }
  }
} catch {
  Send @{ ok = $false; error = [string]$_.Exception.Message }
}
