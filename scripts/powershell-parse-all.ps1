# FRIDAY - parse every tracked PowerShell file with the parser of the shell that runs this script.
#
# PR Validation runs it twice on Windows: under Windows PowerShell 5.1 (powershell.exe, what setup and the
# installer smoke use) and under PowerShell 7 (pwsh). The script analyzer's Error rules run too when the
# PSScriptAnalyzer module is on the machine. Exit 1 on any parse or analyzer error, or when no file was found.
# Run it from the repository root:  powershell -NoProfile -File scripts\powershell-parse-all.ps1

$ErrorActionPreference = 'Stop'
$files = @(git ls-files '*.ps1' '*.psm1')
if ($LASTEXITCODE -ne 0) {
  Write-Host '::error::git ls-files failed, so the PowerShell files could not be listed'
  exit 1
}
if ($files.Count -eq 0) {
  Write-Host '::error::no PowerShell file was found to parse'
  exit 1
}
$bad = 0
foreach ($f in $files) {
  $tokens = $null
  $errors = $null
  $full = (Resolve-Path -LiteralPath $f).Path
  [void][System.Management.Automation.Language.Parser]::ParseFile($full, [ref]$tokens, [ref]$errors)
  foreach ($x in @($errors)) {
    if ($null -eq $x) { continue }
    $bad++
    Write-Host "::error file=$f,line=$($x.Extent.StartLineNumber)::$($x.Message)"
  }
}
if (Get-Module -ListAvailable -Name PSScriptAnalyzer) {
  foreach ($f in $files) {
    foreach ($x in @(Invoke-ScriptAnalyzer -Path $f -Severity Error)) {
      if ($null -eq $x) { continue }
      $bad++
      Write-Host "::error file=$f,line=$($x.Line)::$($x.RuleName): $($x.Message)"
    }
  }
} else {
  Write-Host 'PSScriptAnalyzer is not on this machine: parse only'
}
Write-Host "PowerShell $($PSVersionTable.PSVersion): $($files.Count) file(s), $bad problem(s)"
if ($bad -gt 0) { exit 1 }
exit 0
