param(
  [string]$BackupDir = ".\backups"
)

$ErrorActionPreference = "Stop"

if (-not $env:DATABASE_URL) {
  throw "DATABASE_URL environment variable must be set."
}

New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
$timestamp = (Get-Date).ToUniversalTime().ToString("yyyyMMddTHHmmssZ")
$outFile = Join-Path $BackupDir "mirro-$timestamp.dump"

pg_dump --format=custom --no-owner --no-acl --dbname="$env:DATABASE_URL" --file="$outFile"
if ($LASTEXITCODE -ne 0) {
  throw "pg_dump failed with exit code $LASTEXITCODE"
}

$hash = (Get-FileHash -Path $outFile -Algorithm SHA256).Hash.ToLowerInvariant()
"$hash  $(Split-Path $outFile -Leaf)" | Set-Content -Path "$outFile.sha256" -Encoding ASCII

Write-Host "Backup created: $outFile"
Write-Host "Checksum written: $outFile.sha256"
