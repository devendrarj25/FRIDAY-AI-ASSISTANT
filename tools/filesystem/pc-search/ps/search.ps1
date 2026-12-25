# FRIDAY - tools/filesystem/pc-search - ps/search.ps1
# Runs one read of the Windows Search index (OLE DB provider Search.CollatorDSO), tells whether the Windows Search
# service runs and which folders it covers, and reads the shortcuts of recently opened files. It changes nothing: only
# a SELECT from SystemIndex is accepted. Parameters arrive only as -Json <base64 JSON>; one JSON object on stdout.
param([string]$Json = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Send($value) { [Console]::Out.Write((ConvertTo-Json -InputObject $value -Depth 5 -Compress)) }

$p = New-Object PSObject
if ($Json) { $p = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($Json)) | ConvertFrom-Json }

$epoch = New-Object System.DateTime(1970, 1, 1, 0, 0, 0, [System.DateTimeKind]::Utc)
function Ms($value) {
  # The index hands its dates out in UTC without saying so.
  if ($value -isnot [DateTime]) { return $null }
  return [long]([DateTime]::SpecifyKind($value, [System.DateTimeKind]::Utc) - $epoch).TotalMilliseconds
}

function Service-State {
  $service = Get-Service -Name 'WSearch' -ErrorAction SilentlyContinue
  if (-not $service) { return 'missing' }
  return [string]$service.Status
}

try {
  switch ([string]$p.op) {
    'query' {
      $sql = [string]$p.sql
      if ($sql -notmatch '^SELECT TOP \d+ [A-Za-z., ]+ FROM SystemIndex WHERE SCOPE=''file:') { throw 'Only a read of the Windows index is run.' }
      $state = Service-State
      if ($state -ne 'Running') { Send @{ ok = $false; indexOff = $true; service = $state; error = 'The Windows Search service is not running.' }; exit 0 }
      $connection = New-Object System.Data.OleDb.OleDbConnection("Provider=Search.CollatorDSO;Extended Properties='Application=Windows';")
      $rows = New-Object System.Collections.ArrayList
      try {
        $connection.Open()
        $command = $connection.CreateCommand()
        $command.CommandText = $sql
        $command.CommandTimeout = 20
        $reader = $command.ExecuteReader()
        try {
          while ($reader.Read()) {
            $size = $null
            if ($reader[2] -isnot [DBNull]) { $size = [double]$reader[2] }
            [void]$rows.Add(@{ path = [string]$reader[0]; url = [string]$reader[6]; name = [string]$reader[1]; bytes = $size; modifiedMs = (Ms $reader[3]); createdMs = (Ms $reader[4]); folder = ([string]$reader[5] -eq 'Directory') })
          }
        } finally { $reader.Close() }
      } catch {
        Send @{ ok = $false; indexOff = $true; service = $state; error = ('Windows Search did not answer: ' + [string]$_.Exception.Message) }
        exit 0
      } finally { $connection.Close() }
      Send @{ ok = $true; rows = @($rows.ToArray()) }
    }
    'status' {
      $rules = @()
      $key = 'HKLM:\SOFTWARE\Microsoft\Windows Search\CrawlScopeManager\Windows\SystemIndex\WorkingSetRules'
      try {
        $rules = @(Get-ChildItem -LiteralPath $key -ErrorAction Stop | ForEach-Object {
          $r = Get-ItemProperty -LiteralPath $_.PSPath
          @{ url = [string]$r.URL; include = ([int]$r.Include -eq 1) }
        })
      } catch { }
      Send @{ ok = $true; service = (Service-State); rules = $rules; users = [string](Split-Path -Parent $env:USERPROFILE) }
    }
    'recent' {
      $folder = [Environment]::GetFolderPath('Recent')
      $space = (New-Object -ComObject Shell.Application).NameSpace([string]$folder)
      $rows = @(Get-ChildItem -LiteralPath $folder -Filter '*.lnk' -File -ErrorAction SilentlyContinue | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First ([int]$p.top) | ForEach-Object {
        $target = ''
        # The shell's own link reader keeps names in every script (the script host's loses Devanagari).
        try { $target = [string]$space.ParseName([string]$_.Name).GetLink.Path } catch { }
        # A network target is not touched: asking about it could reach another computer.
        if ($target -match '^[A-Za-z]:\\') {
          $item = Get-Item -LiteralPath $target -Force -ErrorAction SilentlyContinue
          if ($item) {
            $bytes = $null
            if (-not $item.PSIsContainer) { $bytes = [double]$item.Length }
            @{ path = $target; name = $item.Name; bytes = $bytes; modifiedMs = (Ms $item.LastWriteTimeUtc); createdMs = (Ms $item.CreationTimeUtc); openedMs = (Ms $_.LastWriteTimeUtc); folder = [bool]$item.PSIsContainer }
          }
        }
      })
      Send @{ ok = $true; rows = $rows }
    }
    default { Send @{ ok = $false; error = ('Unknown op: ' + [string]$p.op) } }
  }
} catch {
  Send @{ ok = $false; error = [string]$_.Exception.Message }
}
