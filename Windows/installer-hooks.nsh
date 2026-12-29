; Keep the user's editor and advertise SunPig as another way to open Markdown.
!define SP_PROGID "SunPig.Markdown"
!define SP_CLASS "Software\Classes\${SP_PROGID}"
!define SP_FILEEXTS "Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts"

!macro SP_RESTORE_LEGACY_TYPE EXT
  ; Undo the old Tauri macro's override on in-place upgrades. Only trust the
  ; SunPig-specific backup, and leave a subsequently changed association alone.
  ClearErrors
  ReadRegStr $0 HKCU "Software\Classes\.${EXT}" "${SP_PROGID}_backup"
  ${IfNot} ${Errors}
    ReadRegStr $1 HKCU "Software\Classes\.${EXT}" ""
    ClearErrors
    ${If} $1 == "${SP_PROGID}"
      ${If} $0 == ""
      ${OrIf} $0 == "${SP_PROGID}"
        DeleteRegValue HKCU "Software\Classes\.${EXT}" ""
      ${Else}
        WriteRegStr HKCU "Software\Classes\.${EXT}" "" "$0"
      ${EndIf}
    ${EndIf}
    ${IfNot} ${Errors}
      DeleteRegValue HKCU "Software\Classes\.${EXT}" "${SP_PROGID}_backup"
    ${EndIf}
  ${EndIf}
!macroend

!macro SP_REGISTER_TYPE EXT
  !insertmacro SP_RESTORE_LEGACY_TYPE "${EXT}"
  !if "${EXT}" != "md"
    ; Record the first decision across repairs and upgrades. A user who clears
    ; or changes the association later keeps that choice on reinstall.
    ReadRegStr $0 HKCU "${SP_CLASS}" "InitialDefault.${EXT}"
    ${If} $0 == ""
      WriteRegStr HKCU "${SP_CLASS}" "InitialDefault.${EXT}" "preserve"
      ReadRegStr $0 HKCU "${SP_FILEEXTS}\.${EXT}\UserChoice" "ProgId"
      ReadRegStr $1 HKCU "${SP_FILEEXTS}\.${EXT}\UserChoiceLatest" "ProgId"
      ReadRegStr $2 HKCU "${SP_FILEEXTS}\.${EXT}\UserChoiceLatest\ProgId" "ProgId"
      ReadRegStr $3 HKLM "Software\Classes\.${EXT}" ""
      ${If} "$0$1$2$3" == ""
        ClearErrors
        ReadRegStr $0 HKCU "Software\Classes\.${EXT}" ""
        ${If} ${Errors}
          WriteRegStr HKCU "${SP_CLASS}" "InitialDefault.${EXT}" "absent"
        ${ElseIf} $0 == ""
          WriteRegStr HKCU "${SP_CLASS}" "InitialDefault.${EXT}" "empty"
        ${EndIf}
        ${If} $0 == ""
          WriteRegStr HKCU "Software\Classes\.${EXT}" "" "${SP_PROGID}"
        ${EndIf}
      ${EndIf}
    ${EndIf}
  !endif
  WriteRegStr HKCU "Software\Classes\.${EXT}\OpenWithProgids" "${SP_PROGID}" ""
  WriteRegStr HKCU "Software\Classes\Applications\${MAINBINARYNAME}.exe\SupportedTypes" ".${EXT}" ""
  WriteRegStr HKCU "${MANUPRODUCTKEY}\Capabilities\FileAssociations" ".${EXT}" "${SP_PROGID}"
!macroend

!macro SP_UNREGISTER_TYPE EXT
  ; An upgrade can opt out before this installer has ever registered the type.
  !insertmacro SP_RESTORE_LEGACY_TYPE "${EXT}"
  !if "${EXT}" != "md"
    ReadRegStr $0 HKCU "Software\Classes\.${EXT}" ""
    ${If} $0 == "${SP_PROGID}"
      ReadRegStr $1 HKCU "${SP_CLASS}" "InitialDefault.${EXT}"
      ${If} $1 == "absent"
        DeleteRegValue HKCU "Software\Classes\.${EXT}" ""
      ${ElseIf} $1 == "empty"
        WriteRegStr HKCU "Software\Classes\.${EXT}" "" ""
      ${EndIf}
    ${EndIf}
  !endif
  DeleteRegValue HKCU "Software\Classes\.${EXT}\OpenWithProgids" "${SP_PROGID}"
  ; These keys are shared. Explicitly check for other values and subkeys.
  ${If} HKCU ${RegKeyIsEmpty} "Software\Classes\.${EXT}\OpenWithProgids"
    DeleteRegKey /ifempty HKCU "Software\Classes\.${EXT}\OpenWithProgids"
  ${EndIf}
  ${If} HKCU ${RegKeyIsEmpty} "Software\Classes\.${EXT}"
    DeleteRegKey /ifempty HKCU "Software\Classes\.${EXT}"
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  Push $0
  Push $1
  Push $2
  Push $3
  WriteRegStr HKCU "${SP_CLASS}" "" "Markdown Document"
  WriteRegStr HKCU "${SP_CLASS}\DefaultIcon" "" '"$INSTDIR\${MAINBINARYNAME}.exe",0'
  WriteRegStr HKCU "${SP_CLASS}\shell" "" "open"
  WriteRegStr HKCU "${SP_CLASS}\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
  WriteRegStr HKCU "Software\Classes\Applications\${MAINBINARYNAME}.exe" "FriendlyAppName" "${PRODUCTNAME}"
  WriteRegStr HKCU "Software\Classes\Applications\${MAINBINARYNAME}.exe\shell\open\command" "" '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
  WriteRegStr HKCU "${MANUPRODUCTKEY}\Capabilities" "ApplicationName" "${PRODUCTNAME}"
  WriteRegStr HKCU "${MANUPRODUCTKEY}\Capabilities" "ApplicationDescription" "Markdown editor with scientific charts and PDF export"
  WriteRegStr HKCU "${MANUPRODUCTKEY}\Capabilities" "ApplicationIcon" '"$INSTDIR\${MAINBINARYNAME}.exe",0'
  !insertmacro SP_REGISTER_TYPE "md"
  !insertmacro SP_REGISTER_TYPE "markdown"
  !insertmacro SP_REGISTER_TYPE "mdown"
  WriteRegStr HKCU "Software\RegisteredApplications" "${PRODUCTNAME}" "${MANUPRODUCTKEY}\Capabilities"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  ClearErrors
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Push $0
  Push $1
  ; An old uninstaller must leave a newer installation in another path intact.
  ReadRegStr $0 HKCU "${SP_CLASS}\shell\open\command" ""
  ${If} $0 == '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
    !insertmacro SP_UNREGISTER_TYPE "md"
    !insertmacro SP_UNREGISTER_TYPE "markdown"
    !insertmacro SP_UNREGISTER_TYPE "mdown"
    DeleteRegKey HKCU "${SP_CLASS}"
    ReadRegStr $0 HKCU "Software\Classes\Applications\${MAINBINARYNAME}.exe\shell\open\command" ""
    ${If} $0 == '"$INSTDIR\${MAINBINARYNAME}.exe" "%1"'
      DeleteRegKey HKCU "Software\Classes\Applications\${MAINBINARYNAME}.exe"
    ${EndIf}
    ReadRegStr $0 HKCU "Software\RegisteredApplications" "${PRODUCTNAME}"
    ${If} $0 == "${MANUPRODUCTKEY}\Capabilities"
      DeleteRegValue HKCU "Software\RegisteredApplications" "${PRODUCTNAME}"
    ${EndIf}
    DeleteRegKey HKCU "${MANUPRODUCTKEY}\Capabilities"
    System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  ${EndIf}
  ClearErrors
  Pop $1
  Pop $0
!macroend
