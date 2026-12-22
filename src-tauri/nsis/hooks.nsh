; wdskClient v3.0 per-machine NSIS installer hooks
; Target install dir: %ProgramFiles%\wdskClient (installMode = "perMachine")
; Note: Under perMachine, Tauri sets `SetShellVarContext all`, so:
;   - $APPDATA resolves to C:\ProgramData
;   - $LOCALAPPDATA resolves to C:\ProgramData
; Always switch to `SetShellVarContext current` when touching per-user paths, then restore `all`.

!macro _WDSK_STOP_SERVICE
  nsExec::ExecToStack '"$SYSDIR\sc.exe" stop wdsk-service'
  Pop $0
  Pop $1

  ; Wait up to 10 seconds (20 x 500ms) for wdsk-service to reach STOPPED state
  ; so wintun.dll and wdsk-service.exe handles are fully released before file replacement.
  StrCpy $R0 0
  _wdsk_wait_stop_loop:
    IntCmp $R0 20 _wdsk_wait_stop_done _wdsk_wait_stop_check _wdsk_wait_stop_done
  _wdsk_wait_stop_check:
    nsExec::ExecToStack '"$SYSDIR\cmd.exe" /C ""$SYSDIR\sc.exe" query wdsk-service | "$SYSDIR\findstr.exe" /I "STOPPED""'
    Pop $0
    Pop $1
    IntCmp $0 0 _wdsk_wait_stop_done
    ; Also exit loop early if service does not exist (exit code 1060)
    nsExec::ExecToStack '"$SYSDIR\sc.exe" query wdsk-service'
    Pop $2
    Pop $3
    IntCmp $2 1060 _wdsk_wait_stop_done
    Sleep 500
    IntOp $R0 $R0 + 1
    Goto _wdsk_wait_stop_loop
  _wdsk_wait_stop_done:
    ; Fallback if service remained stuck in STOP_PENDING after 10s
    IntCmp $R0 20 0 _wdsk_wait_stop_clean 0
      nsExec::ExecToStack '"$SYSDIR\taskkill.exe" /F /IM wdsk-service.exe'
      Pop $0
      Pop $1
      Sleep 500
  _wdsk_wait_stop_clean:
!macroend

!macro NSIS_HOOK_PREINSTALL
  ; 1. Stop running UI process
  nsExec::ExecToStack '"$SYSDIR\taskkill.exe" /F /IM wdskClient.exe'
  Pop $0
  Pop $1

  ; 2. Stop wdsk-service via SCM and wait until STOPPED (frees wintun.dll)
  !insertmacro _WDSK_STOP_SERVICE

  ; 3. Safety net: ensure no orphaned core binaries hold locks on $INSTDIR\bin\*
  nsExec::ExecToStack '"$SYSDIR\taskkill.exe" /F /IM sing-box.exe'
  Pop $0
  Pop $1
  nsExec::ExecToStack '"$SYSDIR\taskkill.exe" /F /IM xray.exe'
  Pop $0
  Pop $1

  ; 4. Seamless migration from Electron v2.6.x (per-user %LOCALAPPDATA%\Programs\wdskClient)
  ;    Strictly preserves user data in %APPDATA%\wdskClient!
  ;    Also guard against v2.6.x updater passing `/S /D=%LOCALAPPDATA%\Programs\wdskClient`:
  ;    v3.0 MUST always install into per-machine `$PROGRAMFILES64\wdskClient` so `wdsk-service`
  ;    can verify `wdskClient.exe` in a non-user-writable directory.
  SetShellVarContext current
  StrCmp $INSTDIR "$LOCALAPPDATA\Programs\wdskClient" 0 _wdsk_instdir_ok
    StrCpy $INSTDIR "$PROGRAMFILES64\wdskClient"
  _wdsk_instdir_ok:
  IfFileExists "$LOCALAPPDATA\Programs\wdskClient\Uninstall wdskClient.exe" 0 _wdsk_skip_v2_uninst
    ExecWait '"$LOCALAPPDATA\Programs\wdskClient\Uninstall wdskClient.exe" /S'
    Sleep 1500
  _wdsk_skip_v2_uninst:
  IfFileExists "$LOCALAPPDATA\Programs\wdskClient\*.*" 0 _wdsk_skip_v2_rmdir
    RMDir /r "$LOCALAPPDATA\Programs\wdskClient"
  _wdsk_skip_v2_rmdir:
  SetShellVarContext all

  ; 5. Remove legacy elevated Task Scheduler autostart entry from v2.6.x
  nsExec::ExecToStack '"$SYSDIR\schtasks.exe" /Delete /TN "wdskClientAutoStart" /F'
  Pop $0
  Pop $1
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Ensure machine-wide context ($APPDATA == C:\ProgramData)
  SetShellVarContext all

  ; 1. Create protected runtime directory %ProgramData%\wdskClient\runtime
  ;    Strictly SYSTEM + Administrators only (matches RUNTIME_DIR_SDDL in wdsk-service,
  ;    preventing non-admin users from reading clash_secret / VPN keys in runtime-singbox.json).
  ;    Well-known SIDs work identically on Russian/English/any Windows locale:
  ;      *S-1-5-18     = NT AUTHORITY\SYSTEM
  ;      *S-1-5-32-544 = BUILTIN\Administrators
  CreateDirectory "$APPDATA\wdskClient"
  CreateDirectory "$APPDATA\wdskClient\runtime"
  nsExec::ExecToStack '"$SYSDIR\icacls.exe" "$APPDATA\wdskClient" /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F"'
  Pop $0
  Pop $1
  nsExec::ExecToStack '"$SYSDIR\icacls.exe" "$APPDATA\wdskClient\runtime" /inheritance:r /grant:r "*S-1-5-18:(OI)(CI)F" "*S-1-5-32-544:(OI)(CI)F"'
  Pop $0
  Pop $1

  ; 2. Register or update wdsk-service (Session 0, NT AUTHORITY\SYSTEM, delayed-auto)
  nsExec::ExecToStack '"$SYSDIR\sc.exe" query wdsk-service'
  Pop $0
  Pop $1
  IntCmp $0 0 _wdsk_svc_exists _wdsk_svc_create _wdsk_svc_create

  _wdsk_svc_exists:
    nsExec::ExecToStack '"$SYSDIR\sc.exe" config wdsk-service binPath= "\"$INSTDIR\wdsk-service.exe\"" start= delayed-auto DisplayName= "wdskClient Core Service"'
    Pop $0
    Pop $1
    Goto _wdsk_svc_configured

  _wdsk_svc_create:
    nsExec::ExecToStack '"$SYSDIR\sc.exe" create wdsk-service binPath= "\"$INSTDIR\wdsk-service.exe\"" start= delayed-auto DisplayName= "wdskClient Core Service"'
    Pop $0
    Pop $1

  _wdsk_svc_configured:
  nsExec::ExecToStack '"$SYSDIR\sc.exe" description wdsk-service "Privileged core and network service for wdskClient"'
  Pop $0
  Pop $1

  ; 3. Configure SCM crash recovery (restart after 3s, 5s, 10s; reset counter daily)
  nsExec::ExecToStack '"$SYSDIR\sc.exe" failure wdsk-service reset= 86400 actions= restart/3000/restart/5000/restart/10000'
  Pop $0
  Pop $1

  ; 4. Start wdsk-service
  nsExec::ExecToStack '"$SYSDIR\sc.exe" start wdsk-service'
  Pop $0
  Pop $1

  ; 5. During silent upgrade (e.g. from Electron v2.6.x `/S /D=...`), relaunch the new
  ;    per-machine UI via explorer.exe (de-elevated) because v2.6.x's apply-update.ps1
  ;    only checks the old per-user path which was removed in PREINSTALL.
  ;    `tauri-plugin-single-instance` guarantees no duplicate windows if passive updater also launches.
  IfSilent 0 _wdsk_skip_silent_relaunch
    Exec '"$WINDIR\explorer.exe" "$INSTDIR\wdskClient.exe"'
  _wdsk_skip_silent_relaunch:
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; 1. Stop UI process
  nsExec::ExecToStack '"$SYSDIR\taskkill.exe" /F /IM wdskClient.exe'
  Pop $0
  Pop $1

  ; 2. Stop and delete wdsk-service
  !insertmacro _WDSK_STOP_SERVICE
  nsExec::ExecToStack '"$SYSDIR\sc.exe" delete wdsk-service'
  Pop $0
  Pop $1

  ; 3. Safety net for core binaries
  nsExec::ExecToStack '"$SYSDIR\taskkill.exe" /F /IM sing-box.exe'
  Pop $0
  Pop $1
  nsExec::ExecToStack '"$SYSDIR\taskkill.exe" /F /IM xray.exe'
  Pop $0
  Pop $1

  ; 4. Clean %ProgramData%\wdskClient\runtime (machine runtime configs)
  SetShellVarContext all
  RMDir /r "$APPDATA\wdskClient\runtime"
  RMDir "$APPDATA\wdskClient"

  ; 5. Remove HKCU Run autostart entry (strictly preserve user %APPDATA%\wdskClient!)
  SetShellVarContext current
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "wdskClient"
  SetShellVarContext all
!macroend
