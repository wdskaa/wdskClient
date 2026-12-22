# Generates a new Ed25519 (minisign) keypair for Tauri v2 updater signing.
# The private key is stored OUTSIDE the repository (default: $env:USERPROFILE\.tauri-keys\wdskClient.key).
# NEVER commit the private key or its password to Git!

param(
    [string]$OutDir = "$env:USERPROFILE\.tauri-keys",
    [string]$KeyName = "wdskClient"
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $OutDir)) {
    New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
}

$keyPath = Join-Path $OutDir "$KeyName.key"
$pubPath = "$keyPath.pub"

if (Test-Path $keyPath) {
    Write-Host "Key already exists at: $keyPath" -ForegroundColor Yellow
    Write-Host "Delete or pass a different -KeyName if you want to rotate keys." -ForegroundColor Yellow
    if (Test-Path $pubPath) {
        Write-Host "`nPublic key (put into src-tauri/tauri.conf.json -> plugins.updater.pubkey):" -ForegroundColor Cyan
        Get-Content $pubPath -Raw
    }
    exit 0
}

Write-Host "Generating Ed25519 minisign keypair via Tauri CLI..." -ForegroundColor Cyan
npx.cmd tauri signer generate -w $keyPath

if ($LASTEXITCODE -ne 0) {
    throw "tauri signer generate failed with exit code $LASTEXITCODE"
}

Write-Host "`nDone! Next steps:" -ForegroundColor Green
Write-Host "1. Copy the contents of '$pubPath' into src-tauri/tauri.conf.json -> plugins.updater.pubkey"
Write-Host "2. Keep '$keyPath' strictly outside the repo (backed up in a password manager / GitHub Secrets)."
Write-Host "3. When building a signed release, set:"
Write-Host "   `$env:TAURI_SIGNING_PRIVATE_KEY = (Get-Content -Raw '$keyPath')"
Write-Host "   `$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = '<your-password>'"
Write-Host "   npx.cmd tauri build --config '{`"bundle`":{`"createUpdaterArtifacts`":true}}'"
