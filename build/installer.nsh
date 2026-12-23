!macro customUnInstall
  ; Remove the "Start with Windows" entry when Cerium is uninstalled
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Cerium"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.eightey.cerium"
!macroend
