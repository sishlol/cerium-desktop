!macro customUnInstall
  ; Remove the "Start with Windows" entry when Cerium is uninstalled
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Cerium"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.eightey.cerium"
!macroend

!macro customInstall
  ; Drop the "installed apps" entry left by the other Cerium installer, so only one Cerium is listed
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\{c08a6a71-2b7e-5c21-a7c9-a02d0fb31fc6}"
!macroend
