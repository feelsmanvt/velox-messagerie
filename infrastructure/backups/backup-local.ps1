# Zouplin — sauvegarde de la base locale de développement (PostgreSQL Windows).
# Utilisation : powershell -ExecutionPolicy Bypass -File infrastructure\backups\backup-local.ps1
$ErrorActionPreference = 'Stop'
$pgBin = 'C:\Program Files\PostgreSQL\19\bin'
$envFile = Join-Path $PSScriptRoot '..\..\server\.env'
$password = (Get-Content $envFile | Where-Object { $_ -match '^VELOX_DB_PASSWORD=' }) -replace '^VELOX_DB_PASSWORD=', ''
if (-not $password) { throw 'VELOX_DB_PASSWORD introuvable dans server\.env' }

$dir = Join-Path $PSScriptRoot 'dumps'
New-Item -ItemType Directory -Force $dir | Out-Null
$file = Join-Path $dir ("velox-{0}.dump" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))

$env:PGPASSWORD = $password
try {
    & "$pgBin\pg_dump.exe" -h localhost -U velox -d velox --format=custom --compress=9 --no-owner --file=$file
    if ($LASTEXITCODE -ne 0) { throw "pg_dump a échoué (code $LASTEXITCODE)" }
} finally {
    Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
}
Write-Host "Sauvegarde créée : $file"

# Conserve les 14 dernières sauvegardes
Get-ChildItem $dir -Filter 'velox-*.dump' | Sort-Object LastWriteTime -Descending | Select-Object -Skip 14 | Remove-Item
