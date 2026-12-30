; The generated Tauri script owns file extraction, WebView2 and registration.
!include nsDialogs.nsh
!include LogicLib.nsh
!include WinMessages.nsh
Var SPDialog
Var SPRun
Var SPPath
Var SPBrowse
Var SPDesktop
Var SPMenu
Var SPOpen
Var SPDesktopCheck
Var SPMenuCheck
Var SPOpenCheck
Var SPAction
Var SPHint
Var SPAttempts
Var SPSession

!macro SPText KEY ZH EN
  LangString ${KEY} 2052 "${ZH}"
  LangString ${KEY} 1033 "${EN}"
!macroend
!insertmacro SPText SPInstall "安装" "Install"
!insertmacro SPText SPRepair "修复" "Repair"
!insertmacro SPText SPUpgrade "升级" "Upgrade"
!insertmacro SPText SPDowngrade "安装旧版" "Downgrade"
!insertmacro SPText SPRemove "卸载" "Uninstall"
!insertmacro SPText SPNew "安装到当前 Windows 账户" "Install for your Windows account"
!insertmacro SPText SPFix "修复现有安装，保留文稿和个人设置。" "Repair the installation and keep your documents and settings."
!insertmacro SPText SPChange "更新现有安装，保留文稿和个人设置。" "Update the installation and keep your documents and settings."
!insertmacro SPText SPCancel "取消" "Cancel"
!insertmacro SPText SPDone "完成" "Done"
!insertmacro SPText SPFolder "安装位置" "Installation folder"
!insertmacro SPText SPChoose "浏览…" "Browse…"
!insertmacro SPText SPBadPath "请选择本机磁盘中的应用专用文件夹。" "Choose a dedicated application folder on a local drive."
!insertmacro SPText SPExistingPath "请在原安装位置修复或升级。如需更改位置，请先卸载当前版本。" "Use the current installation folder or uninstall before changing locations."
!insertmacro SPText SPFolderInUse "为保护已有文件，请选择空文件夹或新建一个安装文件夹。" "To protect existing files, choose an empty folder or create a new installation folder."
!insertmacro SPText SPDesk "创建桌面快捷方式" "Desktop shortcut"
!insertmacro SPText SPStart "添加到开始菜单" "Start menu shortcut"
!insertmacro SPText SPAssoc "将 SunPig 添加到 Markdown 文件的「打开方式」" "Add SunPig to Open with for Markdown files"
!insertmacro SPText SPAssocNote "保留默认应用。未关联的 .markdown 和 .mdown 文件用 SunPig 打开。" "Existing defaults are kept. Unassigned .markdown and .mdown files will open in SunPig."
!insertmacro SPText SPUnTitle "卸载 SunPig Markdown" "Uninstall SunPig Markdown"
!insertmacro SPText SPUnText "将从以下位置移除应用、随附组件和快捷方式。" "The app, bundled components and shortcuts will be removed from this folder."
!insertmacro SPText SPKeep "文稿、草稿和个人设置会保留。" "Your documents, drafts and preferences will be kept."
!insertmacro SPText SPClose "请先保存文稿，关闭所有 SunPig Markdown 窗口，再点击「重试」。" "Save your documents and close all SunPig Markdown windows, then select Retry."
!insertmacro SPText SPWait "正在安装 SunPig Markdown" "Installing SunPig Markdown"
!insertmacro SPText SPWaitUn "正在卸载 SunPig Markdown" "Removing SunPig Markdown"
!insertmacro SPText SPWorking "正在准备编辑器和排版组件…" "Preparing the editor and layout components…"
!insertmacro SPText SPFinish "SunPig Markdown 已就绪" "SunPig Markdown is ready"
!insertmacro SPText SPFinishText "安装完成，现在可以开始写作了。" "Installation complete. You can start writing now."
!insertmacro SPText SPLaunch "打开 SunPig Markdown" "Open SunPig Markdown"
!insertmacro SPText SPUnFinish "已卸载 SunPig Markdown" "SunPig Markdown was removed"

Page custom SPSetup SPLeave
!define MUI_PAGE_CUSTOMFUNCTION_PRE Skip
!insertmacro MUI_PAGE_STARTMENU Application $AppStartMenuFolder
!define MUI_PAGE_CUSTOMFUNCTION_SHOW SPProgress
!insertmacro MUI_PAGE_INSTFILES
Page custom SPFinish SPDone

UninstPage custom un.SPSetup
!define MUI_PAGE_CUSTOMFUNCTION_SHOW un.SPProgress
!insertmacro MUI_UNPAGE_INSTFILES
UninstPage custom un.SPFinish

Function SPInitialize
  StrCpy $WixUninstallKey ""
  StrCpy $SPAction "$(SPInstall)"
  StrCpy $SPHint "$(SPNew)"
  StrCpy $SPMenu 1
  StrCpy $SPDesktop 1
  StrCpy $SPOpen 1
  ReadRegStr $ExistingVersion HKCU "${UNINSTKEY}" "DisplayVersion"
  ${If} $ExistingVersion != ""
    nsis_tauri_utils::SemverCompare "${VERSION}" $ExistingVersion
    Pop $VersionCompareResult
    StrCpy $SPAction "$(SPRepair)"
    StrCpy $SPHint "$(SPFix)"
    ${If} $VersionCompareResult != 0
      StrCpy $SPHint "$(SPChange)"
      StrCpy $SPAction "$(SPUpgrade)"
      ${IfThen} $VersionCompareResult = -1 ${|} StrCpy $SPAction "$(SPDowngrade)" ${|}
    ${EndIf}
    IfFileExists "$DESKTOP\${PRODUCTNAME}.lnk" +2
      StrCpy $SPDesktop 0
    IfFileExists "$SMPROGRAMS\${PRODUCTNAME}.lnk" +2
      StrCpy $SPMenu 0
    ClearErrors
    ReadRegDWORD $0 HKCU "${MANUPRODUCTKEY}" "SetupOpenWith"
    ${IfNot} ${Errors}
      StrCpy $SPOpen $0
    ${EndIf}
  ${EndIf}
  ClearErrors
FunctionEnd

!macro SPPage PREFIX
  Call ${PREFIX}SkipIfPassive
  nsDialogs::Create 1044
  Pop $SPDialog
  ${If} $SPDialog == error
    SetErrorLevel 1
    Quit
  ${EndIf}
!macroend

Function SPBrowseFolder
  Pop $0
  ${NSD_GetText} $SPPath $0
  nsDialogs::SelectFolderDialog "$(SPFolder)" "$0"
  Pop $0
  ${If} $0 != error
    ${GetFileName} "$0" $1
    ${IfThen} $1 != "${PRODUCTNAME}" ${|} StrCpy $0 "$0\${PRODUCTNAME}" ${|}
    ${NSD_SetText} $SPPath "$0"
  ${EndIf}
FunctionEnd

Function SPSetup
  !insertmacro SPPage ""
  ${NSD_CreateDirRequest} 0 0 100% 18u "$INSTDIR"
  Pop $SPPath
  StrCpy $SPBrowse 0
  ${If} $ExistingVersion != ""
    SendMessage $SPPath ${EM_SETREADONLY} 1 0
  ${Else}
    ${NSD_CreateBrowseButton} 0 0 48u 18u "$(SPChoose)"
    Pop $SPBrowse
    ${NSD_OnClick} $SPBrowse SPBrowseFolder
  ${EndIf}
  ${NSD_CreateCheckbox} 0 0 0 0 "$(SPDesk)"
  Pop $SPDesktopCheck
  ${NSD_CreateCheckbox} 0 0 0 0 "$(SPStart)"
  Pop $SPMenuCheck
  ${NSD_CreateCheckbox} 0 0 0 0 "$(SPAssoc)"
  Pop $SPOpenCheck
  ${NSD_SetState} $SPMenuCheck $SPMenu
  ${NSD_SetState} $SPDesktopCheck $SPDesktop
  ${NSD_SetState} $SPOpenCheck $SPOpen
  SunPigUI::Render /NOUNLOAD setup $SPDialog "${PRODUCTNAME}" "${SP_RELEASE_CODE}" "$SPHint" "$SPAction" "$(SPCancel)" \
    "$(SPFolder)" $SPPath $SPBrowse $SPDesktopCheck $SPMenuCheck $SPOpenCheck "$(SPAssocNote)"
  nsDialogs::Show
FunctionEnd

; Normalize the proposed path in $0. A message in $1 means it is unsafe.
Function SPValidateFolder
  StrCpy $1 "$(SPBadPath)"
  StrCpy $2 $0 2 1
  ${If} $2 != ":\"
    Return
  ${EndIf}
  ClearErrors
  GetFullPathName $0 "$0"
  ${If} ${Errors}
    Return
  ${EndIf}
  ${GetRoot} "$0" $2
  ${If} $2 == ""
  ${OrIf} $0 == "$2\"
  ${OrIf} $0 == "$2"
    Return
  ${EndIf}
  StrCpy $2 $0 1 -1
  ${IfThen} $2 == "\" ${|} StrCpy $0 $0 -1 ${|}

  ; /D= bypasses Tauri's path restoration. Only the registered location
  ; may be populated, even when the caller supplies /UPDATE or /S.
  ${If} $ExistingVersion != ""
    Call GetPreviousInstallLocation
    ${If} $PreviousInstallDir != ""
      GetFullPathName $2 "$PreviousInstallDir"
      StrCpy $1 "$(SPExistingPath)"
      ${IfThen} $0 == $2 ${|} StrCpy $1 "" ${|}
      Return
    ${EndIf}
  ${EndIf}
  System::Call 'kernel32::GetFileAttributesW(w r0) i .r2 ?e'
  Pop $3
  ${If} $2 = -1
    ; Only ERROR_FILE_NOT_FOUND or ERROR_PATH_NOT_FOUND allow creation.
    ${If} $3 = 2
    ${OrIf} $3 = 3
      StrCpy $1 ""
    ${EndIf}
  ${Else}
    StrCpy $1 "$(SPFolderInUse)"
    System::Call 'shlwapi::PathIsDirectoryEmptyW(w r0) i .r2'
    ${IfThen} $2 != 0 ${|} StrCpy $1 "" ${|}
  ${EndIf}
FunctionEnd

Function SPLeave
  ${NSD_GetText} $SPPath $0
  Call SPValidateFolder
  ${If} $1 != ""
    MessageBox MB_ICONEXCLAMATION "$1"
    Abort
  ${EndIf}
  StrCpy $INSTDIR $0
  ${NSD_GetState} $SPDesktopCheck $SPDesktop
  ${NSD_GetState} $SPMenuCheck $SPMenu
  ${NSD_GetState} $SPOpenCheck $SPOpen
FunctionEnd

; The progress page has no navigation buttons. Report fatal errors and exit.
!macro SPFail MESSAGE CODE
  ${If} ${Silent}
  ${OrIf} $PassiveMode = 1
    !insertmacro WriteErrorToConsole "${MESSAGE}$\n"
  ${Else}
    MessageBox MB_ICONSTOP "${MESSAGE}"
  ${EndIf}
  SetErrorLevel ${CODE}
  Quit
!macroend

; Check again just before extraction. Silent and passive installs skip SPLeave.
Function SPCheckInstallFolder
  StrCpy $0 $INSTDIR
  Call SPValidateFolder
  ${If} $1 != ""
    !insertmacro SPFail "$1" 87
  ${EndIf}
  StrCpy $INSTDIR $0
  ClearErrors
FunctionEnd

Function un.SPSetup
  !insertmacro SPPage "un."
  ${NSD_CreateText} 0 0 100% 18u "$INSTDIR"
  Pop $SPPath
  SendMessage $SPPath ${EM_SETREADONLY} 1 0
  SunPigUI::Render /NOUNLOAD remove $SPDialog "$(SPUnTitle)" "${SP_RELEASE_CODE}" "$(SPUnText)" "$(SPRemove)" "$(SPCancel)" \
    "$(SPFolder)" $SPPath 0 "$(SPKeep)"
  nsDialogs::Show
FunctionEnd

!macro SPProgressPage PREFIX TITLE TEXT
Function ${PREFIX}SPProgress
  SetAutoClose true
  SunPigUI::Render /NOUNLOAD progress $mui.InstFilesPage "${TITLE}" "${SP_RELEASE_CODE}" "${TEXT}" "" ""
FunctionEnd
!macroend
!insertmacro SPProgressPage "" "$(SPWait)" "$(SPWorking)"
!insertmacro SPProgressPage "un." "$(SPWaitUn)" "$(SPKeep)"

Function SPFinish
  !insertmacro SPPage ""
  ${NSD_CreateCheckbox} 0 0 0 0 "$(SPLaunch)"
  Pop $SPRun
  ${NSD_Check} $SPRun
  SunPigUI::Render /NOUNLOAD finish $SPDialog "$(SPFinish)" "${SP_RELEASE_CODE}" "$(SPFinishText)" "$(SPDone)" "" $SPRun
  nsDialogs::Show
FunctionEnd

Function SPDone
  ${NSD_GetState} $SPRun $0
  ${If} $0 = 1
    nsis_tauri_utils::RunAsUser "$INSTDIR\${MAINBINARYNAME}.exe" ""
  ${EndIf}
FunctionEnd

Function un.SPFinish
  !insertmacro SPPage "un."
  SunPigUI::Render /NOUNLOAD removed $SPDialog "$(SPUnFinish)" "${SP_RELEASE_CODE}" "$(SPKeep)" "$(SPDone)" ""
  nsDialogs::Show
FunctionEnd

!macro SPApplyOptions
  ${If} $NoShortcutMode != 1
  ${AndIf} $UpdateMode != 1
    ${If} $SPMenu = 1
      Call CreateOrUpdateStartMenuShortcut
    ${Else}
      !insertmacro IsShortcutTarget "$SMPROGRAMS\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      Pop $ShortcutTargetMatches
      ${IfThen} $ShortcutTargetMatches = 1 ${|} Delete "$SMPROGRAMS\${PRODUCTNAME}.lnk" ${|}
    ${EndIf}
    ${If} $SPDesktop = 1
      Call CreateOrUpdateDesktopShortcut
    ${Else}
      !insertmacro IsShortcutTarget "$DESKTOP\${PRODUCTNAME}.lnk" "$INSTDIR\${MAINBINARYNAME}.exe"
      Pop $ShortcutTargetMatches
      ${IfThen} $ShortcutTargetMatches = 1 ${|} Delete "$DESKTOP\${PRODUCTNAME}.lnk" ${|}
    ${EndIf}
  ${EndIf}
  WriteRegDWORD HKCU "${MANUPRODUCTKEY}" "SetupOpenWith" $SPOpen
  ${If} $SPOpen = 1
    !insertmacro NSIS_HOOK_POSTINSTALL
  ${Else}
    !insertmacro NSIS_HOOK_POSTUNINSTALL
  ${EndIf}
!macroend

; Observe running processes only. Passive updates allow time for the caller to exit.
!macro SPWaitForExit
  StrCpy $SPAttempts 0
  ${Do}
    IfFileExists "$INSTDIR\${MAINBINARYNAME}.exe" 0 sp_safe
    !insertmacro RestartManager_StartSession $SPSession
    ${If} $SPSession != ""
      !insertmacro RestartManager_RegisterFile $SPSession "$INSTDIR\${MAINBINARYNAME}.exe"
      ${If} $0 = 0
        System::Call 'RSTRTMGR::RmGetList(i $SPSession, *i .r1, *i 0, p 0, *i .r3) i .r0'
      ${EndIf}
      !insertmacro RestartManager_EndSession $SPSession
      ${IfThen} $0 = 0 ${|} Goto sp_safe ${|}
    ${EndIf}
    ${If} $PassiveMode = 1
    ${OrIf} $UpdateMode = 1
    ${OrIf} ${Silent}
      IntOp $SPAttempts $SPAttempts + 1
      ${IfThen} $SPAttempts >= 48 ${|} Goto sp_busy ${|}
      Sleep 250
    ${Else}
      MessageBox MB_RETRYCANCEL|MB_ICONINFORMATION "$(SPClose)" IDCANCEL sp_busy
    ${EndIf}
  ${Loop}
  sp_busy:
    ${If} ${Silent}
      !insertmacro WriteErrorToConsole "$(SPClose)$\n"
    ${EndIf}
    SetErrorLevel 32
    Quit
  sp_safe:
  ClearErrors
!macroend
