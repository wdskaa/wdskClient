# Подпись обновлений и публикация релиза wdskClient v3.0+ (Ed25519 / minisign)

Автообновление в `wdskClient v3.0+` использует `tauri-plugin-updater` с криптографической проверкой подписи **Ed25519 (minisign)** (fail-closed до остановки VPN и запуска NSIS).

## 1. Первичная генерация пары ключей

```powershell
powershell -ExecutionPolicy Bypass -File scripts/generate-updater-keys.ps1
```

- Приватный ключ сохраняется **строго вне репозитория** (`%USERPROFILE%\.tauri-keys\wdskClient.key`).
- В `.gitignore` заблокированы `*.key`, `*.key.pub` и `.tauri-keys/`.
- Публичный ключ из `%USERPROFILE%\.tauri-keys\wdskClient.key.pub` зашивается в `src-tauri/tauri.conf.json` → `plugins.updater.pubkey`.

## 2. Сборка подписанного релиза и подготовка переходного комплекта (`v2.6.x` → `v3.0`)

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = (Get-Content -Raw "$env:USERPROFILE\.tauri-keys\wdskClient.key")
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "<ваш пароль>"

cargo build --release -p wdsk-service
npx.cmd tauri build --config src-tauri/tauri.release.conf.json --config '{"bundle":{"createUpdaterArtifacts":true}}'
node scripts/prepare-v3-release.mjs --require-sig
```

Скрипт `scripts/prepare-v3-release.mjs` сформирует в `dist/release-v3.0/` единый комплект артефактов, совместимый **одновременно** с апдейтером `v2.6.x` и Ed25519-апдейтером `v3.0+`:
- `wdskClient-Setup-v3.0.exe` — подписанный per-machine NSIS-установщик (единый бинарник для `v2.6.x` и `v3.0+`);
- `SHA256SUMS.txt` — контрольная сумма SHA-256 для fail-closed апдейтера `v2.6.1`/`v2.6.2`;
- `wdskClient-Setup-v3.0.exe.sig` — Ed25519 подпись установщика;
- `latest.json` — манифест `tauri-plugin-updater` для `v3.0+`;
- `release-notes.md` — готовые заметки релиза в UTF-8 без BOM для `gh release create`.

## 3. Загрузка на GitHub Releases

```powershell
gh release create v3.0 `
  "dist\release-v3.0\wdskClient-Setup-v3.0.exe" `
  "dist\release-v3.0\SHA256SUMS.txt" `
  "dist\release-v3.0\wdskClient-Setup-v3.0.exe.sig" `
  "dist\release-v3.0\latest.json" `
  --title "wdskClient v3.0" `
  --notes-file "dist\release-v3.0\release-notes.md" `
  --latest
```
