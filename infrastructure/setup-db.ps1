# Zouplin — crée l'utilisateur et la base PostgreSQL de développement.
# Le mot de passe du superutilisateur « postgres » (choisi à l'installation) est demandé par psql.
# Le mot de passe de l'utilisateur « velox » est lu dans server/.env (VELOX_DB_PASSWORD).

$ErrorActionPreference = 'Stop'
$psql = 'C:\Program Files\PostgreSQL\19\bin\psql.exe'
if (-not (Test-Path $psql)) { $psql = (Get-Command psql -ErrorAction Stop).Source }

$envFile = Join-Path $PSScriptRoot '..\server\.env'
$line = Get-Content $envFile | Where-Object { $_ -like 'VELOX_DB_PASSWORD=*' } | Select-Object -First 1
if (-not $line) { throw "VELOX_DB_PASSWORD introuvable dans $envFile" }
$dbpw = $line.Substring('VELOX_DB_PASSWORD='.Length).Trim()

$sql = @"
DO `$`$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'velox') THEN
    CREATE ROLE velox LOGIN PASSWORD '$dbpw';
  ELSE
    ALTER ROLE velox WITH LOGIN PASSWORD '$dbpw';
  END IF;
END
`$`$;
SELECT 'CREATE DATABASE velox OWNER velox ENCODING ''UTF8'' TEMPLATE template0'
WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = 'velox')\gexec
"@

$tmp = New-TemporaryFile
# UTF-8 sans BOM : Windows PowerShell 5.1 ajoute un BOM avec -Encoding utf8, que psql refuse.
[System.IO.File]::WriteAllText($tmp.FullName, $sql, (New-Object System.Text.UTF8Encoding $false))
try {
    Write-Host "Connexion à PostgreSQL en tant que « postgres » (mot de passe d'installation demandé)..." -ForegroundColor Cyan
    & $psql -h localhost -p 5432 -U postgres -d postgres -v ON_ERROR_STOP=1 -f $tmp
    if ($LASTEXITCODE -ne 0) { throw "psql a échoué ($LASTEXITCODE)" }
    Write-Host "Base « velox » prête." -ForegroundColor Green
} finally {
    Remove-Item $tmp -Force
}
