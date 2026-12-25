# FRIDAY - tools/system/task-manager - ps/procs.ps1
# Processes, listening ports, services, startup entries and file locks of this PC. Reads only, except the
# two ops the toolkit gates (startup_set writes one StartupApproved value; stop ends the pids the toolkit
# already checked against its protected list). Parameters arrive only as -Json <base64 JSON>; nothing is
# interpolated into a command line. Output is one JSON object on stdout.
param([string]$Json = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Send($value) { [Console]::Out.Write((ConvertTo-Json -InputObject $value -Depth 6 -Compress)) }

$p = New-Object PSObject
if ($Json) { $p = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($Json)) | ConvertFrom-Json }

# The toolkit already refused these; the stop op refuses them again (the core of Windows and its defences).
$Protected = @('system', 'idle', 'system idle process', 'registry', 'memory compression', 'secure system', 'smss', 'csrss', 'wininit', 'winlogon', 'lsass', 'lsaiso', 'services', 'svchost', 'fontdrvhost', 'dwm', 'sihost', 'sgrmbroker', 'msmpeng', 'nissrv', 'mpdefendercoreservice', 'securityhealthservice', 'mssense')
$approvedRoot = 'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved'
$runKey = 'Software\Microsoft\Windows\CurrentVersion\Run'
$run32Key = 'Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Run'

function Hex($bytes) { if ($null -eq $bytes) { return $null }; return (($bytes | ForEach-Object { $_.ToString('x2') }) -join '') }

function Approved($hive, $sub, $name) {
  $key = $hive + ':\' + $approvedRoot + '\' + $sub
  try { return Hex ((Get-ItemProperty -Path $key -Name $name -ErrorAction Stop).$name) } catch { return $null }
}

function Read-RunKey($hive, $path, $location, $sub) {
  $out = @()
  $key = $hive + ':\' + $path
  if (-not (Test-Path $key)) { return $out }
  $item = Get-ItemProperty -Path $key
  foreach ($prop in $item.PSObject.Properties) {
    if (@('PSPath', 'PSParentPath', 'PSChildName', 'PSDrive', 'PSProvider') -contains $prop.Name) { continue }
    $out += @{ name = $prop.Name; command = [string]$prop.Value; location = $location; approved = (Approved $hive $sub $prop.Name) }
  }
  return $out
}

function Read-Folder($folder, $location, $hive) {
  $out = @()
  if (-not $folder -or -not (Test-Path $folder)) { return $out }
  foreach ($file in Get-ChildItem -Path $folder -File -ErrorAction SilentlyContinue) {
    if ($file.Name -ieq 'desktop.ini') { continue }
    $out += @{ name = $file.Name; command = $file.FullName; location = $location; approved = (Approved $hive 'StartupFolder' $file.Name) }
  }
  return $out
}

function Load-Rm {
  if ('FridayRm' -as [type]) { return }
  Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
public static class FridayRm {
  [StructLayout(LayoutKind.Sequential)]
  struct RM_UNIQUE_PROCESS { public int dwProcessId; public System.Runtime.InteropServices.ComTypes.FILETIME ProcessStartTime; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  struct RM_PROCESS_INFO {
    public RM_UNIQUE_PROCESS Process;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string strAppName;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 64)] public string strServiceShortName;
    public int ApplicationType;
    public uint AppStatus;
    public uint TSSessionId;
    [MarshalAs(UnmanagedType.Bool)] public bool bRestartable;
  }
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
  static extern int RmRegisterResources(uint session, uint nFiles, string[] files, uint nApps, [In] RM_UNIQUE_PROCESS[] apps, uint nServices, string[] services);
  [DllImport("rstrtmgr.dll", CharSet = CharSet.Unicode)]
  static extern int RmStartSession(out uint session, int flags, string key);
  [DllImport("rstrtmgr.dll")]
  static extern int RmEndSession(uint session);
  [DllImport("rstrtmgr.dll")]
  static extern int RmGetList(uint session, out uint needed, ref uint count, [In, Out] RM_PROCESS_INFO[] info, ref uint reasons);
  public static string[] Who(string path) {
    uint session;
    string key = Guid.NewGuid().ToString("N");
    int rc = RmStartSession(out session, 0, key);
    if (rc != 0) throw new Exception("Restart Manager did not start (" + rc + ").");
    List<string> rows = new List<string>();
    try {
      rc = RmRegisterResources(session, 1, new string[] { path }, 0, null, 0, null);
      if (rc != 0) throw new Exception("Restart Manager could not watch the file (" + rc + ").");
      uint needed = 0, count = 0, reasons = 0;
      rc = RmGetList(session, out needed, ref count, null, ref reasons);
      if (rc == 234) {
        RM_PROCESS_INFO[] info = new RM_PROCESS_INFO[needed];
        count = needed;
        rc = RmGetList(session, out needed, ref count, info, ref reasons);
        if (rc != 0) throw new Exception("Restart Manager could not list the holders (" + rc + ").");
        for (int i = 0; i < count; i++) {
          rows.Add(info[i].Process.dwProcessId + "|" + info[i].ApplicationType + "|" + info[i].strAppName + "|" + info[i].strServiceShortName);
        }
      } else if (rc != 0) {
        throw new Exception("Restart Manager could not list the holders (" + rc + ").");
      }
    } finally {
      RmEndSession(session);
    }
    return rows.ToArray();
  }
}
"@
}

try {
  switch ([string]$p.op) {
    'sample' {
      $first = @(Get-Process | ForEach-Object { @{ pid = $_.Id; cpu = $_.CPU } })
      $watch = [System.Diagnostics.Stopwatch]::StartNew()
      Start-Sleep -Milliseconds 1000
      $second = @(Get-Process | ForEach-Object { @{ pid = $_.Id; name = $_.ProcessName; cpu = $_.CPU; ws = $_.WorkingSet64 } })
      Send @{ ok = $true; first = $first; second = $second; elapsedMs = $watch.ElapsedMilliseconds; cores = [Environment]::ProcessorCount }
    }
    'list' {
      $rows = @(Get-CimInstance -ClassName Win32_Process | ForEach-Object { @{ pid = [int]$_.ProcessId; ppid = [int]$_.ParentProcessId; name = $_.Name; ws = $_.WorkingSetSize } })
      Send @{ ok = $true; processes = $rows }
    }
    'details' {
      $id = [int]$p.pid
      $proc = Get-CimInstance -ClassName Win32_Process -Filter ('ProcessId = ' + $id)
      if (-not $proc) { Send @{ ok = $false; error = ('No process has id ' + $id + '.') } }
      else {
        $owner = $null
        try { $o = Invoke-CimMethod -InputObject $proc -MethodName GetOwner; if ($o.User) { $owner = ($o.Domain + '\' + $o.User) } } catch { $owner = $null }
        $parent = Get-CimInstance -ClassName Win32_Process -Filter ('ProcessId = ' + [int]$proc.ParentProcessId)
        $started = $null; if ($proc.CreationDate) { $started = $proc.CreationDate.ToString('o') }
        Send @{ ok = $true; pid = $id; name = $proc.Name; path = $proc.ExecutablePath; commandLine = $proc.CommandLine; ppid = [int]$proc.ParentProcessId; parentName = $(if ($parent) { $parent.Name } else { $null }); owner = $owner; started = $started; threads = $proc.ThreadCount; handles = $proc.HandleCount; ws = $proc.WorkingSetSize }
      }
    }
    'ports' {
      $names = @{}
      foreach ($proc in Get-Process) { $names[[int]$proc.Id] = $proc.ProcessName }
      $tcp = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | ForEach-Object { @{ protocol = 'tcp'; address = $_.LocalAddress; port = [int]$_.LocalPort; pid = [int]$_.OwningProcess; name = $names[[int]$_.OwningProcess] } })
      $udp = @(Get-NetUDPEndpoint -ErrorAction SilentlyContinue | ForEach-Object { @{ protocol = 'udp'; address = $_.LocalAddress; port = [int]$_.LocalPort; pid = [int]$_.OwningProcess; name = $names[[int]$_.OwningProcess] } })
      Send @{ ok = $true; endpoints = @($tcp + $udp) }
    }
    'services' {
      $rows = @(Get-CimInstance -ClassName Win32_Service | ForEach-Object { @{ name = $_.Name; displayName = $_.DisplayName; state = $_.State; startMode = $_.StartMode; pid = [int]$_.ProcessId } })
      Send @{ ok = $true; services = $rows }
    }
    'service' {
      $name = [string]$p.name
      $svc = Get-CimInstance -ClassName Win32_Service -Filter ("Name = '" + ($name -replace "'", "''") + "'")
      if (-not $svc) { Send @{ ok = $false; error = ('No service is named ' + $name + '.') } }
      else {
        $deps = @(); $dependents = @()
        try { $g = Get-Service -Name $svc.Name; $deps = @($g.ServicesDependedOn | ForEach-Object { $_.Name }); $dependents = @($g.DependentServices | ForEach-Object { $_.Name }) } catch { }
        Send @{ ok = $true; name = $svc.Name; displayName = $svc.DisplayName; description = $svc.Description; state = $svc.State; startMode = $svc.StartMode; pid = [int]$svc.ProcessId; path = $svc.PathName; account = $svc.StartName; dependsOn = $deps; dependents = $dependents }
      }
    }
    'startup' {
      $rows = @()
      $rows += Read-RunKey 'HKCU' $runKey 'user-run' 'Run'
      $rows += Read-RunKey 'HKLM' $runKey 'machine-run' 'Run'
      $rows += Read-RunKey 'HKLM' $run32Key 'machine-run32' 'Run32'
      $rows += Read-Folder ([Environment]::GetFolderPath('Startup')) 'user-folder' 'HKCU'
      $rows += Read-Folder ([Environment]::GetFolderPath('CommonStartup')) 'machine-folder' 'HKLM'
      Send @{ ok = $true; entries = @($rows) }
    }
    'startup_set' {
      $hive = [string]$p.hive
      $sub = [string]$p.sub
      if (@('HKCU', 'HKLM') -notcontains $hive -or @('Run', 'Run32', 'StartupFolder') -notcontains $sub) { throw 'Not a startup location.' }
      if ([string]$p.bytes -notmatch '^([0-9a-f]{2}){12}$') { throw 'Not a StartupApproved value.' }
      $key = $hive + ':\' + $approvedRoot + '\' + $sub
      $previous = Approved $hive $sub ([string]$p.name)
      if (-not (Test-Path $key)) { New-Item -Path $key -Force | Out-Null }
      $bytes = [byte[]]@(for ($i = 0; $i -lt 24; $i += 2) { [Convert]::ToByte(([string]$p.bytes).Substring($i, 2), 16) })
      Set-ItemProperty -Path $key -Name ([string]$p.name) -Value $bytes -Type Binary
      Send @{ ok = $true; previous = $previous; now = (Approved $hive $sub ([string]$p.name)) }
    }
    'locks' {
      $target = [string]$p.path
      if (-not (Test-Path -LiteralPath $target)) { Send @{ ok = $false; error = 'That file does not exist.' } }
      else {
        Load-Rm
        $rows = @([FridayRm]::Who((Resolve-Path -LiteralPath $target).ProviderPath) | ForEach-Object { $c = $_.Split('|'); @{ pid = [int]$c[0]; type = [int]$c[1]; app = $c[2]; service = $c[3] } })
        Send @{ ok = $true; holders = $rows }
      }
    }
    'stop' {
      $done = @()
      foreach ($id in @($p.pids)) {
        try {
          $proc = Get-Process -Id ([int]$id) -ErrorAction Stop
          if ([int]$id -le 4 -or $Protected -contains ([string]$proc.ProcessName).ToLowerInvariant()) { $done += @{ pid = [int]$id; stopped = $false; refused = $true; error = 'A core Windows process; FRIDAY does not end it.' }; continue }
          if ([bool]$p.force) { Stop-Process -Id ([int]$id) -Force -ErrorAction Stop; $done += @{ pid = [int]$id; stopped = $true } }
          elseif ($proc.CloseMainWindow()) {
            $closed = $proc.WaitForExit(5000)
            $done += @{ pid = [int]$id; stopped = $closed; asked = $true }
          } else { $done += @{ pid = [int]$id; stopped = $false; error = 'It has no window to close; ask again with force to end it.' } }
        }
        catch { $done += @{ pid = [int]$id; stopped = $false; error = [string]$_.Exception.Message } }
      }
      Send @{ ok = $true; results = $done }
    }
    default { Send @{ ok = $false; error = ('Unknown op: ' + [string]$p.op) } }
  }
} catch {
  Send @{ ok = $false; error = [string]$_.Exception.Message }
}
