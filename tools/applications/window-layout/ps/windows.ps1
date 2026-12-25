# FRIDAY - tools/applications/window-layout - ps/windows.ps1
# Lists the visible top-level windows and the monitors' work areas, and moves, sizes, minimizes, restores or
# pins one window the toolkit already chose by handle. Coordinates are physical pixels (the thread is made
# per-monitor DPI aware). Parameters arrive only as -Json <base64 JSON>; output is one JSON object on stdout.
param([string]$Json = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Send($value) { [Console]::Out.Write((ConvertTo-Json -InputObject $value -Depth 5 -Compress)) }

$p = New-Object PSObject
if ($Json) { $p = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($Json)) | ConvertFrom-Json }

if (-not ('FridayWin' -as [type])) {
  Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;
public static class FridayWin {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  public delegate bool MonitorProc(IntPtr m, IntPtr hdc, ref RECT r, IntPtr data);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct MONITORINFOEX { public int cbSize; public RECT rcMonitor; public RECT rcWork; public uint dwFlags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string szDevice; }
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int index);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool EnumDisplayMonitors(IntPtr hdc, IntPtr clip, MonitorProc cb, IntPtr data);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr m, ref MONITORINFOEX mi);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int value, int size);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT value, int size);

  public static void Aware() { try { SetThreadDpiAwarenessContext((IntPtr)(-4)); } catch (Exception) { } }

  static bool Cloaked(IntPtr h) { int v; try { return DwmGetWindowAttribute(h, 14, out v, 4) == 0 && v != 0; } catch (Exception) { return false; } }

  // The rectangle a person sees. GetWindowRect also counts the invisible resize borders, which Place adds back, so
  // reporting that one would make a saved window grow each time its layout is applied.
  static RECT Seen(IntPtr h) {
    RECT frame;
    try {
      if (DwmGetWindowAttribute(h, 9, out frame, Marshal.SizeOf(typeof(RECT))) == 0 && frame.Right > frame.Left && frame.Bottom > frame.Top) return frame;
    } catch (Exception) { }
    RECT win; GetWindowRect(h, out win);
    return win;
  }

  public static string[] Windows() {
    List<string> rows = new List<string>();
    EnumWindows(delegate (IntPtr h, IntPtr l) {
      if (!IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero || Cloaked(h)) return true;
      if ((GetWindowLong(h, -20) & 0x80) != 0) return true;
      int len = GetWindowTextLength(h);
      if (len == 0) return true;
      StringBuilder sb = new StringBuilder(len + 1);
      GetWindowText(h, sb, sb.Capacity);
      uint pid; GetWindowThreadProcessId(h, out pid);
      RECT r = Seen(h);
      bool top = (GetWindowLong(h, -20) & 0x8) != 0;
      rows.Add(h.ToInt64() + "|" + pid + "|" + (IsIconic(h) ? 1 : 0) + "|" + (IsZoomed(h) ? 1 : 0) + "|" + (top ? 1 : 0) + "|" + r.Left + "|" + r.Top + "|" + r.Right + "|" + r.Bottom + "|" + sb.ToString());
      return true;
    }, IntPtr.Zero);
    return rows.ToArray();
  }

  public static string[] Monitors() {
    List<string> rows = new List<string>();
    EnumDisplayMonitors(IntPtr.Zero, IntPtr.Zero, delegate (IntPtr m, IntPtr hdc, ref RECT r, IntPtr data) {
      MONITORINFOEX mi = new MONITORINFOEX();
      mi.cbSize = Marshal.SizeOf(typeof(MONITORINFOEX));
      if (GetMonitorInfo(m, ref mi)) {
        rows.Add(mi.rcMonitor.Left + "|" + mi.rcMonitor.Top + "|" + mi.rcMonitor.Right + "|" + mi.rcMonitor.Bottom + "|" + mi.rcWork.Left + "|" + mi.rcWork.Top + "|" + mi.rcWork.Right + "|" + mi.rcWork.Bottom + "|" + ((mi.dwFlags & 1) != 0 ? 1 : 0) + "|" + mi.szDevice);
      }
      return true;
    }, IntPtr.Zero);
    return rows.ToArray();
  }

  public static bool Place(long handle, int x, int y, int w, int h) {
    IntPtr hw = (IntPtr)handle;
    if (!IsWindow(hw)) return false;
    if (IsIconic(hw) || IsZoomed(hw)) ShowWindow(hw, 9);
    RECT win; RECT frame;
    int dl = 0, dt = 0, dr = 0, db = 0;
    if (GetWindowRect(hw, out win)) {
      try {
        if (DwmGetWindowAttribute(hw, 9, out frame, Marshal.SizeOf(typeof(RECT))) == 0) {
          dl = frame.Left - win.Left; dt = frame.Top - win.Top; dr = win.Right - frame.Right; db = win.Bottom - frame.Bottom;
        }
      } catch (Exception) { }
    }
    return SetWindowPos(hw, IntPtr.Zero, x - dl, y - dt, w + dl + dr, h + dt + db, 0x0004 | 0x0010);
  }

  public static bool Show(long handle, int cmd) { IntPtr hw = (IntPtr)handle; if (!IsWindow(hw)) return false; ShowWindow(hw, cmd); return true; }

  public static bool Topmost(long handle, bool on) {
    IntPtr hw = (IntPtr)handle;
    if (!IsWindow(hw)) return false;
    return SetWindowPos(hw, on ? (IntPtr)(-1) : (IntPtr)(-2), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
  }
}
"@
}

try {
  [FridayWin]::Aware()
  switch ([string]$p.op) {
    'list' {
      $names = @{}
      foreach ($proc in Get-Process) { $names[[int]$proc.Id] = $proc.ProcessName }
      $rows = @([FridayWin]::Windows() | ForEach-Object {
        $c = $_.Split('|', 10)
        @{ hwnd = [long]$c[0]; pid = [int]$c[1]; minimized = ($c[2] -eq '1'); maximized = ($c[3] -eq '1'); topmost = ($c[4] -eq '1'); left = [int]$c[5]; top = [int]$c[6]; right = [int]$c[7]; bottom = [int]$c[8]; title = $c[9]; process = $names[[int]$c[1]] }
      })
      Send @{ ok = $true; windows = $rows }
    }
    'monitors' {
      $rows = @([FridayWin]::Monitors() | ForEach-Object {
        $c = $_.Split('|', 10)
        @{ left = [int]$c[0]; top = [int]$c[1]; right = [int]$c[2]; bottom = [int]$c[3]; workLeft = [int]$c[4]; workTop = [int]$c[5]; workRight = [int]$c[6]; workBottom = [int]$c[7]; primary = ($c[8] -eq '1'); device = $c[9] }
      })
      Send @{ ok = $true; monitors = $rows }
    }
    'place' { Send @{ ok = [FridayWin]::Place([long]$p.hwnd, [int]$p.x, [int]$p.y, [int]$p.width, [int]$p.height) } }
    'show' {
      $cmd = @{ minimize = 6; restore = 9; maximize = 3 }[[string]$p.state]
      if (-not $cmd) { throw 'state must be minimize, restore or maximize.' }
      Send @{ ok = [FridayWin]::Show([long]$p.hwnd, [int]$cmd) }
    }
    'topmost' { Send @{ ok = [FridayWin]::Topmost([long]$p.hwnd, [bool]$p.on) } }
    default { Send @{ ok = $false; error = ('Unknown op: ' + [string]$p.op) } }
  }
} catch {
  Send @{ ok = $false; error = [string]$_.Exception.Message }
}
