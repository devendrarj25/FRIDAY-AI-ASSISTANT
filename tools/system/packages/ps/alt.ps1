# FRIDAY - tools/system/packages - ps/alt.ps1
# Searches Scoop and Chocolatey when they are already on this PC (FRIDAY never installs a package manager).
# Read-only. The query arrives only as -Json <base64 JSON> and is passed as one argument, never interpolated.
param([string]$Json = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Send($value) { [Console]::Out.Write((ConvertTo-Json -InputObject $value -Depth 5 -Compress)) }

$p = New-Object PSObject
if ($Json) { $p = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($Json)) | ConvertFrom-Json }

try {
  $query = [string]$p.query
  if (-not $query -or $query.StartsWith('-')) { throw 'Give a search word.' }
  $result = @{ ok = $true; scoop = $null; choco = $null }
  if (Get-Command scoop -ErrorAction SilentlyContinue) {
    $rows = @(& scoop search $query 6>$null 2>$null | ForEach-Object {
      if ($_ -is [string]) { @{ name = $_ } } else { @{ name = [string]$_.Name; version = [string]$_.Version; source = [string]$_.Source } }
    })
    $result.scoop = $rows
  }
  if (Get-Command choco -ErrorAction SilentlyContinue) {
    $text = (& choco search $query --limit-output 2>$null) | Out-String
    $result.choco = $text
  }
  Send $result
} catch {
  Send @{ ok = $false; error = [string]$_.Exception.Message }
}
