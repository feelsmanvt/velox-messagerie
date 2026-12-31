; L'application s'appelait VELOX : à la première installation sous le nom Zouplin, l'ancienne copie est
; retirée (sans toucher aux données, rangées sous org.velox.desktop) et le démarrage avec Windows est repris.
!macro NSIS_HOOK_POSTINSTALL
  IfFileExists "$LOCALAPPDATA\VELOX\uninstall.exe" 0 renommage_fin
    ReadRegStr $R0 HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "VELOX"
    StrCmp $R0 "" renommage_retrait
      WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Zouplin" '"$INSTDIR\${MAINBINARYNAME}.exe" --reduit'
    renommage_retrait:
    ExecWait '"$LOCALAPPDATA\VELOX\uninstall.exe" /S _?=$LOCALAPPDATA\VELOX'
    Delete "$LOCALAPPDATA\VELOX\uninstall.exe"
    RMDir "$LOCALAPPDATA\VELOX"
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "VELOX"
  renommage_fin:
!macroend
