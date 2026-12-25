# FRIDAY - tools/filesystem/recycle-bin - ps/bin.ps1
# Two small questions only Windows can answer: the signed-in user's SID (the name of that user's folder in each
# drive's Recycle Bin), and a redraw of the bin's icon after its content changed. Deletes nothing.
# Parameters arrive only as -Json <base64 JSON>; one JSON object on stdout.
param([string]$Json = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Send($value) { [Console]::Out.Write((ConvertTo-Json -InputObject $value -Depth 3 -Compress)) }

$p = New-Object PSObject
if ($Json) { $p = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($Json)) | ConvertFrom-Json }

try {
  switch ([string]$p.op) {
    'sid' { Send @{ ok = $true; sid = [string][System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value } }
    'refresh' {
      Add-Type -Namespace Friday -Name BinIcon -MemberDefinition '[DllImport("shell32.dll")] public static extern int SHUpdateRecycleBinIcon();'
      [void][Friday.BinIcon]::SHUpdateRecycleBinIcon()
      Send @{ ok = $true }
    }
    default { Send @{ ok = $false; error = ('Unknown op: ' + [string]$p.op) } }
  }
} catch {
  Send @{ ok = $false; error = [string]$_.Exception.Message }
}
