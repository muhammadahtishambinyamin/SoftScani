param(
  [string]$ApiBaseUrl = "",
  [string]$PayloadEncKey = ""
)

$ErrorActionPreference = "Stop"
$windowAppDir = Split-Path -Parent $PSScriptRoot
$publishDir = Join-Path $windowAppDir "publish\win-x64"
$payloadZip = Join-Path $PSScriptRoot "payload.zip"
$distDir = Join-Path $windowAppDir "dist"

Write-Host "==> 1. Cleaning previous self-contained publish and installer artifacts..."
Stop-Process -Name "SoftScani-Setup-v1.0.0" -Force -ErrorAction SilentlyContinue
if (Test-Path $publishDir) { Remove-Item $publishDir -Recurse -Force }
if (Test-Path $payloadZip) { Remove-Item $payloadZip -Force }
$setupObj = Join-Path $PSScriptRoot "obj"
$setupBin = Join-Path $PSScriptRoot "bin"
if (Test-Path $setupObj) { Remove-Item $setupObj -Recurse -Force }
if (Test-Path $setupBin) { Remove-Item $setupBin -Recurse -Force }
if (Test-Path (Join-Path $distDir "SoftScani-Setup-v1.0.0.exe")) {
  Remove-Item (Join-Path $distDir "SoftScani-Setup-v1.0.0.exe") -Force
}

if ($ApiBaseUrl -or $PayloadEncKey) {
  $appSettingsPath = Join-Path $windowAppDir "appsettings.json"
  $cfg = Get-Content $appSettingsPath -Raw | ConvertFrom-Json
  if ($ApiBaseUrl) { $cfg.ApiBaseUrl = $ApiBaseUrl.TrimEnd('/') }
  if ($PayloadEncKey) { $cfg.PayloadEncKey = $PayloadEncKey }
  $cfg | ConvertTo-Json -Depth 4 | Set-Content $appSettingsPath -Encoding UTF8
  Write-Host "==> Updated bundled appsettings.json ApiBaseUrl=$($cfg.ApiBaseUrl)"
}

Write-Host "==> 2. Publishing zero-dependency win-x64 SoftScani.exe..."
Push-Location $windowAppDir
dotnet publish "SoftScani.PrintAgent.csproj" -c Release -r win-x64 --self-contained true -p:PublishSingleFile=false -o $publishDir
if ($LASTEXITCODE -ne 0) { Pop-Location; throw "dotnet publish failed for SoftScani.PrintAgent.csproj" }
Pop-Location

Write-Host "==> 3. Packing payload.zip..."
Start-Sleep -Seconds 2
Add-Type -AssemblyName System.IO.Compression.FileSystem
[System.IO.Compression.ZipFile]::CreateFromDirectory($publishDir, $payloadZip, [System.IO.Compression.CompressionLevel]::Optimal, $false)

Write-Host "==> 4. Building single-file Windows Setup EXE (SoftScani-Setup-v1.0.0.exe)..."
Push-Location $PSScriptRoot
if (-not (Test-Path $distDir)) { New-Item -ItemType Directory -Path $distDir -Force | Out-Null }
dotnet publish "SoftScaniSetup.csproj" -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -o $distDir
if ($LASTEXITCODE -ne 0) { Pop-Location; throw "dotnet publish failed for SoftScaniSetup.csproj" }
Pop-Location

Get-Item (Join-Path $distDir "SoftScani-Setup-v1.0.0.exe") | Select-Object FullName, Length
