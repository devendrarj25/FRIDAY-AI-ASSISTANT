# FRIDAY - tools/system/event-logs - ps/events.ps1
# Read-only. Queries a Windows event log the toolkit already checked against its allowlist (the Security log
# is never read), and the Reliability Monitor records. Each message is cut to the length the toolkit asks for.
# Parameters arrive only as -Json <base64 JSON>; output is one JSON object on stdout.
param([string]$Json = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Send($value) { [Console]::Out.Write((ConvertTo-Json -InputObject $value -Depth 5 -Compress)) }

$p = New-Object PSObject
if ($Json) { $p = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($Json)) | ConvertFrom-Json }

function Cut($text, $max) { $t = [string]$text; if ($t.Length -gt $max) { return $t.Substring(0, $max) } return $t }

try {
  $max = [Math]::Max(80, [Math]::Min(1000, [int]$p.messageMax))
  $since = (Get-Date).AddHours(-1 * [Math]::Max(1, [double]$p.sinceHours))
  switch ([string]$p.op) {
    'query' {
      $rows = @()
      foreach ($log in @($p.logs)) {
        if ([string]$log -match '^security$') { throw 'The Security log is not read.' }
        $filter = @{ LogName = [string]$log; StartTime = $since }
        if (@($p.levels).Count -gt 0) { $filter.Level = @($p.levels | ForEach-Object { [int]$_ }) }
        if (@($p.providers).Count -gt 0) { $filter.ProviderName = @($p.providers | ForEach-Object { [string]$_ }) }
        if (@($p.ids).Count -gt 0) { $filter.Id = @($p.ids | ForEach-Object { [int]$_ }) }
        try {
          $rows += @(Get-WinEvent -FilterHashtable $filter -MaxEvents ([int]$p.limit) -ErrorAction Stop | ForEach-Object {
            @{ log = [string]$log; time = $_.TimeCreated.ToString('o'); id = $_.Id; level = $_.Level; provider = $_.ProviderName; message = (Cut $_.Message $max) }
          })
        } catch {
          if ([string]$_.FullyQualifiedErrorId -notmatch 'NoMatchingEventsFound|NoMatchingProvidersFound|NoMatchingLogsFound' -and [string]$_.Exception.Message -notmatch 'No events were found') { throw }
        }
      }
      Send @{ ok = $true; events = @($rows) }
    }
    'reliability' {
      $stamp = [System.Management.ManagementDateTimeConverter]::ToDmtfDateTime($since)
      $rows = @(Get-CimInstance -ClassName Win32_ReliabilityRecords -Filter ("TimeGenerated > '" + $stamp + "'") | Select-Object -First ([int]$p.limit) | ForEach-Object {
        @{ time = $_.TimeGenerated.ToString('o'); source = $_.SourceName; product = $_.ProductName; id = $_.EventIdentifier; message = (Cut $_.Message $max) }
      })
      Send @{ ok = $true; records = $rows }
    }
    default { Send @{ ok = $false; error = ('Unknown op: ' + [string]$p.op) } }
  }
} catch {
  Send @{ ok = $false; error = [string]$_.Exception.Message }
}
