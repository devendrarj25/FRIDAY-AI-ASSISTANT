# FRIDAY - tools/network/local-share - ps/net.ps1
# Tells whether Windows calls the network behind one address private or public. Read only. Parameters arrive only as
# -Json <base64 JSON>; output is one JSON object on stdout.
param([string]$Json = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Send($value) { [Console]::Out.Write((ConvertTo-Json -InputObject $value -Depth 4 -Compress)) }

try {
  $p = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($Json)) | ConvertFrom-Json
  $address = Get-NetIPAddress -IPAddress ([string]$p.address) -ErrorAction Stop | Select-Object -First 1
  $profiles = @(Get-NetConnectionProfile -InterfaceIndex $address.InterfaceIndex -ErrorAction Stop)
  Send @{ ok = $true; category = [string]$profiles[0].NetworkCategory; name = [string]$profiles[0].Name }
} catch {
  Send @{ ok = $false; error = [string]$_.Exception.Message }
}
