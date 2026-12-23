; Cerium installer. One click, per-user (no admin), upgrades an existing install in place.
Unicode true
!ifndef VERSION
  !define VERSION "1.0.0"
!endif
!define APP "Cerium"
!define PUBLISHER "Eightey Inc."
!define AUMID "com.eightey.cerium"
!define GUID "{c08a6a71-2b7e-5c21-a7c9-a02d0fb31fc6}"
!define UNKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\${GUID}"

!addplugindir /x86-unicode "${PLUGINS}"
!include MUI2.nsh
!include FileFunc.nsh

Name "${APP}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\${APP}"
RequestExecutionLevel user
SetCompressor /SOLID lzma
BrandingText " "
ShowInstDetails nevershow
ShowUninstDetails nevershow

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${APP}"
VIAddVersionKey "CompanyName" "${PUBLISHER}"
VIAddVersionKey "FileDescription" "${APP} Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Copyright (C) ${PUBLISHER}"

!define MUI_ICON "icon.ico"
!define MUI_UNICON "icon.ico"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  ; Installing over an existing Cerium: reuse its folder so it upgrades in place (one app, not two).
  ReadRegStr $0 HKCU "${UNKEY}" "InstallLocation"
  StrCmp $0 "" +2
    StrCpy $INSTDIR $0
FunctionEnd

Section "Install"
  SetAutoClose true
  SetShellVarContext current
  nsExec::Exec 'taskkill /F /IM "Cerium.exe"'
  Pop $0
  Sleep 1000

  IfFileExists "$INSTDIR\Cerium.exe" 0 +2
    RMDir /r "$INSTDIR"

  SetOutPath "$INSTDIR"
  File /r "../dist/win-unpacked/*"
  WriteUninstaller "$INSTDIR\Uninstall Cerium.exe"

  CreateShortCut "$SMPROGRAMS\${APP}.lnk" "$INSTDIR\Cerium.exe" "" "$INSTDIR\Cerium.exe" 0
  WinShell::SetLnkAUMI "$SMPROGRAMS\${APP}.lnk" "${AUMID}"
  CreateShortCut "$DESKTOP\${APP}.lnk" "$INSTDIR\Cerium.exe" "" "$INSTDIR\Cerium.exe" 0
  WinShell::SetLnkAUMI "$DESKTOP\${APP}.lnk" "${AUMID}"

  ; Shows up in Windows Settings > Apps
  WriteRegStr HKCU "${UNKEY}" "DisplayName" "${APP}"
  WriteRegStr HKCU "${UNKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNKEY}" "Publisher" "${PUBLISHER}"
  WriteRegStr HKCU "${UNKEY}" "DisplayIcon" "$INSTDIR\Cerium.exe,0"
  WriteRegStr HKCU "${UNKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNKEY}" "UninstallString" '"$INSTDIR\Uninstall Cerium.exe"'
  WriteRegStr HKCU "${UNKEY}" "QuietUninstallString" '"$INSTDIR\Uninstall Cerium.exe" /S'
  WriteRegDWORD HKCU "${UNKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNKEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${UNKEY}" "EstimatedSize" "$0"

  ; Launch after install (and after a silent auto-update, when the updater asks for it)
  IfSilent silent notsilent
  notsilent:
    Exec '"$INSTDIR\Cerium.exe"'
    Goto done
  silent:
    ${GetParameters} $R0
    ${GetOptions} $R0 "--force-run" $R1
    IfErrors done
    Exec '"$INSTDIR\Cerium.exe"'
  done:
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  nsExec::Exec 'taskkill /F /IM "Cerium.exe"'
  Pop $0
  Sleep 800
  Delete "$SMPROGRAMS\${APP}.lnk"
  Delete "$DESKTOP\${APP}.lnk"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Cerium"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${AUMID}"
  DeleteRegKey HKCU "${UNKEY}"
  IfFileExists "$INSTDIR\Cerium.exe" 0 +2
    RMDir /r "$INSTDIR"
SectionEnd
