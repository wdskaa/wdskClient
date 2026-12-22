# wdskClient v3.0 (VPN-конструктор)

Десктопный **VPN-клиент-конструктор** и центр управления раздельной маршрутизацией для Windows на базе **Rust + Tauri v2 + системной службы `wdsk-service`**, с встроенными ядрами **sing-box** и **Xray**, поддержкой **Zapret (DPI)**, горячим свапом серверов без разрыва игр, живыми обоями, Live Ambilight и полной модульной кастомизацией интерфейса.

---

## Архитектура v3.0 (Rust + Tauri v2 + `wdsk-service`)

- **Разделение привилегий и полноценная песочница WebView2:** интерфейс `wdskClient.exe` работает от обычного пользователя (`Elevation: No`, без `--no-sandbox`) с раздельными Tauri v2 Capabilities (`main`, `#tray`, `#hud`) и проверкой `window.label()` на стороне Rust.
- **Привилегированная служба `wdsk-service` (Session 0, `NT AUTHORITY\SYSTEM`):** единый владелец `sing-box.exe` и `xray.exe` внутри Windows **Job Object** (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, 0 orphan-процессов), очистка ghost Wintun-адаптеров, `SetTcpEntry`, `DnsFlushResolverCache` и управление службой `zapret` через нативный Win32 SCM API (с защитой Named Pipe через SDDL и верификацию пути клиента).
- **0 вызовов PowerShell / CLI в штатной работе:** все системные вызовы (WinINet `InternetSetOptionW`, `CreateToolhelp32Snapshot`, `GetExtendedTcpTable`, `SetTcpEntry`, SCM, SetupAPI) реализованы на нативном Win32 API в Rust (< 1 мс).
- **Ультранизкое потребление ОЗУ в трее (`0` процессов `msedgewebview2.exe` в простое):**
  - Главное окно выгружает WebView2 через 3.5 сек после сворачивания в трей и бесшовно восстанавливает координаты и активную вкладку при открытии.
  - Окна `#tray` и `#hud` создаются лениво и выгружаются по idle-таймеру (`35s` / `20s`).
  - `#hud` использует нативные Win32-флаги `WS_EX_NOACTIVATE | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_TOPMOST` — никогда не перехватывает фокус и клики в полноэкранных и borderless играх.
- **Криптографически подписанное автообновление Ed25519 (minisign):** `tauri-plugin-updater` проверяет асимметричную подпись до остановки ядра и запуска per-machine NSIS-установщика.

---

## Фишки и возможности

### Клиент-конструктор (полная свобода интерфейса)
- **Модульный редактор любой вкладки** *(кроме Настроек)*: двигайте, масштабируйте, переименовывайте и удаляйте любые блоки с магнитной сеткой, направляющими и автоматической адаптацией под любое разрешение окна и полный экран.
- **Плавающий режим и разбор бордов:** отключайте рамки и разбирайте готовые панели на отдельные независимые кнопки, поля ввода и графики.
- **Быстрая правка без входа в редактор:** перетаскивайте любой элемент **колёсиком (средней кнопкой) мыши** с автосохранением позиции, а по **двойному клику / ПКМ** открывайте инспектор (цвет, прозрачность, шрифт, скругление, название).
- **Свои элементы и состояние по статусу VPN:** выносите отдельные серверы на Главную, добавляйте собственные медиа-виджеты (фото / GIF / видео — в том числе в **двойном режиме OFF / ON** с плавным кроссфейдом), настраивайте видимость **любого виджета** отдельно для выключенного и включённого VPN и собирайте **быстрые кнопки в боковой панели**.
- **Полноценные конфиг-профили:** сохраняйте и переключайте готовые стили целиком в 1 клик (раскладка + обои + цвета + эффекты курсора + анимации + масштаб UI), экспортируйте и делитесь темами без ключей и подписок.
- **Живые обои и кастомная кнопка VPN:** поддержка фото, GIF и видео (потоковый HTTP `Range` 206 через `wdsk-media`), **Live Ambilight** (автосинхронизация цвета интерфейса и HUD под обои), двойной режим (`OFF` / `ON`) и история последних 10 загрузок.
- **Интерактивные эффекты курсора:** 8 Canvas-эффектов с `Auto-Idle Sleep` (0% CPU в покое) и тумблер **«⚡ Лёгкий режим»** для слабых ПК.

### Сеть, маршрутизация и игры
- **Автономные встроенные ядра (`sing-box` + `Xray` + `WinTUN`):** работает из коробки без сторонних клиентов. Поддержка подписок (`https://...`, `happ://add/...`), прямых URI (`VLESS`, `Hysteria2`, `Trojan`, `Shadowsocks`), Base64 и Xray/sing-box JSON (включая `XHTTP + REALITY`).
- **Горячий свап серверов (Zero-Downtime Hot-Swap):** мгновенное переключение между любыми серверами (включая `Xray JSON`) без перезапуска ядра и без пересоздания адаптера `wdsk-tun`.
- **3 режима маршрутизации:** Системный прокси, Гибрид (PAC + Zapret с авто-подхватом CDN-компаньонов для 35+ сервисов) и Весь ПК (TUN) с Per-App исключениями.
- **Игровой сервер, автопереключение и HUD-плашки поверх экрана:** при запуске игры из списка туннель автоматически переключается на игровой сервер, а поверх экрана вылетает non-activating HUD-плашка с автосинхроном цвета Live Ambilight.
- **Диагностика и самовосстановление:** пинг каждого правила `⚡`, Live Connections, спидтест (DL/UL/Ping/Jitter/UDP), fail-closed `NetworkGuard` (`coexist`/`takeover`), Zapret Doctor и кнопка **«Аварийный сброс сети» (Panic Fix)**.

---

## Установка и обновление (Windows 10 / 11 x64)

1. Скачайте `wdskClient-Setup-v3.0.exe` из раздела **Releases**.
2. Запустите установщик (если Windows SmartScreen покажет предупреждение для неподписанного файла — нажмите **«Подробнее» → «Выполнить в любом случае»**).
3. Установщик установит приложение в `%ProgramFiles%\wdskClient`, зарегистрирует и запустит системную службу `wdsk-service`, а при обновлении поверх Electron `v2.6.x` автоматически удалит старую копию в `%LOCALAPPDATA%\Programs\wdskClient` и задачу `wdskClientAutoStart`, **полностью сохранив ваши данные в `%APPDATA%\wdskClient`**.

> Если Windows Defender заблокирует встроенные файлы ядра (`sing-box.exe` / `xray.exe`), приложение покажет баннер с кнопкой быстрого перехода в папку ядер для добавления в исключения.

---

## Сборка из исходников

Требования: **Rust (`stable-x86_64-pc-windows-msvc`)**, **VS Build Tools 2022 (Desktop C++)**, **Node.js 20+** и **Windows 10/11 x64**.

```powershell
# Установка JS-зависимостей
npm.cmd install

# Запуск в режиме разработки (Tauri v2 + Vite)
npm.cmd run dev

# Проверка типов и сборка фронтенда
npm.cmd run build

# Запуск тестов (Vitest + Cargo workspace + Clippy)
npm.cmd test
cargo test --workspace
cargo clippy --workspace --all-targets -- -D warnings

# Сборка release wdsk-service + per-machine NSIS-установщика
npm.cmd run tauri:build

# Подготовка переходного комплекта для GitHub Releases (v2.6.x SHA256SUMS + v3.0+ latest.json)
npm.cmd run release:prepare
```

Подробнее про генерацию и подпись ключами Ed25519 см. в [docs/UPDATER_KEYS.md](docs/UPDATER_KEYS.md) и [docs/V3_ARCHITECTURE.md](docs/V3_ARCHITECTURE.md).

---

## Технологический стек

- **Desktop & Privileged Service:** Rust, Tauri v2, `wdsk-service` (Windows Service / Session 0, Named Pipe RPC, Win32 API)
- **UI:** React 19, TypeScript, Vite 6, Tailwind CSS v4, Zustand, Lucide Icons
- **Core & Networking:** `sing-box` 1.12.12, `Xray`, `WinTUN`, Clash API WebSocket telemetry, встроенный HTTP PAC-сервер
- **Updater & Installer:** `tauri-plugin-updater` (Ed25519 / minisign), per-machine NSIS (`src-tauri/nsis/hooks.nsh`)
- **Testing:** Cargo workspace tests + Vitest
