param(
  [string]$ApiBaseUrl = "",
  [string]$PayloadEncKey = ""
)

$ErrorActionPreference = "Stop"
$windowAppDir = Split-Path -Parent $PSScriptRoot
[xml]$agentProj = Get-Content (Join-Path $windowAppDir "SoftScani.PrintAgent.csproj")
$appVersion = ($agentProj.Project.PropertyGroup.Version | Select-Object -First 1).Trim()
if (-not $appVersion) { $appVersion = "1.0.0" }
$publishDir = Join-Path $windowAppDir "publish\win-x64"
$payloadZip = Join-Path $PSScriptRoot "payload.zip"
$distDir = Join-Path $windowAppDir "dist"
$setupExeName = "SoftScani-Setup-v$appVersion"

Write-Host "==> 1. Cleaning previous self-contained publish and installer artifacts (v$appVersion)..."
Get-Process -Name "SoftScani-Setup-*" -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
if (Test-Path $publishDir) { Remove-Item $publishDir -Recurse -Force }
if (Test-Path $payloadZip) { Remove-Item $payloadZip -Force }
$setupObj = Join-Path $PSScriptRoot "obj"
$setupBin = Join-Path $PSScriptRoot "bin"
if (Test-Path $setupObj) { Remove-Item $setupObj -Recurse -Force }
if (Test-Path $setupBin) { Remove-Item $setupBin -Recurse -Force }
if (Test-Path (Join-Path $distDir "$setupExeName.exe")) {
  Remove-Item (Join-Path $distDir "$setupExeName.exe") -Force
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

Write-Host "==> 4. Building single-file Windows Setup EXE ($setupExeName.exe)..."
Push-Location $PSScriptRoot
if (-not (Test-Path $distDir)) { New-Item -ItemType Directory -Path $distDir -Force | Out-Null }
dotnet publish "SoftScaniSetup.csproj" -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:Version="$appVersion" -p:AssemblyName="$setupExeName" -o $distDir
if ($LASTEXITCODE -ne 0) { Pop-Location; throw "dotnet publish failed for SoftScaniSetup.csproj" }
Pop-Location

Get-Item (Join-Path $distDir "$setupExeName.exe") | Select-Object FullName, Length
