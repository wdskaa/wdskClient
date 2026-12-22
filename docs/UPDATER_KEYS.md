# Подпись обновлений wdskClient v3.0 (Ed25519 / minisign)

Автообновление в `wdskClient v3.0` использует `tauri-plugin-updater` с криптографической проверкой подписи **Ed25519 (minisign)** (fail-closed до остановки VPN и запуска NSIS).

## 1. Первичная генерация пары ключей

Запустите скрипт из корня репозитория:

```powershell
powershell -ExecutionPolicy Bypass -File scripts/generate-updater-keys.ps1
```

Скрипт вызовет `npx.cmd tauri signer generate -w "$env:USERPROFILE\.tauri-keys\wdskClient.key"`:
- Приватный ключ сохраняется **строго вне репозитория** (`%USERPROFILE%\.tauri-keys\wdskClient.key`).
- В `.gitignore` дополнительно заблокированы `*.key`, `*.key.pub` и `.tauri-keys/`.
- Скопируйте содержимое `%USERPROFILE%\.tauri-keys\wdskClient.key.pub` в `src-tauri/tauri.conf.json` → `plugins.updater.pubkey`.

> **Важно:** В репозитории до локальной генерации хранится синтаксически валидный placeholder-ключ (`WDSK_PLACEHOLDER_REPLACE_BEFORE_RELEASE`), к которому **не существует** приватного ключа. Перед публикацией боевого релиза v3.0 обязательно замените его на ваш реальный `pubkey`.

## 2. Сборка подписанного релиза

```powershell
$env:TAURI_SIGNING_PRIVATE_KEY = (Get-Content -Raw "$env:USERPROFILE\.tauri-keys\wdskClient.key")
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = "<ваш пароль>"
cargo build --release -p wdsk-service
npx.cmd tauri build --config '{"bundle":{"createUpdaterArtifacts":true}}'
```

После сборки Tauri создаст в `target/release/bundle/nsis/`:
- `wdskClient_<version>_x64-setup.exe`
- `wdskClient_<version>_x64-setup.exe.sig`

## 3. Формат `latest.json` для GitHub Releases

Загрузите `.exe`, `.exe.sig` и `latest.json` в GitHub Release (`https://github.com/wdskaa/wdskClient/releases/latest/download/latest.json`):

```json
{
  "version": "3.0.0",
  "notes": "Описание изменений релиза",
  "pub_date": "2026-12-23T00:00:00Z",
  "platforms": {
    "windows-x86_64": {
      "signature": "<содержимое .exe.sig>",
      "url": "https://github.com/wdskaa/wdskClient/releases/download/v3.0.0/wdskClient_3.0.0_x64-setup.exe"
    }
  }
}
```
