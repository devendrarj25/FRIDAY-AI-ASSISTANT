# FRIDAY - tools/devices/printers - ps/printers.ps1
# This PC's printers, their queues, the default printer, cancelling one job and handing a PDF to the app that
# registers the PrintTo verb for it. Parameters arrive only as -Json <base64 JSON>; nothing is interpolated into
# a command line. Output is one JSON object on stdout.
param([string]$Json = '')
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Send($value) { [Console]::Out.Write((ConvertTo-Json -InputObject $value -Depth 5 -Compress)) }

$p = New-Object PSObject
if ($Json) { $p = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($Json)) | ConvertFrom-Json }

function Default-Name { $d = Get-CimInstance -ClassName Win32_Printer -Filter 'Default = TRUE' | Select-Object -First 1; if ($d) { return $d.Name } return $null }

function Jobs($printer) {
  return @(Get-PrintJob -PrinterName $printer -ErrorAction SilentlyContinue | ForEach-Object {
    $when = $null; if ($_.SubmittedTime) { $when = $_.SubmittedTime.ToString('o') }
    @{ printer = $printer; id = [int]$_.Id; document = [string]$_.DocumentName; status = [string]$_.JobStatus; pages = $_.TotalPages; printed = $_.PagesPrinted; bytes = $_.Size; submitted = $when }
  })
}

try {
  switch ([string]$p.op) {
    'list' {
      $default = Default-Name
      $rows = @(Get-Printer | ForEach-Object {
        @{ name = $_.Name; status = [string]$_.PrinterStatus; driver = $_.DriverName; shared = [bool]$_.Shared; type = [string]$_.Type; jobs = [int]$_.JobCount; isDefault = ($_.Name -eq $default) }
      })
      Send @{ ok = $true; printers = $rows; default = $default }
    }
    'default' { Send @{ ok = $true; default = (Default-Name) } }
    'queue' {
      $rows = @()
      if ($p.printer) { $rows = Jobs ([string]$p.printer) }
      else { foreach ($printer in Get-Printer) { $rows += Jobs $printer.Name } }
      Send @{ ok = $true; jobs = @($rows) }
    }
    'cancel' {
      Remove-PrintJob -PrinterName ([string]$p.printer) -ID ([int]$p.id)
      Send @{ ok = $true; cancelled = [int]$p.id; printer = [string]$p.printer }
    }
    'set_default' {
      $previous = Default-Name
      $name = [string]$p.printer
      $target = Get-CimInstance -ClassName Win32_Printer | Where-Object { $_.Name -eq $name } | Select-Object -First 1
      if (-not $target) { throw ('No printer is named ' + $name + '.') }
      $r = Invoke-CimMethod -InputObject $target -MethodName SetDefaultPrinter
      if ($r.ReturnValue -ne 0) { throw ('Windows refused (code ' + $r.ReturnValue + ').') }
      Send @{ ok = $true; previous = $previous; default = (Default-Name) }
    }
    'print_to' {
      $file = [string]$p.path
      if (-not (Test-Path -LiteralPath $file -PathType Leaf)) { throw 'That file does not exist.' }
      if ([System.IO.Path]::GetExtension($file) -ne '.pdf') { throw 'Only a PDF is handed to the PDF app.' }
      try {
        if ($p.printer) { Start-Process -FilePath $file -Verb PrintTo -ArgumentList ('"' + ([string]$p.printer -replace '"', '') + '"') -WindowStyle Hidden }
        else { Start-Process -FilePath $file -Verb Print -WindowStyle Hidden }
        Send @{ ok = $true; handedOff = $true }
      } catch {
        Send @{ ok = $false; noVerb = $true; error = 'No app on this PC prints this file type from the command line.' }
      }
    }
    default { Send @{ ok = $false; error = ('Unknown op: ' + [string]$p.op) } }
  }
} catch {
  Send @{ ok = $false; error = [string]$_.Exception.Message }
}
