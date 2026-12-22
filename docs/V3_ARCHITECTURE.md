# Архитектура миграции wdskClient v3.0 (Rust + Tauri v2 + Windows Service)

> **Статус:** Этап 0 (инвентаризация и проектирование, без изменения существующего кода Electron v2.6.2).
> **Ветка:** `v3-tauri` (создана от `main`, базовый коммит `05451b5`).
> **Цели v3.0:**
> - Обычный пользовательский процесс UI (`Elevation: No`, без `requireAdministrator` и без `--no-sandbox`) с полноценной песочницей WebView2.
> - Вынос всех привилегированных операций (WinTUN, `SetTcpEntry`, Zapret SCM, очистка ghost Wintun, HKLM Chrome policy) в системную Windows-службу `wdsk-service` (`NT AUTHORITY\SYSTEM`, Session 0).
> - **0 вызовов `powershell.exe` / `cmd.exe` / `sc.exe` / `schtasks.exe` / `tasklist.exe`** в штатной работе — переход на нативный WinAPI в Rust.
> - **ОЗУ в трее ≤ 55–60 МБ** (0 процессов `msedgewebview2.exe` в простое за счёт destroy-on-tray для `main` и lazy+reap для `tray`/`hud`).
> - 100% сохранение пользовательских данных `%APPDATA%\wdskClient\*` при обновлении поверх `v2.6.x` и сохранение контракта `window.wdsk` для минимальных правок React 19 UI.

---

## 0. Статус окружения (зафиксировано на Этапе 0)

| Компонент | Статус на машине | Что требуется для Этапа 1+ |
| :--- | :--- | :--- |
| `rustc` / `cargo` / `rustup` | **Не установлены** | Установить `rustup` (toolchain `stable-x86_64-pc-windows-msvc`) |
| MSVC C++ Build Tools (`vswhere`, `link.exe`) | **Не найдены** | Установить Visual Studio Build Tools с компонентом *Desktop development with C++* (`VC.Tools.x86.x64`) + Windows 10/11 SDK |
| WebView2 Runtime | **Установлен (`159.0.4402.72`)** | Готово (системная установка в `HKLM\...\EdgeUpdate`) |
| Node.js / npm | **Установлены (`v24.22.0` / `11.19.1`)** | Готово |

---

## 1. Полная таблица инвентаризации кодовой базы v2.6.2 → v3.0

### 1.1. Карта привилегий: Session 0 (`wdsk-service`) vs Interactive User Session (`wdsk-ui`)

Критическая особенность Windows — **Session 0 Isolation**: у службы `NT AUTHORITY\SYSTEM` ветка `HKCU` указывает на `HKEY_USERS\.DEFAULT` (`S-1-5-18`), а не на профиль интерактивного пользователя, и служба не может запускать GUI-приложения в пользовательской сессии. Поэтому граница ответственности разделяется строго по системным доменам:

| Слой | Процесс / Сессия / Права | Владеет и выполняет |
| :--- | :--- | :--- |
| **Привилегированный бэкенд** | `wdsk-service.exe`<br>Session 0 (`NT AUTHORITY\SYSTEM`) | • Единый владелец `sing-box.exe` и `xray.exe` **во всех режимах** (`hybrid`, `system-proxy`, `tun`, `happ-bridge`) внутри **Windows Job Object** (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`).<br>• Запись `runtime-singbox.json` / `runtime-xray.json` в защищённую папку `%ProgramData%\wdskClient\runtime\` (ACL: `SYSTEM:F`, `Administrators:F`, `Users:R`).<br>• Очистка ghost-адаптеров `SWD\WINTUN\*` через SetupAPI.<br>• Сброс внешних TCP-сокетов приложений (`GetExtendedTcpTable` + `SetTcpEntry(DELETE_TCB)`).<br>• Сброс системного DNS-кэша (`DnsFlushResolverCache`).<br>• Управление службой `zapret` через SCM (`OpenSCManagerW` / `ChangeServiceConfigW` / `StartServiceW` / `ControlService`) и изоляция тестового `winws.exe` в отдельном `JobObject`.<br>• Запись `HKLM\SOFTWARE\Policies\Google\Chrome` (только в `guardMode === 'takeover'`).<br>• Поиск конфликтующих DPI-процессов (`goodbyedpi.exe`, чужой `winws.exe`) по всем сессиям.<br>• Аварийная зачистка зависших `sing-box.exe`/`xray.exe` (`PanicReset`). |
| **Пользовательский UI / ядро** | `wdskClient.exe` (Tauri v2)<br>Session > 0 (обычный пользователь, `Elevation: No`) | • `%APPDATA%\wdskClient\*` (`config.json`, `servers.json`, `speedtest-history.json`, `network-guard-state.json`, `app.log`).<br>• Валидация, мягкая санитизация и миграция конфигов v2.6.x.<br>• Генерация JSON-конфигов для `sing-box`/`xray` (передаются в `wdsk-service` по Named Pipe для валидации и записи).<br>• `NetworkGuard`: чтение и запись `HKCU\...\Internet Settings` (`InternetSetOptionW(75/39/37)`), очистка `HKCU\Environment`, `HKCU\...\Policies\Google\Chrome` (в `takeover`).<br>• Локальный HTTP-сервер PAC (`127.0.0.1:12081/proxy.pac?v=N`, UTF-8 без BOM) и запись `list-general-user.txt` Zapret.<br>• Прямое чтение Clash API `127.0.0.1:<clashPort>` (`/traffic`, `/connections`, `PUT /proxies/...` для zero-downtime hot-swap) с использованием `clash_secret`, полученного от `wdsk-service` по пайпу (0 нагрузки на пайп).<br>• Подписки (`SubscriptionParser`, `SubscriptionScheduler`), `ServerLatencyTester`, `SpeedtestService`, `RuleProbeService`, `TunnelWatchdogService`.<br>• `ProcessWatcher` (`CreateToolhelp32Snapshot`), `GameAutoSwitchController`, `HotkeyManager`.<br>• Запуск пользовательских GUI-приложений (`Happ.exe`, `Antigravity.exe`, `Gemini.exe`, `Claude` MSIX).<br>• 3 окна (`main`, `tray`, `hud`), системный трей, протокол `wdsk-media://`, автозапуск через `HKCU\...\Run`, `tauri-plugin-updater`. |

> **Почему `wdsk-service` владеет `sing-box`/`xray` во всех режимах, а не только в TUN:**
> 1. Исключается дублирование менеджера жизненного цикла ядра в двух процессах.
> 2. Переключение `hybrid` ↔ `tun` (и авто-поднятие точечного TUN при запуске `Telegram.exe` или игры) происходит атомарно внутри одной очереди `CoreManager` без передачи владения портами/файлами.
> 3. Windows **Job Object** гарантирует мгновенную смерть `sing-box.exe`/`xray.exe` при падении службы (0 orphan-процессов).
> 4. При краше/перезапуске UI-процесса туннель продолжает работать без разрыва сети.

---

### 1.2. Полная таблица всех 72 методов `window.wdsk.*` и 17 событий `PushEventMap`

> Примечание: в текущей кодовой базе `src/preload/index.ts` API экспортируется в `window.wdsk` (не `window.api`) и используется ровно в **9 файлах** рендерера (`useAppStore.ts`, `atomicPageWidgets.tsx`, `TrayPopupApp.tsx`, `ExtrasPage.tsx`, `SettingsPage.tsx`, `RoutingPage.tsx`, `GameHudOverlayApp.tsx`, `ambilightEngine.ts`, `SpeedtestPage.tsx`).

#### Методы `window.wdsk.*` (65 `invoke` + 7 `send` = 72 метода)

| # | `window.wdsk.*` | Electron IPC-канал | Целевой слой v3.0 | Реализация в v3.0 |
| :-: | :--- | :--- | :--- | :--- |
| 1 | `config.get()` | `config:get` | Tauri Command (`wdsk-ui`) | Чтение `AppConfig` из `AppState` (`ConfigStore`) |
| 2 | `config.patch(partial)` | `config:patch` | Tauri Command (`wdsk-ui`) + Pipe (опц.) | Валидация/мерж, синк хоткеев/gameRules; при `guardMode=takeover` → Pipe `SyncChromePolicies` |
| 3 | `config.exportToFile()` | `config:export` | Tauri Command (`wdsk-ui`) | `tauri-plugin-dialog` save + запись JSON |
| 4 | `config.importFromFile()` | `config:import` | Tauri Command (`wdsk-ui`) | `tauri-plugin-dialog` open + строгий парсинг + миграция |
| 5 | `config.exportTheme()` | `config:exportTheme` | Tauri Command (`wdsk-ui`) | `sanitize_theme_for_export` + dialog save |
| 6 | `config.importTheme()` | `config:importTheme` | Tauri Command (`wdsk-ui`) | Dialog open + `validate_and_merge_theme_preset` |
| 7 | `config.pickMediaFile(kind)` | `config:pickMedia` | Tauri Command (`wdsk-ui`) | `tauri-plugin-dialog` open с фильтрами `wallpaper`/`svg`/`exe` |
| 8 | `config.setAutoStart(enabled)` | `config:setAutoStart` | Tauri Command (`wdsk-ui`) | `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\wdskClient` (`"<exe>" --minimized`) |
| 9 | `config.openDataDir()` | `config:openDataDir` | Tauri Command (`wdsk-ui`) | `tauri-plugin-opener` (`open_path` для `%APPDATA%\wdskClient`) |
| 10 | `core.connect()` | `core:connect` | Tauri Command → Pipe `CoreStart` | Тихий `ProcessWatcher::sync_now` → `mark_user_connected` → Pipe `CoreStart` → PAC + WinINet |
| 11 | `core.disconnect()` | `core:disconnect` | Tauri Command → Pipe `CoreStop` | `watchdog.bump_epoch` → `telemetry.stop` → Pipe `CoreStop` → WinINet restore |
| 12 | `core.setMode(mode)` | `core:setMode` | Tauri Command → Pipe (если connected) | Патч `mode` (`core`/`happ-bridge`) + рестарт ядра при активном подключении |
| 13 | `core.setRoutingMode(mode)` | `core:setRoutingMode` | Tauri Command → Pipe (если connected) | Патч `routingMode`/`tunEnabled` + `CoreStart` или `NetworkGuard::enforce_once` |
| 14 | `core.selectServer(id, role)` | `core:selectServer` | Tauri Command (+ Clash API / Pipe) | Патч сервера; при `connected` — zero-downtime `PUT /proxies/...` в Clash API (fallback: Pipe `CoreStart`) |
| 15 | `core.getStatus()` | `core:getStatus` | Tauri Command (`wdsk-ui`) | Кешированный `CoreStatus` от `wdsk-service` + TCP-пинг `happSocksPort` |
| 16 | `core.launchHappMinimized()` | `core:launchHapp` | Tauri Command (`wdsk-ui`) | WinAPI `ShellExecuteExW` (`SW_SHOWMINNOACTIVE`) + ожидание порта `happSocksPort` |
| 17 | `servers.list()` | `servers:list` | Tauri Command (`wdsk-ui`) | Чтение `servers` из `ConfigStore` |
| 18 | `servers.addSubscription(url, name)` | `servers:addSub` | Tauri Command (`wdsk-ui`) | `reqwest` (direct + proxy fallback через `mixedPort`), `SubscriptionParser` |
| 19 | `servers.upsertJsonServer(payload)` | `servers:upsertJson` | Tauri Command (`wdsk-ui`) | Парсинг Xray/sing-box JSON + каноническая дедупликация |
| 20 | `servers.deleteServer(id)` | `servers:deleteServer` | Tauri Command (`wdsk-ui`) | Удаление ноды, чистка `serverGroups` и fallback `activeMainServerId`/`defaultGameServerId` |
| 21 | `servers.removeSubscription(id)` | `servers:removeSub` | Tauri Command (`wdsk-ui`) | Удаление подписки и всех её серверов |
| 22 | `servers.refreshSubscriptions(id)` | `servers:refreshSubs` | Tauri Command (`wdsk-ui`) | Обновление подписок + `reconcile_config_after_server_refresh` |
| 23 | `servers.autoTestAll()` | `servers:autoTestAll` | Tauri Command (`wdsk-ui`) | Параллельный `tokio` пул TCP/TLS-проб + события `server:testProgress` |
| 24 | `servers.cancelAutoTest()` | `servers:cancelAutoTest` | Tauri Command (`wdsk-ui`) | `CancellationToken::cancel()` |
| 25 | `routing.upsertDomainRule(rule)` | `routing:upsertDomain` | Tauri Command (+ Pipe при connected) | Обновление правил → регенерация PAC + `list-general-user.txt` → reload/guard |
| 26 | `routing.deleteDomainRule(id)` | `routing:deleteDomain` | Tauri Command (+ Pipe при connected) | Аналогично `upsertDomainRule` |
| 27 | `routing.upsertAppRule(rule)` | `routing:upsertApp` | Tauri Command → Pipe `CoreStart` + `ResetTcp` | Нормализация `.exe`, `ProcessWatcher::sync_now`, рестарт TUN + сброс TCP сокетов |
| 28 | `routing.deleteAppRule(id)` | `routing:deleteApp` | Tauri Command (+ Pipe при connected) | Удаление правила + `sync_now` + reload ядра |
| 29 | `routing.forceSyncAll()` | `routing:forceSync` | Tauri Command (+ Pipe при connected) | Принудительный bump PAC + Zapret list + `NetworkGuard::enforce_once(true)` + reload |
| 30 | `routing.getLiveConnections()` | `routing:getLiveConnections` | Tauri Command (`wdsk-ui`) | `GET http://127.0.0.1:<clashPort>/connections` с `Bearer <clash_secret>` |
| 31 | `routing.probeDomain(payload)` | `routing:probeDomain` | Tauri Command (`wdsk-ui`) | HTTP/HTTPS проба через `mixedPort` или direct |
| 32 | `routing.probeApp(payload)` | `routing:probeApp` | Tauri Command (`wdsk-ui`) | Проверка процесса + `GetExtendedTcpTable` (поиск dead loopback `SynSent`) |
| 33 | `speedtest.runFull(options)` | `speedtest:run` | Tauri Command (`wdsk-ui`) | `reqwest` (4 DL / 3 UL потока) + `tokio::net::UdpSocket` (SOCKS5 RFC1928) |
| 34 | `speedtest.cancel()` | `speedtest:cancel` | Tauri Command (`wdsk-ui`) | `CancellationToken::cancel()` |
| 35 | `speedtest.getHistory()` | `speedtest:history` | Tauri Command (`wdsk-ui`) | Чтение `speedtest-history.json` |
| 36 | `speedtest.clearHistory()` | `speedtest:clearHistory` | Tauri Command (`wdsk-ui`) | Очистка истории |
| 37 | `extras.checkZapretHealth()` | `extras:zapretHealth` | Tauri Command (`wdsk-ui`) | Прямые HTTPS/TLS/UDP пробы (`youtube`, `discord.media`, `1.1.1.1:53`, `code.ml.ai`) |
| 38 | `extras.getZapretServiceStatus()` | `extras:zapretServiceStatus` | Tauri Command → Pipe `ZapretQueryStatus` | SCM `QueryServiceStatusEx` + `QueryServiceConfigW` в `wdsk-service` |
| 39 | `extras.toggleZapretService()` | `extras:zapretToggleService` | Tauri Command → Pipe `ZapretToggleService` | SCM `StartServiceW` / `ControlService(STOP)` в `wdsk-service` |
| 40 | `extras.detectOrPickZapretDir(mode)` | `extras:zapretDir` | Tauri Command (`wdsk-ui`) + Pipe (для `auto`) | `auto`: из `ZapretQueryStatus.detected_root_dir` + скан дисков; `pick`: `tauri-plugin-dialog` |
| 41 | `extras.runZapretDoctor(applyBest)` | `extras:zapretDoctor` | Tauri Command ↔ Pipe `ZapretTestStrategy` / `ZapretApplyStrategy` | Оркестрация и сетевые пробы в `wdsk-ui`; остановка службы, парсинг `general*.bat`, запуск временного `winws.exe` в `JobObject` и `ChangeServiceConfigW` — в `wdsk-service` |
| 42 | `extras.cancelZapretDoctor()` | `extras:zapretCancel` | Tauri Command → Pipe `ZapretCancelTest` | Отмена прогона и мгновенный kill временного `JobObject` |
| 43 | `extras.rollbackZapret()` | `extras:zapretRollback` | Tauri Command → Pipe `ZapretRollback` | Восстановление `list-general-user.txt` + `ChangeServiceConfigW` из бэкапа |
| 44 | `extras.enforceWinGuardNow()` | `extras:guardNow` | Tauri Command (`wdsk-ui`) + Pipe (в `takeover`) | User-space `NetworkGuard::enforce_once` + (при `takeover`) Pipe `SyncChromePolicies` |
| 45 | `extras.panicResetNetwork()` | `extras:panicResetNetwork` | Tauri Command → Pipe `PanicReset` + WinINet | Pipe `PanicReset` (убить ядра, `DnsFlushResolverCache`, рестарт Zapret) + user-space WinINet `resetToDirect` + `HKCU\Environment` |
| 46 | `extras.launchAiApp(profileId)` | `extras:launchAi` | Tauri Command (`wdsk-ui`) | `antigravity`/`gemini`: `std::process::Command`; `claude`: WinRT `PackageManager` + точечный fallback |
| 47 | `hotkeys.getStatus()` | `hotkeys:getStatus` | Tauri Command (`wdsk-ui`) | Статус `tauri-plugin-global-shortcut` |
| 48 | `hotkeys.setRecordingPaused(p)` | `hotkeys:setRecordingPaused` | Tauri Command (`wdsk-ui`) | Временная отмена/перерегистрация хоткеев |
| 49 | `hotkeys.resetDefaults()` | `hotkeys:resetDefaults` | Tauri Command (`wdsk-ui`) | Сброс на `DEFAULT_HOTKEYS_CONFIG` + `sync` |
| 50 | `diagnostics.getReport()` | `diagnostics:getReport` | Tauri Command (`wdsk-ui`) | Последний `StartupDiagnosticsReport` |
| 51 | `diagnostics.runCheck()` | `diagnostics:runCheck` | Tauri Command → Pipe `DiagnosticsProbe` | Проверка 5 бинарников + статус подключения к `wdsk-service` (`serviceAvailable` / `isAdmin`) + конфликтующие DPI-процессы |
| 52 | `diagnostics.openBinDir()` | `diagnostics:openBinDir` | Tauri Command (`wdsk-ui`) | `tauri-plugin-opener` (`<install_dir>\bin`) |
| 53 | `diagnostics.openLogs()` | `diagnostics:openLogs` | Tauri Command (`wdsk-ui`) | `tauri-plugin-opener` (`reveal_item_in_dir` для `app.log`) |
| 54 | `window.minimize()` | `window:minimize` (send) | Tauri Command (`wdsk-ui`) | `main_window.minimize()` |
| 55 | `window.toggleMaximize()` | `window:toggleMaximize` (send) | Tauri Command (`wdsk-ui`) | `is_maximized()` → `unmaximize()` / `maximize()` |
| 56 | `window.closeToTray()` | `window:closeToTray` (send) | Tauri Command (`wdsk-ui`) | Скрытие + таймер `3.5s` на `destroy()` (или `quit()` если `minimizeToTrayOnClose === false`) |
| 57 | `window.quit()` | `window:quit` (send) | Tauri Command (`wdsk-ui`) | Graceful shutdown (Pipe `CoreStop` + WinINet restore + `flush_sync`) → `app.exit(0)` |
| 58 | `tray.hide()` | `tray:hide` (send) | Tauri Command (`wdsk-ui`) | `TrayWindowManager::hide()` + таймер reap `35s` |
| 59 | `tray.resize(height)` | `tray:resize` (send) | Tauri Command (`wdsk-ui`) | Пересчёт координат от якоря панели задач + `SetWindowPos` |
| 60 | `tray.openTab(tab)` | `tray:openTab` | Tauri Command (`wdsk-ui`) | Скрыть `tray`, создать/показать `main`, сохранить `pending_tab` / emit `ui:navigate` |
| 61 | `tray.importClipboard()` | `tray:importClipboard` | Tauri Command (`wdsk-ui`) | `tauri-plugin-clipboard-manager` + `ClipboardImporter` |
| 62 | `tray.copyText(text)` | `tray:copyText` (send) | Tauri Command (`wdsk-ui`) | `tauri-plugin-clipboard-manager` write |
| 63 | `tray.getLastTelemetry()` | `tray:getLastTelemetry` | Tauri Command (`wdsk-ui`) | Последний `{ tick, ip }` из `TelemetryService` |
| 64 | `hud.test(kind)` | `hud:test` | Tauri Command (`wdsk-ui`) | Формирование тестового `GameHudPayload` + `GameHudManager::show()` |
| 65 | `hud.ready()` | `hud:ready` (send) | Tauri Command (`wdsk-ui`) | `GameHudManager::mark_ready()` → доставка отложенного `hud:show` |
| 66 | `theme.syncLiveAccent(hex, rgb)` | `theme:syncLiveAccent` (send) | Tauri Command (`wdsk-ui`) | Обновление `last_live_accent` в RAM + debounce-запись `8s` (если `delta >= 24`) |
| 67 | `updater.getState()` | `updater:getState` | Tauri Command (`wdsk-ui`) | Текущий `UpdateState` |
| 68 | `updater.check(manual)` | `updater:check` | Tauri Command (`wdsk-ui`) | Проверка `latest.json` через `tauri-plugin-updater` (+ fallback через `mixedPort`) |
| 69 | `updater.downloadAndInstall()` | `updater:downloadAndInstall` | Tauri Command (`wdsk-ui`) | Скачивание + верификация Ed25519 → Pipe `CoreStop` → WinINet restore → NSIS install |
| 70 | `updater.cancel()` | `updater:cancel` | Tauri Command (`wdsk-ui`) | Отмена загрузки обновления |
| 71 | `updater.openReleasePage()` | `updater:openReleasePage` | Tauri Command (`wdsk-ui`) | `tauri-plugin-opener` (allowlist `github.com/wdskaa/wdskClient/releases`) |
| 72 | `updater.openRepoPage()` | `updater:openRepoPage` | Tauri Command (`wdsk-ui`) | `tauri-plugin-opener` (`GITHUB_REPO_URL`) |

#### Все 17 событий `PushEventMap` (Tauri `app.emit_to(...)`)

| # | Канал | Целевые окна | Примечания по оптимизации |
| :-: | :--- | :--- | :--- |
| 1 | `core:state` | `main`, `tray` | Обновляется из `ServicePushEvent::CoreState` (Named Pipe) |
| 2 | `telemetry:tick` | `main`, `tray` | Отправляется **только если окно существует и видимо** (0 сериализации в фоне) |
| 3 | `telemetry:ip` | `main`, `tray` | Кешируется в `AppState` для мгновенной гидратации при открытии `main` |
| 4 | `config:updated` | `main`, `tray` | Не отправляется инициатору патча, если это `main` (как в v2.6.2) |
| 5 | `servers:updated` | `main`, `tray` | Полный список `ServerNode[]` |
| 6 | `ui:navigate` | `main` | При пересоздании `main` из трея передаётся через query/initial state |
| 7 | `window:visibility` | `main` | Пауза видео-обоев / Live Ambilight при сворачивании |
| 8 | `app:notice` | `main` | Параллельно пишется в `AppLogger` |
| 9 | `diagnostics:updated` | `main` | После стартового чека или ручного `runCheck` |
| 10 | `server:testProgress` | `main` | Прогресс пинга серверов |
| 11 | `speedtest:progress` | `main` | Прогресс DL/UL/UDP замера |
| 12 | `zapret:doctorLog` | `main` | Стриминг лога подбора стратегий |
| 13 | `process:gameDetected` | `main` | Индикатор активной игры |
| 14 | `updater:state` | `main` | Статус и прогресс обновления |
| 15 | `tray:opened` | `tray` | Сброс вида попапа при открытии/скрытии |
| 16 | `hud:show` | `hud` | Показ оверлейной плашки |
| 17 | `hud:hide` | `hud` | Старт exit-анимации (`340ms`) перед скрытием |

---

### 1.3. Полная замена вызовов PowerShell / CLI на нативный WinAPI в Rust

Используемые крейты: `windows = "0.58"` (официальный Microsoft Win32/WinRT bindings), `windows-service = "0.7"`, `winreg = "0.52"`.

| Текущий вызов в v2.6.2 (файл:строка) | Что делает | Нативная замена в Rust (v3.0) | Слой |
| :--- | :--- | :--- | :--- |
| `WinHelperBridge.ts:33-192`<br>PS `Add-Type` + `InternetSetOptionW(75/39/37)` + fallback в реестр | Применяет WinINet proxy/PAC + `DefaultConnectionSettings` + `WM_SETTINGCHANGE` | `windows::Win32::Networking::WinInet::{InternetSetOptionW, INTERNET_PER_CONNECTION_OPTION_LISTW, INTERNET_PER_CONNECTION_OPTIONW}` + `SendMessageTimeoutW(HWND_BROADCAST, WM_SETTINGCHANGE)` + чистка ключей через `winreg::RegKey(HKEY_CURRENT_USER)`. Время выполнения: **< 1 мс** (вместо 400–900 мс на PS + `csc.exe`). | `wdsk-ui` |
| `WinHelperBridge.ts:199-261`<br>PS `Get-ItemProperty HKCU:\...\Internet Settings` | Читает `ProxyEnable`, `ProxyServer`, `ProxyOverride`, `AutoConfigURL`, `DefaultConnectionSettings[8] & 0x04` | `winreg::RegKey::predef(HKEY_CURRENT_USER)` (`open_subkey`, `get_value`, `get_raw_value`). | `wdsk-ui` |
| `WinHelperBridge.ts:263-284`<br>PS `Add-Type` `InternetSetOption(39/37)` | Flush WinINet + broadcast `Environment` | `InternetSetOptionW(None, INTERNET_OPTION_SETTINGS_CHANGED / REFRESH)` + `SendMessageTimeoutW`. | `wdsk-ui` |
| `WinHelperBridge.ts:286-302`<br>`tasklist.exe /FO CSV /NH` | Список имён процессов для `ProcessWatcher` каждые 3.5с | `CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0)` + `Process32FirstW` / `Process32NextW`. Время: **< 0.5 мс**, 0 спавнов. | `wdsk-ui` |
| `WinHelperBridge.ts:308-338`<br>PS `Get-Process` + `Get-NetTCPConnection` | Поиск зависших `SynSent` соединений на `127.0.0.1`/`::1` | `GetExtendedTcpTable` (`AF_INET` и `AF_INET6`, `TCP_TABLE_OWNER_PID_CONNECTIONS`) → фильтр `MIB_TCP_STATE_SYN_SENT`. | `wdsk-ui` |
| `WinHelperBridge.ts:346-484`<br>PS `Clear-DnsClientCache` + `Add-Type` `GetExtendedTcpTable` + `SetTcpEntry` | Сброс внешних TCP-сокетов для горячего подхвата в TUN | `Win32::NetworkManagement::IpHelper::{GetExtendedTcpTable, SetTcpEntry}` + динамический вызов `dnsapi.dll!DnsFlushResolverCache()` через `LoadLibraryW`/`GetProcAddress`. | `wdsk-service` |
| `WinHelperBridge.ts:486-516`<br>`schtasks.exe /Create /RL HIGHEST` / `/Delete` | Автозапуск повышенного Electron-приложения | **Упразднено** (UI больше не требует admin). Заменяется на `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` (`wdskClient = "\"<exe>\" --minimized"`). | `wdsk-ui` |
| `NetworkGuardService.ts:343-399`<br>PS `Get-CimInstance` (`proxy-guard.ps1`) + `HKCU:\Environment` + `HKLM/HKCU Chrome Policy` | Убийство legacy `proxy-guard.ps1`, очистка `HTTP_PROXY` и др., синк Chrome Policies | `HKCU\Environment` и `HKCU\...\Chrome` → `winreg` в `wdsk-ui`; поиск `proxy-guard.ps1` → `CreateToolhelp32Snapshot` + `NtQueryInformationProcess(ProcessBasicInformation)` чтение PEB `CommandLine`; `HKLM\...\Chrome` → `winreg(HKEY_LOCAL_MACHINE)` в `wdsk-service` по Pipe RPC `SyncChromePolicies`. | `wdsk-ui` + `wdsk-service` |
| `SingBoxManager.ts:147-163`<br>PS `Get-PnpDevice SWD\WINTUN\*` + `pnputil.exe /remove-device` | Удаление ghost-адаптеров Wintun (`Status = Unknown`) | `SetupDiGetClassDevsW(&GUID_DEVCLASS_NET, None, None, DIGCF_ALLCLASSES)` + `SetupDiGetDeviceInstanceIdW` (префикс `SWD\WINTUN\`) + `CM_Get_DevNode_Status` (отсутствие `DN_STARTED` / не-present) + `SetupDiCallClassInstaller(DIF_REMOVE)`. | `wdsk-service` |
| `SingBoxManager.ts:216-248` и `PanicResetService.ts:34-58`<br>PS `Get-CimInstance Win32_Process` + `Stop-Process` | Убийство orphan/зависших `sing-box.exe` / `xray.exe` | **Превентивно:** Windows **Job Object** (`CreateJobObjectW`, `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, `AssignProcessToJobObject`). **Для PanicReset:** `CreateToolhelp32Snapshot` + `QueryFullProcessImageNameW` + `TerminateProcess`. | `wdsk-service` |
| `PanicResetService.ts:74`<br>`ipconfig.exe /flushdns` | Сброс DNS-кэша Windows | `dnsapi.dll!DnsFlushResolverCache()`. | `wdsk-service` |
| `ZapretDoctorService.ts:73,86,116,120,320,347,350,361,365,367` и `PanicResetService.ts:86,94`<br>`sc.exe`, `reg.exe`, `taskkill.exe` | Статус, старт/стоп, чтение/изменение `ImagePath` службы `zapret`, убийство `winws.exe` | `Win32::System::Services::{OpenSCManagerW, OpenServiceW, QueryServiceStatusEx, QueryServiceConfigW, ChangeServiceConfigW, StartServiceW, ControlService}` + отдельный `JobObject` для временного `winws.exe`. | `wdsk-service` |
| `StartupDiagnosticsService.ts:148-159`<br>PS `IsInRole(Administrator)` + `Get-CimInstance` (`goodbyedpi.exe`/`winws.exe`) | Проверка прав и поиск конфликтующих DPI-утилит | Проверка доступности `wdsk-service` (`Pipe::Ping` вместо `IsInRole`) + `CreateToolhelp32Snapshot` + `QueryFullProcessImageNameW` внутри `wdsk-service` (`DiagnosticsProbe`). | `wdsk-service` |
| `HappBridgeManager.ts:37-50`<br>PS `Start-Process -WindowStyle Minimized` | Свёрнутый запуск `Happ.exe` | `Win32::UI::Shell::ShellExecuteExW` с `nShow = SW_SHOWMINNOACTIVE (7)` и `SEE_MASK_NOASYNC`. | `wdsk-ui` |
| `AiLauncherService.ts:20-36`<br>PS `Get-AppxPackage *Claude*` + `Invoke-CommandInDesktopPackage` | Запуск Claude Desktop (MSIX) с `--proxy-server` | Win32 (`Antigravity`, `Gemini`): `std::process::Command` с `env`. Claude MSIX: поиск пакета через WinRT `Windows::Management::Deployment::PackageManager` (без PS); запуск с инъекцией аргументов в AppContainer MSIX — либо через Per-App TUN (`claude.exe`, рекомендуемый путь без хаков), либо единственный точечный fallback `Invoke-CommandInDesktopPackage`. | `wdsk-ui` |
| `AppUpdaterService.ts:630-678`<br>PS `apply-update.ps1` | Ожидание выхода и тихая установка NSIS | **Упразднено** → встроенный `tauri-plugin-updater` (Ed25519) + нативные хуки NSIS. | `wdsk-ui` |

---

## 2. Структура Cargo Workspace, репозитория и адаптера фронтенда

### 2.1. Раскладка репозитория

```text
wdskClient/
├── Cargo.toml                          # [workspace] members = ["crates/wdsk-protocol", "crates/wdsk-service", "src-tauri"]
├── package.json                        # React 19 + Vite 6 + Tailwind v4 + @tauri-apps/api + @tauri-apps/cli
├── docs/
│   └── V3_ARCHITECTURE.md              # Этот документ
├── resources/
│   ├── bin/                            # sing-box.exe, xray.exe, wintun.dll, geoip.dat, geosite.dat
│   └── icons/                          # app.ico, tray-idle.png, tray-active.png, tray-bridge.png
│
├── crates/
│   ├── wdsk-protocol/                  # Общий контракт Named Pipe (без зависимостей от Tauri/WinAPI)
│   │   ├── Cargo.toml
│   │   └── src/
│   │       ├── lib.rs
│   │       ├── framing.rs              # [u32 LE len][UTF-8 JSON], MAX_FRAME_SIZE = 2 MiB, async read/write
│   │       ├── rpc.rs                  # PipeEnvelope (Hello/Welcome/Request/Response/Event), RpcMethod, RpcError
│   │       ├── dto.rs                  # CoreStatusDto, CoreStartSpec, ZapretStatusDto, PanicReportDto, DpiConflictDto
│   │       └── validation.rs           # Общие валидаторы (service_name, process_name, ports, non-traversal)
│   │
│   └── wdsk-service/                   # Привилегированная Windows Service (Session 0, NT AUTHORITY\SYSTEM)
│       ├── Cargo.toml
│       ├── build.rs                    # winres (PE version info, иконка, company/description против ложных AV)
│       └── src/
│           ├── main.rs                 # Точка входа SCM (windows-service) + флаг --console для локальной отладки
│           ├── service.rs              # ServiceStatusHandle, обработчик STOP/SHUTDOWN, graceful teardown
│           ├── pipe_server.rs          # Named Pipe listener, SDDL ACL, verify_pipe_client(), dispatch RPC
│           ├── job.rs                  # RAII обёртка над Windows Job Object (KILL_ON_JOB_CLOSE)
│           ├── core_manager.rs         # Жизненный цикл sing-box.exe & xray.exe, 3-step readiness, TUN fallback
│           ├── wintun_cleanup.rs       # SetupAPI удаление ghost SWD\WINTUN\* адаптеров
│           ├── tcp_reset.rs            # GetExtendedTcpTable + SetTcpEntry(DELETE_TCB) + DnsFlushResolverCache
│           ├── zapret_scm.rs           # SCM query/start/stop/config, безопасный парсер general*.bat, тестовый winws JobObject
│           ├── chrome_policy.rs        # HKLM\SOFTWARE\Policies\Google\Chrome (только для takeover)
│           └── diagnostics.rs          # Поиск конфликтующих goodbyedpi.exe / чужих winws.exe
│
├── src-tauri/                          # Оболочка Tauri v2 (Interactive User Session, Elevation: No)
│   ├── Cargo.toml
│   ├── build.rs                        # tauri_build::build()
│   ├── tauri.conf.json                 # bundle.windows.nsis, plugins.updater (Ed25519 pubkey), CSP, externalBin/resources
│   ├── capabilities/
│   │   ├── main.json                   # Полные права для главного окна
│   │   ├── tray.json                   # Минимальные права для #tray
│   │   └── hud.json                    # Только hud_ready + event listen для #hud
│   ├── nsis/
│   │   └── hooks.nsh                   # PREINSTALL / POSTINSTALL / PREUNINSTALL (служба + миграция с Electron v2.6.x)
│   └── src/
│       ├── main.rs / lib.rs            # Инициализация Tauri Builder, single-instance, tray, protocol, setup()
│       ├── state.rs                    # AppState (RwLock/Mutex, ConfigStore, PipeClient, WindowManagers, Telemetry)
│       ├── pipe_client.rs              # Клиент Named Pipe с авто-reconnect (250ms..5s), мультиплексированием ID и push-событиями
│       ├── protocol_media.rs           # Кастомный протокол wdsk-media с HTTP Range (206) и SVG sandbox
│       ├── config/
│       │   ├── store.rs                # %APPDATA%\wdskClient, atomicWrite, 80ms debounce, flush_sync
│       │   ├── sanitizer.rs            # Мягкая per-field валидация + очистка __proto__/constructor/prototype + миграции v2.6.x
│       │   └── theme_preset.rs         # Экспорт/импорт тем и раскладок без ключей
│       ├── core/
│       │   ├── singbox_config_gen.rs   # Генерация runtime-singbox.json (dual-outbound, TUN, DNS, direct_zapret)
│       │   ├── subscription.rs         # Парсинг подписок (VLESS/VMess/Trojan/SS/Hysteria2/Xray JSON) + scheduler
│       │   └── happ_bridge.rs          # TCP-пинг + ShellExecuteExW(SW_SHOWMINNOACTIVE)
│       ├── network/
│       │   ├── wininet.rs              # Нативный InternetSetOptionW(75/39/37) + winreg HKCU
│       │   ├── guard.rs                # Fail-closed NetworkGuardService (отказ при ошибке записи state)
│       │   ├── routing_sync.rs         # Встроенный HTTP PAC-сервер (127.0.0.1:12081) + COMPANION_DOMAINS + Zapret userList
│       │   ├── telemetry.rs            # Clash API WS (/traffic) + IP Geo + кеш для гидратации
│       │   ├── watchdog.rs             # TunnelWatchdogService + авто-failover
│       │   ├── speedtest.rs            # Многопоточный DL/UL + UDP RFC1928
│       │   ├── rule_probe.rs           # Probe доменов и приложений (включая dead loopback SynSent)
│       │   └── latency.rs              # Параллельный замер пинга серверов
│       ├── system/
│       │   ├── process_watcher.rs      # CreateToolhelp32Snapshot (3.5s) + syncNow + TUN drift reconcile
│       │   ├── game_autoswitch.rs      # GameAutoSwitchController + hot-swap через Clash API
│       │   ├── hotkeys.rs              # Обёртка над tauri-plugin-global-shortcut
│       │   ├── ai_launcher.rs          # Запуск Antigravity / Gemini / Claude
│       │   ├── autostart.rs            # HKCU\...\Run
│       │   ├── logger.rs               # %APPDATA%\wdskClient\app.log (ротация 512 КБ + редакция секретов)
│       │   └── updater.rs              # Обёртка над tauri-plugin-updater + proxy fallback + pre-install teardown
│       ├── windows/
│       │   ├── main_window.rs          # Destroy-on-tray (3.5s grace), Mutex lifecycle, восстановление bounds/tab
│       │   ├── tray_window.rs          # Lazy create + 35s idle reap + anchor positioning (Win11 overflow)
│       │   └── hud_window.rs           # Lazy create + 20s idle reap + WS_EX_NOACTIVATE/TRANSPARENT + multi-monitor DPI
│       └── commands/                   # Тонкие #[tauri::command] роутеры по доменам (config, core, servers, routing, ...)
│
└── src/
    ├── shared/                         # Существующие TS-типы (config.ts, ipc.ts, routing.ts, server.ts, telemetry.ts)
    └── renderer/                       # Существующий React 19 + Tailwind v4 UI
        ├── api/
        │   ├── tauriBridge.ts          # НОВЫЙ: адаптер WdskApi -> Tauri invoke/listen, монтируется в window.wdsk
        │   └── mediaUrl.ts             # НОВЫЙ: единый helper buildMediaUrl(path) -> http://wdsk-media.localhost/local?path=...
        └── ...                         # Остальные 9 файлов UI работают через window.wdsk с минимальными правками
```

### 2.2. Стратегия адаптера на фронтенде (минимальный дифф в React 19 UI)

Вместо переписывания 138 вызовов `window.wdsk.*` в 9 файлах рендерера используется **Drop-in Bridge** (`src/renderer/api/tauriBridge.ts`), который вызывается до `createRoot(...)` в `src/renderer/main.tsx`:

1. **`window.wdsk` сохраняет 100% типизацию `WdskApi`:**
   - Каждый `invoke`-метод проксируется в `invoke<T>('cmd_name', payload)` из `@tauri-apps/api/core`.
   - Каждый `send`-метод (`window.*`, `tray.hide/resize/copyText`, `hud.ready`, `theme.syncLiveAccent`) вызывает `void invoke('cmd_name', payload).catch(() => {})` (fire-and-forget).
2. **Синхронная отписка для `onEvent`:**
   В Electron `ipcRenderer.on` синхронный, а в Tauri `listen()` возвращает `Promise<UnlistenFn>`. Чтобы `useEffect(() => window.wdsk.onEvent(...), [])` не терял отписки при быстром unmount (в т.ч. в React 19 StrictMode):
   ```ts
   onEvent(channel, cb) {
     let disposed = false
     let unlisten: (() => void) | null = null
     void listen(channel, (ev) => {
       if (!disposed) cb(ev.payload as PushEventMap[typeof channel])
     }).then((fn) => {
       if (disposed) fn()
       else unlisten = fn
     })
     return () => {
       disposed = true
       unlisten?.()
     }
   }
   ```
3. **Унификация `wdsk-media://` URL:**
   В Windows WebView2 кастомная схема `wdsk-media` резолвится по origin `http://wdsk-media.localhost/...` (а не `wdsk-media://local/...`). Вводится единая функция `toMediaUrl(localPath: string)` в `src/renderer/api/mediaUrl.ts`, которая в Tauri возвращает `http://wdsk-media.localhost/local?path=${encodeURIComponent(localPath)}`.

---

## 3. Безопасность и протокол Named Pipe

### 3.1. Параметры пайпа и Framing

- **Имя пайпа:** `\\.\pipe\wdsk-client-service-v1`
- **Флаги создания сервера (`CreateNamedPipeW`):**
  - Первый инстанс: `PIPE_ACCESS_DUPLEX | FILE_FLAG_OVERLAPPED | FILE_FLAG_FIRST_PIPE_INSTANCE` (защита от pipe-squatting — если злоумышленник создал пайп заранее, служба немедленно обнаружит конфликт).
  - Режим: `PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS` (блокирует доступ по SMB с других машин в сети).
  - Максимум инстансов: `4` (1 постоянный UI-клиент + запас на быстрое переподключение и кратковременный диагностический запрос).
  - Буферы ввода/вывода: `65536` байт.
- **Framing:** `[4 байта u32 Little-Endian: длина N][N байт UTF-8 JSON]`.
  - Жёсткий лимит фрейма: `MAX_FRAME_SIZE = 2 * 1024 * 1024` (2 МБ). При превышении соединение немедленно разрывается без аллокации буфера.
  - JSON (а не бинарный bincode) выбран осознанно: трафик по пайпу редкий (только управляющие команды и редкие события состояния; частая телеметрия 1 Гц идёт напрямую в Clash API), зато JSON даёт удобную отладку, `#[serde(deny_unknown_fields)]` и прямую совместимость DTO.

```rust
#[derive(Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum PipeEnvelope {
    Hello { protocol_version: u16, client_version: String },
    Welcome {
        protocol_version: u16,
        service_version: String,
        core_status: CoreStatusDto,
        clash_secret: Option<String>,
    },
    Request { id: u64, method: RpcMethod },
    Response { id: u64, result: Result<RpcValue, RpcError> },
    Event { event: ServicePushEvent },
}
```

### 3.2. ACL (SDDL) и верификация клиента

1. **SDDL на пайпе:**
   ```text
   D:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GRGW;;;IU)
   ```
   - `SY` (`LocalSystem`) и `BA` (`Built-in Administrators`): полный доступ (`GA`).
   - `IU` (`Interactive Users`): чтение и запись (`GRGW`). Сетевые гости, `ANONYMOUS`, `AppContainer` и чужие службы без интерактивной сессии отсекаются ядром Windows на уровне `CreateFileW`.
2. **Верификация клиента ДО чтения первого байта (`verify_pipe_client`):**
   Сразу после `ConnectNamedPipe`:
   - `GetNamedPipeClientProcessId(pipe_handle)` → `client_pid`.
   - `ProcessIdToSessionId(client_pid)` → проверка `session_id != 0` (отсекаем чужие сервисы Session 0).
   - `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, client_pid)` → `QueryFullProcessImageNameW`.
   - **Release-проверка:** канонизированный путь клиента обязан строго совпадать с `<install_dir>\wdskClient.exe` (где `<install_dir>` — директория самого `wdsk-service.exe`, защищённая стандартным ACL `%ProgramFiles%\wdskClient`, куда обычный пользователь не может писать).
   - **Debug-проверка (`#[cfg(debug_assertions)]`):** допускается путь внутри `target\debug\wdsk-client.exe`.
   - При любом несоответствии — `DisconnectNamedPipe` + запись предупреждения в Event Log / лог службы.

### 3.3. Allowlist RPC-команд и защита от LPE (Local Privilege Escalation)

В `wdsk-service` **отсутствуют** команды вида `RunProcess`, `RunPowerShell`, `WriteFile`, `WriteRegistry`. Допустим только закрытый `enum RpcMethod`:
- `Ping`
- `CoreStart(CoreStartSpec)` — служба сама генерирует `clash_secret` (32 байта CSPRNG), проверяет бинарники строго в `<install_dir>\bin\{sing-box.exe, xray.exe}`, пишет конфиги только в `%ProgramData%\wdskClient\runtime\`, валидирует, что в конфиге нет небезопасных путей, и запускает процессы внутри `JobObject`.
- `CoreStop`
- `CoreGetStatus`
- `ResetTcp { process_names: Vec<String>, flush_dns: bool }` — жёсткий фильтр имён (`^[a-zA-Z0-9._-]{1,64}\.exe$`), не трогает `loopback`, RFC1918 и `172.19.0.*`.
- `FlushDns`
- `SyncChromePolicies { mode: ChromePolicyMode }` — пишет строго фиксированные 5 значений (`QuicAllowed`, `ProxyMode`, `ProxyServer`, `ProxyBypassList`, `ProxyPacUrl`) в `HKLM\SOFTWARE\Policies\Google\Chrome` (и только URL вида `http://127.0.0.1:<port>/proxy.pac...` или `127.0.0.1:<port>`).
- `ZapretQueryStatus { service_name }` / `ZapretToggleService { service_name }`
- `ZapretTestStrategy { service_name, strategy_filename, preserve_game_ports }` / `ZapretCancelTest`
- `ZapretApplyStrategy { service_name, strategy_filename, preserve_game_ports }` / `ZapretRollback { service_name }`
- `PanicReset { zapret_service_name }`
- `DiagnosticsProbe { zapret_root_dir }`

**Жёсткая защита `ZapretDoctor` от LPE (т.к. служба работает от `SYSTEM`):**
1. `service_name` валидируется регуляркой `^[a-zA-Z0-9._-]{1,64}$`.
2. Служба **обязана** уже существовать в SCM, и её текущий `BINARY_PATH_NAME` (из `QueryServiceConfigW`) обязан заканчиваться на `winws.exe` (нельзя подменить произвольную системную службу Windows!).
3. Корневая папка Zapret выводится самой службой из текущего `ImagePath` службы `zapret` (клиент передаёт только `strategy_filename` без `/`, `\`, `..`, соответствующий `^general[a-zA-Z0-9 _.-]*\.bat$`).
4. Проверка отсутствия симлинков/junction (`FILE_ATTRIBUTE_REPARSE_POINT`) на `winws.exe` и `.bat`-файле.
5. Парсинг `.bat` выполняется внутри `wdsk-service`: извлекаются **только** аргументы после `winws.exe`, проходящие allowlist флагов (`--wf-*`, `--filter-*`, `--dpi-desync*`, `--hostlist*`, `--ipset*`, `--new`, `--debug`), без шелл-метасимволов; запуск строго через `CreateProcessW(winws_exe, args)` (без `cmd.exe`) в отдельном `JobObject` с жёстким таймаутом.

### 3.4. Таймауты, Reconnect и восстановление после краша

- **Таймауты RPC:** `Ping`/`Status`/`ResetTcp` — `5s`; `CoreStart` (с учётом fallback `mixed -> gvisor` и `wintun` cleanup) — `25s`; `CoreStop`/`PanicReset`/`ZapretApply` — `15s`.
- **Reconnect клиента (`pipe_client.rs`):** экспоненциальный backoff `250ms → 500ms → 1s → 2s → 5s`.
- **Краш UI (`wdskClient.exe`):** `wdsk-service` **не** останавливает активный VPN-туннель. При повторном запуске UI получает в `Welcome` актуальный `CoreStatus` + `clash_secret`, сразу подключает `TelemetryService` к Clash API и отображает «Подключено» без обрыва сети.
- **Краш/убийство службы (`wdsk-service.exe`):**
  1. Ядро Windows немедленно закрывает `JobObject` → `sing-box.exe` и `xray.exe` мгновенно завершаются (0 orphan-процессов).
  2. SCM автоматически перезапускает `wdsk-service` через 3 секунды (настроено через `sc failure` в NSIS).
  3. `wdsk-ui` ловит обрыв пайпа, переводит UI в `reconnecting`, после реконнекта к поднявшейся службе (если VPN был подключён пользователем) автоматически выполняет `CoreStart` или уведомляет пользователя.

---

## 4. Архитектура окон, WebView2, `wdsk-media://` и экономия ОЗУ

### 4.1. Главное окно (`main`): Destroy-on-Tray и бюджет ОЗУ

В Electron 34 скрытое главное окно продолжает держать в памяти ~120–180 МБ (Chromium Renderer + GPU + Network). В Tauri v2 реализуется **полное уничтожение WebView2 при сворачивании в трей**:

- **При `closeToTray` / клике по крестику (если `minimizeToTrayOnClose !== false`):**
  1. Окно мгновенно скрывается (`window.hide()`), рендерер получает `window:visibility: { hidden: true }` (останавливает видео-обои и Live Ambilight).
  2. Запускается grace-таймер **`3.5 сек`** (защита от случайного двойного клика по трею).
  3. Если за 3.5 сек окно не открыли обратно: сохраняются текущие `bounds` (x, y, width, height, maximized) и активная вкладка `activeTab` в Rust `AppState`, после чего вызывается **`window.destroy()`**.
  4. Все процессы `msedgewebview2.exe` завершаются операционной системой. В памяти остаются только:
     - `wdskClient.exe` (Rust + Tokio + PAC-сервер + трей): **~15–25 МБ**;
     - `wdsk-service.exe` (Rust SCM): **~6–10 МБ**;
     - `sing-box.exe` (если VPN включён): **~20–30 МБ**.
     - **Итого в трее:** ~22–35 МБ (VPN выкл) / ~45–60 МБ (VPN вкл), **0 процессов WebView2**.
- **При открытии из трея / хоткея `toggleWindow` / `second-instance`:**
  1. Операции `create` / `destroy` сериализуются через `tokio::sync::Mutex<WindowLifecycle>` с ожиданием события `WindowEvent::Destroyed` (исключает гонку при быстром закрытии-открытии).
  2. Окно пересоздаётся за ~120–180 мс (`decorations: false`, `background_color: #070a12`, сохранённые `bounds`).
  3. При монтировании React сразу вызывает `config.get()`, `core.getStatus()`, `servers.list()`, `tray.getLastTelemetry()` — все данные уже лежат в RAM в Rust `AppState`, поэтому UI гидратируется за 1 кадр без дискового I/O.

### 4.2. Окна `#tray` и `#hud` (0 скрытых WebView2 в простое)

- **Общие правила:** оба окна создаются **лениво** (при первом ПКМ по трею / первом показе HUD), имеют `.transparent(true).decorations(false).shadow(false).skip_taskbar(true).background_color(Color(0, 0, 0, 0))` и уничтожаются по idle-таймеру (`35s` для `tray`, `20s` для `hud`) → в простое **0 скрытых WebView2**.
- **`#tray` (`TrayWindowManager`):**
  - Ширина `332px`, динамическая высота от `ResizeObserver` через `tray.resize(height)`.
  - Позиционирование по `GetMonitorInfoW` (workArea) + `GetDpiForMonitor` + `GetCursorPos` (с учётом Windows 11 overflow flyout `^`, когда координаты иконки трея возвращают `0x0`).
  - Автоскрытие по `WindowEvent::Focused(false)` с debounce `280ms` (защита от гонки ПКМ по иконке трея).
- **`#hud` (`GameHudManager`):**
  - После создания окна через `window.hwnd()` применяются Win32-стили:
    ```rust
    GWL_EXSTYLE |= WS_EX_NOACTIVATE | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_TOPMOST
    ```
  - Показ строго через `SetWindowPos(hwnd, HWND_TOPMOST, x, y, w, h, SWP_NOACTIVATE | SWP_SHOWWINDOW)` — окно **никогда** не перехватывает фокус, не сворачивает полноэкранные/borderless игры и не появляется в Alt+Tab.
  - Рендерер шлёт `hud.ready()` после подписки на `hud:show` → Rust доставляет `pending_payload`, выдерживает `durationMs`, шлёт `hud:hide`, ждёт `340ms` exit-анимации, скрывает окно и ставит таймер `20s` на `destroy()`.

### 4.3. Кастомный протокол `wdsk-media` в WebView2 (с поддержкой HTTP `Range` `206`)

На Windows WebView2 Tauri регистрирует кастомную схему `wdsk-media` как `http://wdsk-media.localhost/...`. Используется `register_asynchronous_uri_scheme_protocol("wdsk-media", ...)`:

1. **Валидация пути (защита от path traversal и UNC):**
   - Извлечение query-параметра `path` из URL (`/local?path=...`).
   - Отклонение (`403 Forbidden`), если путь пустой, содержит `\0`, начинается с `\\` или `//` (UNC-путь), или не является абсолютным (`!Path::new(&raw).is_absolute()`).
   - `tokio::fs::canonicalize(&raw)` — резолв всех `..` и симлинков; повторная проверка, что канонический путь не UNC (`\\?\UNC\...`) и является обычным файлом (`metadata.is_file()`).
   - Проверка расширения по строгому allowlist из 15 форматов: `.png`, `.jpg`, `.jpeg`, `.webp`, `.avif`, `.bmp`, `.jfif`, `.gif`, `.mp4`, `.webm`, `.mov`, `.m4v`, `.ogv`, `.ogg`, `.svg`.
2. **Поддержка HTTP `Range` (`206 Partial Content`) для `<video>` MP4/WebM:**
   - WebView2 запрашивает видео-обои с заголовком `Range: bytes=start-end` (часто `bytes=0-`). Без корректного `206` видео в WebView2 не воспроизводится или не зацикливается.
   - Обязательные заголовки ответа: `Accept-Ranges: bytes`, `Content-Type` (по расширению), `Access-Control-Allow-Origin: *` (нужно для `<canvas>` `getImageData` в Live Ambilight), `Cache-Control: no-store`.
   - При наличии `Range`: парсинг `bytes=<start>-<end?>`; ограничение размера одного чанка (например, `2 MiB`, чтобы не загружать в RAM 100-мегабайтный MP4 целиком); `file.seek(SeekFrom::Start(start))` → чтение ровно `chunk_len` байт → ответ `206 Partial Content` с `Content-Range: bytes {start}-{end}/{total_size}` и `Content-Length: {chunk_len}`. При некорректном диапазоне — `416 Range Not Satisfiable` с `Content-Range: bytes */{total_size}`.
   - Без `Range`: для изображений/SVG (с лимитом размера, например 32 МБ) отдаётся `200 OK` целиком.
3. **Изоляция SVG:**
   - Для `.svg` добавляется заголовок `Content-Security-Policy: sandbox; default-src 'none'; style-src 'unsafe-inline'` (как в `v2.6.2`).

### 4.4. Разделение Tauri v2 Capabilities и Production CSP

Каждое окно получает минимально необходимый набор прав в `src-tauri/capabilities/`:

- **`main.json` (`windows: ["main"]`):** все пользовательские команды приложения (`config_*`, `core_*`, `servers_*`, `routing_*`, `speedtest_*`, `extras_*`, `hotkeys_*`, `diagnostics_*`, `window_*`, `hud_test`, `theme_sync_live_accent`, `updater_*`), `core:event:default`, `dialog:allow-open`, `dialog:allow-save`, `opener:allow-open-path`, `opener:allow-reveal-item-in-dir`, `opener:allow-open-url`, `clipboard-manager:allow-write-text`, `clipboard-manager:allow-read-text`.
- **`tray.json` (`windows: ["tray"]`):** только `config_get`, `core_connect`, `core_disconnect`, `core_set_routing_mode`, `core_select_server`, `core_get_status`, `servers_list`, `tray_hide`, `tray_resize`, `tray_open_tab`, `tray_import_clipboard`, `tray_copy_text`, `tray_get_last_telemetry`, `window_quit`, `core:event:allow-listen`.
- **`hud.json` (`windows: ["hud"]`):** **только** `hud_ready` и `core:event:allow-listen`.

**Production CSP в `tauri.conf.json`:**
```text
default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' http://wdsk-media.localhost data: blob:; media-src 'self' http://wdsk-media.localhost data: blob:; font-src 'self' data:; connect-src 'self' http://wdsk-media.localhost data: blob:; frame-src 'none'; object-src 'none'; base-uri 'self'; form-action 'none'
```

---

## 5. Надёжность сети, конфиги, обновления и NSIS-установщик

### 5.1. Конфиги: валидация, мягкая санитизация и миграция с v2.6.x

- **Путь хранения не меняется:** `%APPDATA%\wdskClient\` (`config.json`, `servers.json`, `speedtest-history.json`, `network-guard-state.json`). При обновлении поверх `v2.6.1`/`v2.6.2` пользователь сохраняет все подписки, серверы, правила, темы и раскладки.
- **Конвейер загрузки `ConfigStore::load()`:**
  1. Чтение JSON в `serde_json::Value`; рекурсивная очистка запрещённых ключей (`__proto__`, `constructor`, `prototype`) — полный аналог `FORBIDDEN_OBJECT_KEYS`.
  2. Глубокий мерж поверх `DEFAULT_CONFIG` (`deep_merge_value`).
  3. Выполнение всех исторических миграций из `v2.6.2` (`layoutVersion` → `CURRENT_LAYOUT_VERSION`, `connectButton.customSvgPath` → `customImagePath`, `shape: "custom"` → `"circle"`, `surface.animations` → `theme.animations.enabled`, `onboardingCompleted` для существующих конфигов = `true`).
  4. **Мягкая per-field санитизация (аналог `sanitizeConfigWithSchema`):** если отдельное поле повреждено (например, порт вне `1..=65535`, `uiScale` вне `0.7..=1.5`, битый элемент массива `domainRules`/`appTunRules`/`gameRules`), в `DEFAULT_CONFIG` откатывается **только это поле или битый элемент**, без потери подписок, правил и тем.
  5. Очистка несуществующих локальных медиа-путей (`sanitize_broken_media_paths`).
  6. Атомарная запись через временный файл `<path>.<pid>.<ts>.tmp` + `rename` (с 80ms debounce на `patch` и синхронным `flush_sync()` при выходе).

### 5.2. `NetworkGuard` в user-space (исправление fail-closed `writePersistedState`)

Переносится в `src-tauri/src/network/guard.rs` со всей логикой `coexist`/`takeover`, `previous` (сохранение чужих прокси `Happ`/`Clash`/корпоративных), одноразовой `startup_reconcile` после краша/taskkill и **0 системных вызовов в простое** (`coexist` + VPN выкл).

**Критическое исправление из аудита v2.6.x:**
В Electron-версии `writePersistedState()` молча проглатывал ошибку записи на диск (`catch {}`), после чего всё равно вызывал `applyWinInetProxy(targetSpec)` — в случае переполнения диска или блокировки файла антивирусом WinINet менялся без сохранённого бэкапа.
В Rust `write_persisted_state(&self, state) -> io::Result<()>` становится **строго fail-closed**:
```rust
if let Err(err) = self.write_persisted_state(&next_state) {
    logger.error("guard", format!("Write-Ahead persist failed: {err}; aborting WinINet mutation"));
    return EnforceReport { win_inet_clean: false, env_clean: true, legacy_guard_killed: false };
}
// Вызываем InternetSetOptionW(75) ТОЛЬКО после успешного fsync/rename network-guard-state.json!
```

### 5.3. Автообновление (`tauri-plugin-updater` + Ed25519)

- **Криптографическая проверка:** вместо SHA-256 файла с того же GitHub Release используется асимметричная подпись **Ed25519 (minisign)**:
  - Публичный ключ зашивается в `src-tauri/tauri.conf.json` (`plugins.updater.pubkey`).
  - Приватный ключ (`TAURI_SIGNING_PRIVATE_KEY` + пароль `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`) **никогда** не попадает в репозиторий; хранится только в зашифрованном локальном хранилище разработчика / GitHub Actions Secrets.
  - При сборке релиза `tauri build` автоматически генерирует `<installer>.exe.sig` и манифест `latest.json`, загружаемые в GitHub Releases.
- **Прокси-фоллбэк:** если прямой запрос к `github.com` не проходит, `updater.rs` повторяет проверку/загрузку через локальный `http://127.0.0.1:<mixedPort>` (если VPN подключён).
- **Последовательность установки при наличии SYSTEM-службы:**
  1. `tauri-plugin-updater` скачивает установщик и проверяет Ed25519-подпись (fail-closed).
  2. `wdsk-ui` выполняет graceful teardown: Pipe `CoreStop` → `NetworkGuard` восстанавливает WinINet → `ConfigStore::flush_sync()`.
  3. Запускается per-machine NSIS-установщик (1 штатный запрос UAC **только в момент обновления**, обычная работа приложения остаётся без прав администратора).
  4. NSIS останавливает `wdsk-service`, заменяет бинарники (`wdskClient.exe`, `wdsk-service.exe`, `bin\*`), запускает `wdsk-service` и стартует `wdskClient.exe` с де-элевацией.

### 5.4. Жизненный цикл службы и миграция в NSIS (`src-tauri/nsis/hooks.nsh`)

Установщик собирается в режиме **`installMode: "perMachine"`** (целевая папка `%ProgramFiles%\wdskClient` — обязательна, чтобы обычный пользователь не мог подменить `wdskClient.exe` и обойти верификацию Named Pipe).

| Хук NSIS | Действия |
| :--- | :--- |
| **`NSIS_HOOK_PREINSTALL`** | 1. Мягко/принудительно закрывает запущенный `wdskClient.exe`.<br>2. Если служба `wdsk-service` существует — `sc.exe stop wdsk-service` + цикл ожидания `STOPPED` (до 10с) + страховка на выход `sing-box.exe`/`xray.exe` из папки установки.<br>3. **Миграция с Electron v2.6.x:** если найден `%LOCALAPPDATA%\Programs\wdskClient\Uninstall wdskClient.exe`, запускает тихую деинсталляцию `/S` (папка `%APPDATA%\wdskClient` при этом **не трогается**, т.к. в v2.6.x `deleteAppDataOnUninstall: false`).<br>4. Удаляет устаревшую elevated-задачу планировщика: `schtasks.exe /Delete /TN wdskClientAutoStart /F` (игнорируя ошибку, если её нет). |
| **`NSIS_HOOK_POSTINSTALL`** | 1. Создаёт каталог `%ProgramData%\wdskClient\runtime` и выставляет жёсткий ACL (`icacls ... /inheritance:r /grant:r "SYSTEM:(OI)(CI)F" "Administrators:(OI)(CI)F" "Users:(OI)(CI)RX"`).<br>2. Регистрирует или обновляет службу `wdsk-service` (`binPath= "\"$INSTDIR\wdsk-service.exe\"" start= auto DisplayName= "wdskClient Core Service"`).<br>3. Настраивает автовосстановление SCM: `sc.exe failure wdsk-service reset= 86400 actions= restart/3000/restart/5000/restart/10000`.<br>4. Запускает `sc.exe start wdsk-service`.<br>5. Если пользователь выбрал «Запустить после установки» — запускает `$INSTDIR\wdskClient.exe` **строго с де-элевацией** (`ShellExecAsUser` / `explorer.exe`), чтобы первый запуск UI прошёл от обычного пользователя. |
| **`NSIS_HOOK_PREUNINSTALL`** | 1. Закрывает `wdskClient.exe`.<br>2. `sc.exe stop wdsk-service` + ожидание `STOPPED` → `sc.exe delete wdsk-service`.<br>3. Удаляет `%ProgramData%\wdskClient` и ключ автозапуска `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\wdskClient`.<br>4. Сохраняет `%APPDATA%\wdskClient` (пользовательские конфиги не удаляются). |

---

## 6. Пошаговый план реализации (Этапы 1–4) и риски

### Этап 1 — Cargo Workspace, `wdsk-protocol` и привилегированная служба `wdsk-service`
- **Состав работ:**
  - Инициализация Cargo workspace (`Cargo.toml`), `crates/wdsk-protocol` (framing, DTO, валидаторы).
  - Реализация `crates/wdsk-service`: SCM-обёртка (`--console` для dev), Named Pipe сервер с SDDL и `verify_pipe_client()`, RAII `JobObject`, `CoreManager` (`sing-box` + `xray`, 3-step readiness, `mixed -> gvisor` fallback), `wintun_cleanup`, `tcp_reset`, `zapret_scm` (с анти-LPE), `chrome_policy`, `diagnostics`.
  - Клиент `src-tauri/src/pipe_client.rs` (reconnect + push events).
- **Тесты и критерии приёмки:**
  - `cargo test -p wdsk-protocol -p wdsk-service` (юнит-тесты framing, лимита 2 МБ, валидаторов `service_name`/`.bat`/путей).
  - Интеграционный тест Named Pipe: сторонний `.exe` получает немедленный разрыв соединения; валидный клиент получает `Welcome`.
  - Краш-тест `JobObject`: `taskkill /F /IM wdsk-service.exe` мгновенно завершает дочерний `sing-box.exe` (0 orphan-процессов).

### Этап 2 — User-space ядро в `src-tauri` (без UI-окон)
- **Состав работ:**
  - `ConfigStore` + мягкий санитайзер + миграция реального `config.json` из v2.6.2.
  - `SingBoxConfigGen`, `SubscriptionParser` + `SubscriptionScheduler`, `HappBridgeManager`.
  - Нативный `WinINet` (`InternetSetOptionW`), fail-closed `NetworkGuard`, HTTP PAC-сервер (`127.0.0.1:12081`, UTF-8 без BOM) + `COMPANION_DOMAINS` + `list-general-user.txt`.
  - `TelemetryService` (Clash WS), `TunnelWatchdogService`, `SpeedtestService`, `RuleProbeService`, `ServerLatencyTester`.
  - `ProcessWatcher` (`CreateToolhelp32Snapshot`), `GameAutoSwitchController`, `HotkeyManager`, `AiLauncherService`, `AppLogger`, `autostart` (`HKCU\...\Run`).
- **Тесты и критерии приёмки:**
  - `cargo test -p wdsk-client` — перенос всех ключевых сценариев из 28 текущих Vitest-файлов (парсер подписок, PAC-генерация, `NetworkGuard` fail-closed + `coexist`, `SingBoxConfigGen` `direct_zapret`, `ProcessWatcher` anti-drift, `ConfigStore` per-field recovery).
  - Бенчмарк/проверка: WinINet apply и `ProcessWatcher` выполняются **< 2 мс**, 0 вызовов `powershell.exe` в логах/ProcMon.

### Этап 3 — Окна Tauri v2, `wdsk-media://`, Capabilities и подключение React 19 UI
- **Состав работ:**
  - Реализация `main_window.rs` (destroy-on-tray 3.5с + `Mutex` lifecycle), `tray_window.rs` (lazy + 35с reap + Win11 overflow anchor), `hud_window.rs` (lazy + 20с reap + `WS_EX_NOACTIVATE`/`WS_EX_TRANSPARENT` + multi-monitor DPI).
  - Кастомный протокол `wdsk-media` с HTTP `Range` (`206 Partial Content`) и SVG sandbox.
  - Раздельные `capabilities/{main,tray,hud}.json` и production CSP.
  - `src/renderer/api/tauriBridge.ts` + `src/renderer/api/mediaUrl.ts` и интеграция с React 19 UI.
- **Тесты и критерии приёмки:**
  - `npm run typecheck && npm run test && cargo test --workspace`.
  - Интеграционный тест `wdsk-media`: проверка `206 Partial Content`, `Content-Range`, `416`, блокировка `..\` и UNC `\\server\share`, заголовок `sandbox` CSP на `.svg`.
  - Замер ОЗУ через 5 сек после сворачивания в трей: `0` процессов `msedgewebview2.exe`, суммарно `wdskClient + wdsk-service + sing-box` ≤ **60 МБ**.
  - Визуальная проверка: MP4/WebM видео-обои + Live Ambilight, `#tray` попап, `#hud` поверх borderless игры без потери фокуса, zero-downtime hot-swap.

### Этап 4 — Ed25519 Auto-Updater, NSIS-установщик и миграция с v2.6.2
- **Состав работ:**
  - Подключение `tauri-plugin-updater` (Ed25519), прокси-фоллбэк, генерация `latest.json` в CI/релизном скрипте.
  - Написание `src-tauri/nsis/hooks.nsh` (`PREINSTALL`, `POSTINSTALL`, `PREUNINSTALL`).
  - Сборка `npm run tauri build` и сквозной прогон на чистой системе и поверх установленного Electron `v2.6.2`.
- **Тесты и критерии приёмки:**
  - В Task Manager / Process Explorer: `wdsk-service.exe` — Session 0 (`SYSTEM`), `wdskClient.exe` — Session 1 (`Elevation: No`), WebView2 работает с включённой OS-песочницей.
  - Апгрейд поверх `v2.6.2`: удалён `%LOCALAPPDATA%\Programs\wdskClient` и задача `wdskClientAutoStart`, сохранены все файлы `%APPDATA%\wdskClient`, работают `hybrid` (PAC), `TUN`, `Zapret` и `Game HUD`.
  - Негативный тест апдейтера: подмена `.exe` или `.sig` отклоняется до запуска установщика.

---

### Выявленные риски и узкие места (из анализа реального `src/main`)

1. **Запуск UI с повышенными правами после установки (NSIS Elevation Leak):**
   Per-machine NSIS работает от администратора. Если запустить `wdskClient.exe` напрямую из `POSTINSTALL`, он унаследует elevated-токен (сломается Drag & Drop из обычного Проводника и нарушится модель привилегий). **Решение:** обязательная де-элевация через `ShellExecAsUser` / `explorer.exe`.
2. **Сессионный разрыв `HKCU` и GUI-лаунчеров (Session 0 Isolation):**
   `WinINet`, `HKCU\Environment`, `%APPDATA%\wdskClient`, `Happ.exe`, `Antigravity.exe`, `Claude` MSIX и `Gemini.exe` нельзя переносить в `wdsk-service` — всё это обязано остаться в user-space `wdskClient.exe`.
3. **HTTP `Range` (`206`) в WebView2 для видео-обоев MP4/WebM:**
   Некорректный `Content-Range` или попытка отдать весь MP4 через `200 OK` приводит к зависанию `<video>` или всплеску RAM в WebView2. **Решение:** потоковые чанки до `2 MiB` + обязательный автотест на реальный MP4.
4. **Гонка `window.destroy()` vs быстрый клик по трею / хоткею:**
   В WebView2 уничтожение окна асинхронно; попытка создать новое окно с тем же label `"main"` до завершения `WindowEvent::Destroyed` возвращает ошибку Tauri. **Решение:** `tokio::sync::Mutex` на lifecycle + `oneshot` ожидания `Destroyed` (или отмена таймера 3.5с до вызова `destroy()`).
5. **Claude Desktop (MSIX) без PowerShell:**
   MSIX-пакет запускается внутри AppContainer и не принимает обычные CLI-аргументы через `CreateProcessW`. **Решение:** поиск через WinRT `PackageManager`, а для обхода прокси — рекомендовать Per-App TUN (`claude.exe`), оставив `Invoke-CommandInDesktopPackage` только как редкий явный fallback по кнопке пользователя.
6. **Ложные срабатывания Windows Defender на неподписанный `wdsk-service.exe`:**
   Системная служба, управляющая сетью и процессами без EV-сертификата, может привлекать внимание эвристики Defender. **Решение:** корректные PE-метаданные через `winres`, отсутствие упаковщиков (UPX), прозрачная сборка с `SHA256` и диагностика в `StartupDiagnostics`.
7. **Блокировка `wdsk-service.exe` или `wintun.dll` во время обновления:**
   Если при обновлении `sing-box.exe` ещё держит дескриптор `wintun.dll`, NSIS не сможет перезаписать файл. **Решение:** перед запуском NSIS `wdsk-ui` шлёт `CoreStop`, а `PREINSTALL` в NSIS останавливает `wdsk-service` и дожидается статуса `STOPPED` до копирования файлов.
