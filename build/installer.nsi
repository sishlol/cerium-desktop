; Cerium installer. One click, per-user (no admin). Removes any earlier Cerium first, then installs.
; Your sign-in and settings live in %APPDATA%\Cerium and are not touched.
Unicode true
!ifndef VERSION
  !define VERSION "1.0.0"
!endif
!define APP "Cerium"
!define PUBLISHER "Eightey Inc."
!define AUMID "com.eightey.cerium"
!define GUIDRAW "c08a6a71-2b7e-5c21-a7c9-a02d0fb31fc6"
!define GUID "{${GUIDRAW}}"
!define UNROOT "Software\Microsoft\Windows\CurrentVersion\Uninstall"
!define UNKEY "${UNROOT}\${GUID}"

!addplugindir /x86-unicode "${PLUGINS}"
!include MUI2.nsh
!include FileFunc.nsh
!include LogicLib.nsh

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

; Deletes a folder only when it really is a Cerium install, never anything else.
!macro RemoveCeriumFolder DIR
  ${If} "${DIR}" != ""
  ${AndIf} ${FileExists} "${DIR}\Cerium.exe"
  ${AndIf} ${FileExists} "${DIR}\resources\app.asar"
    RMDir /r "${DIR}"
  ${EndIf}
!macroend

!macro RemoveRegisteredInstall KEY
  ReadRegStr $1 HKCU "${KEY}" "InstallLocation"
  !insertmacro RemoveCeriumFolder "$1"
!macroend

Function .onInit
  ; Installing over an existing Cerium: reuse its folder so it upgrades in place.
  ReadRegStr $0 HKCU "${UNKEY}" "InstallLocation"
  ${If} $0 != ""
    StrCpy $INSTDIR $0
  ${EndIf}
FunctionEnd

Section "Install"
  SetAutoClose true
  SetShellVarContext current
  nsExec::Exec 'taskkill /F /T /IM "Cerium.exe"'
  Pop $0
  Sleep 1200

  ; --- remove every earlier copy of Cerium (this installer's, and electron-builder's) ---
  !insertmacro RemoveRegisteredInstall "${UNKEY}"
  !insertmacro RemoveRegisteredInstall "${UNROOT}\${GUIDRAW}"
  !insertmacro RemoveRegisteredInstall "Software\${GUIDRAW}"
  !insertmacro RemoveCeriumFolder "$INSTDIR"
  !insertmacro RemoveCeriumFolder "$LOCALAPPDATA\Programs\${APP}"
  !insertmacro RemoveCeriumFolder "$LOCALAPPDATA\Programs\cerium-desktop"
  DeleteRegKey HKCU "${UNROOT}\${GUIDRAW}"
  DeleteRegKey HKCU "Software\${GUIDRAW}"
  Delete "$SMPROGRAMS\${APP}.lnk"
  Delete "$DESKTOP\${APP}.lnk"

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
    ClearErrors
    ${GetOptions} $R0 "--force-run" $R1
    IfErrors done
    Exec '"$INSTDIR\Cerium.exe"'
  done:
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  nsExec::Exec 'taskkill /F /T /IM "Cerium.exe"'
  Pop $0
  Sleep 800
  Delete "$SMPROGRAMS\${APP}.lnk"
  Delete "$DESKTOP\${APP}.lnk"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Cerium"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "${AUMID}"
  DeleteRegKey HKCU "${UNKEY}"
  !insertmacro RemoveCeriumFolder "$INSTDIR"
SectionEnd
