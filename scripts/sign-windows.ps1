# FRIDAY - Windows code-signing helper
#
# Gives the FRIDAY executables a real Authenticode signature so Windows shows
# "Devendra Singh Meena (devendrarj25)" as the publisher instead of
# "Unknown publisher".
#
# Production mode requires a CA-issued PFX. Self-signing is available only
# when a developer explicitly passes -AllowSelfSigned for local testing.
# GitHub Actions and scripts/build-windows.cmd never pass -AllowSelfSigned.
#
# The PFX password is read from CSC_KEY_PASSWORD when -PfxPassword is not given (the build pipeline passes it that way,
# so it is not on a process command line).
#
# Usage (PowerShell as Administrator, from the project root):
#   powershell -ExecutionPolicy Bypass -File scripts/sign-windows.ps1 -PfxPath C:\certs\friday.pfx -PfxPassword "secret"
#   powershell -ExecutionPolicy Bypass -File scripts/sign-windows.ps1 -AllowSelfSigned

# The PFX password arrives as text (CSC_KEY_PASSWORD or -PfxPassword); the only use is the one conversion below, which hands
# it to Import-PfxCertificate so it never reaches a command line.
[Diagnostics.CodeAnalysis.SuppressMessageAttribute('PSAvoidUsingConvertToSecureStringWithPlainText', '')]
param(
  [string]$Subject   = "CN=Devendra Singh Meena (devendrarj25), O=FRIDAY, C=IN",
  [string]$PfxPath   = $env:CSC_LINK,
  [string]$PfxPassword = $env:CSC_KEY_PASSWORD,
  [string]$TargetDir = "release",
  [string]$TimestampUrl = "http://timestamp.digicert.com",
  [string[]]$FallbackTimestampUrls = @("http://timestamp.sectigo.com", "http://timestamp.globalsign.com/tsa/r6advanced1"),
  [string]$ExpectedPublisher = "",
  [switch]$AllowSelfSigned
)

$ErrorActionPreference = "Stop"
trap {
  Write-Host "[FRIDAY] FAIL $($_.Exception.Message)"
  exit 1
}

function Get-SignTool {
  # Both Program Files roots, like scripts/no-sign.cjs findSignTool.
  $kits = @("${env:ProgramFiles(x86)}\Windows Kits\10\bin", "${env:ProgramFiles}\Windows Kits\10\bin") | Where-Object { $_ -and (Test-Path $_) }
  $candidates = $kits | ForEach-Object { Get-ChildItem $_ -Recurse -Filter signtool.exe -ErrorAction SilentlyContinue } |
    Where-Object { $_.FullName -match "x64" } |
    Sort-Object { $v = $null; if ([version]::TryParse($_.Directory.Parent.Name, [ref]$v)) { $v } else { [version]"0.0" } } -Descending
  if (-not $candidates) {
    throw "signtool.exe not found. Install the Windows 10/11 SDK (Signing Tools component)."
  }
  return $candidates[0].FullName
}

$signtool = Get-SignTool
Write-Host "signtool: $signtool"

if (-not $PfxPath) {
  if (-not $AllowSelfSigned) {
    throw "A CA-issued PFX is required. Pass -PfxPath, or use -AllowSelfSigned only for local development."
  }
  # --- Self-signed certificate -------------------------------------------
  $cert = Get-ChildItem Cert:\CurrentUser\My |
    Where-Object { $_.Subject -eq $Subject -and $_.NotAfter -gt (Get-Date) } |
    Select-Object -First 1

  if (-not $cert) {
    Write-Host "Creating self-signed code-signing certificate..."
    $cert = New-SelfSignedCertificate `
      -Type CodeSigningCert `
      -Subject $Subject `
      -KeyUsage DigitalSignature `
      -KeyAlgorithm RSA -KeyLength 4096 `
      -CertStoreLocation Cert:\CurrentUser\My `
      -NotAfter (Get-Date).AddYears(5)
  }

  # Trust it on this machine so Windows stops calling the app "Unknown publisher".
  $tmp = Join-Path $env:TEMP "friday-codesign.cer"
  Export-Certificate -Cert $cert -FilePath $tmp | Out-Null
  Import-Certificate -FilePath $tmp -CertStoreLocation Cert:\LocalMachine\Root | Out-Null
  Import-Certificate -FilePath $tmp -CertStoreLocation Cert:\LocalMachine\TrustedPublisher | Out-Null
  Remove-Item $tmp -Force

  $thumb = $cert.Thumbprint
  $signKey = @("/sha1", $thumb)
} else {
  if (-not (Test-Path $PfxPath)) { throw "PFX not found: $PfxPath" }
  if ($PfxPassword) {
    # The password never reaches a command line: the certificate goes into a throwaway CurrentUser entry and signtool
    # is given its thumbprint; the entry is removed again at the end.
    $secure = ConvertTo-SecureString -String $PfxPassword -AsPlainText -Force
    $imported = Import-PfxCertificate -FilePath $PfxPath -CertStoreLocation Cert:\CurrentUser\My -Password $secure
    $importedThumb = $imported.Thumbprint
    $signKey = @("/sha1", $importedThumb)
  } else {
    $signKey = @("/f", $PfxPath)
  }
}
$timestampUrls = @($TimestampUrl) + @($FallbackTimestampUrls)

$targets = Get-ChildItem $TargetDir -Recurse -Include *.exe -ErrorAction SilentlyContinue
if (-not $targets) { throw "No .exe found under '$TargetDir'. Build first: npm run desktop:build" }

try {
foreach ($exe in $targets) {
  # A file that already carries a Valid Authenticode signature (electron-builder signed it inline through
  # scripts/no-sign.cjs) is left byte for byte as it is: signing it again would change the installer after
  # latest.yml (sha512, size) and the .blockmap were written from it.
  $existing = Get-AuthenticodeSignature $exe.FullName
  if ($existing.Status -eq "Valid") {
    if ($ExpectedPublisher -and $existing.SignerCertificate.Subject -notlike "*$ExpectedPublisher*") {
      throw "Unexpected publisher on $($exe.FullName): $($existing.SignerCertificate.Subject)"
    }
    Write-Host "already signed (Valid signature, kept as it is): $($exe.FullName)"
    continue
  }
  Write-Host "signing $($exe.FullName)"
  $signed = $false
  foreach ($stamp in $timestampUrls) {
    & $signtool sign @signKey /fd SHA256 /tr $stamp /td SHA256 $exe.FullName
    if ($LASTEXITCODE -eq 0) { $signed = $true; break }
    Write-Host "time server $stamp did not answer; trying the next one"
  }
  if (-not $signed) { throw "signtool failed for $($exe.FullName)" }
  & $signtool verify /pa /v $exe.FullName | Out-Null
  $signature = Get-AuthenticodeSignature $exe.FullName
  if ($signature.Status -ne "Valid") { throw "Invalid Authenticode signature on $($exe.FullName): $($signature.Status)" }
  if ($ExpectedPublisher -and $signature.SignerCertificate.Subject -notlike "*$ExpectedPublisher*") {
    throw "Unexpected publisher on $($exe.FullName): $($signature.SignerCertificate.Subject)"
  }
}
} finally {
  if ($importedThumb) { Remove-Item -Path "Cert:\CurrentUser\My\$importedThumb" -DeleteKey -ErrorAction SilentlyContinue }
}

Write-Host "All FRIDAY executables signed."
