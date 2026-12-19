; iAgentHub installer: tells an update apart from a first install.
; electron-builder picks this file up from the build folder by itself.

!include WordFunc.nsh

; First page. Says whether this installs iAgentHub or updates the copy that is already there.
!macro customWelcomePage
  Var /GLOBAL hubOld
  Var /GLOBAL hubUpdate
  Var /GLOBAL hubRunning
  Var /GLOBAL hubTitle
  Var /GLOBAL hubText
  Var /GLOBAL hubDoneTitle
  Var /GLOBAL hubDoneText
  Var /GLOBAL hubWorkTitle
  Var /GLOBAL hubWorkText
  Var /GLOBAL hubButton

  !define MUI_PAGE_CUSTOMFUNCTION_PRE hubWelcomePre
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW hubWelcomeShow
  !define MUI_PAGE_CUSTOMFUNCTION_LEAVE hubWelcomeLeave
  !define MUI_WELCOMEPAGE_TITLE "$hubTitle"
  !define MUI_WELCOMEPAGE_TEXT "$hubText"
  !insertmacro MUI_PAGE_WELCOME

  ; 0 when the installed app (any process from the install folder) is not running.
  Function hubIsRunning
    nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -C "if ((Get-CimInstance -ClassName Win32_Process | ? {$$_.Path -and $$_.Path.StartsWith('$INSTDIR\', 'CurrentCultureIgnoreCase')}).Count -gt 0) { exit 0 } else { exit 1 }"`
  FunctionEnd

  Function hubWelcomePre
    StrCpy $hubUpdate "0"
    StrCpy $hubRunning "0"
    ReadRegStr $hubOld SHCTX "${UNINSTALL_REGISTRY_KEY}" DisplayVersion

    ${if} $hubOld == ""
      StrCpy $hubTitle "Install iAgentHub"
      StrCpy $hubWorkTitle "Installing iAgentHub"
      StrCpy $hubWorkText "Please wait while iAgentHub ${VERSION} is installed."
      StrCpy $hubText "This installs iAgentHub ${VERSION} on this computer.$\r$\n$\r$\nClick Next to continue."
      StrCpy $hubDoneTitle "iAgentHub is installed"
      StrCpy $hubDoneText "iAgentHub ${VERSION} is installed. You find it in the Start menu."
      Return
    ${endif}

    Call hubIsRunning
    Pop $0
    ${if} $0 == 0
      StrCpy $hubRunning "1"
    ${endif}

    ; An update for this user only goes straight to installing, into the same folder.
    ${if} $hasPerUserInstallation == "1"
    ${andif} $hasPerMachineInstallation == "0"
      StrCpy $hubUpdate "1"
    ${endif}

    ${VersionCompare} "$hubOld" "${VERSION}" $1
    ${if} $1 == 2
      StrCpy $hubTitle "Update iAgentHub"
      StrCpy $hubButton "Update"
      StrCpy $hubWorkTitle "Updating iAgentHub"
      StrCpy $hubWorkText "Please wait while iAgentHub is updated from $hubOld to ${VERSION}."
      StrCpy $hubText "iAgentHub $hubOld is installed on this computer. This updates it to ${VERSION}.$\r$\n$\r$\nYour settings, instances and conversations stay as they are."
      StrCpy $hubDoneTitle "iAgentHub is updated"
      StrCpy $hubDoneText "iAgentHub is updated from $hubOld to ${VERSION}. Settings → About shows what is new."
    ${elseif} $1 == 0
      StrCpy $hubTitle "Reinstall iAgentHub"
      StrCpy $hubButton "Reinstall"
      StrCpy $hubWorkTitle "Reinstalling iAgentHub"
      StrCpy $hubWorkText "Please wait while iAgentHub ${VERSION} is installed again."
      StrCpy $hubText "iAgentHub ${VERSION} is already installed. This installs the same version again, for example to repair it.$\r$\n$\r$\nYour settings, instances and conversations stay as they are."
      StrCpy $hubDoneTitle "iAgentHub is reinstalled"
      StrCpy $hubDoneText "iAgentHub ${VERSION} is installed again."
    ${else}
      StrCpy $hubTitle "Replace iAgentHub"
      StrCpy $hubButton "Replace"
      StrCpy $hubWorkTitle "Replacing iAgentHub"
      StrCpy $hubWorkText "Please wait while iAgentHub $hubOld is replaced with ${VERSION}."
      StrCpy $hubText "A newer iAgentHub, $hubOld, is installed. This replaces it with the older ${VERSION}.$\r$\n$\r$\nYour settings stay, but what only the newer version knows may not work."
      StrCpy $hubDoneTitle "iAgentHub is replaced"
      StrCpy $hubDoneText "iAgentHub ${VERSION} is installed instead of $hubOld."
    ${endif}

    ${if} $hubRunning == "1"
      StrCpy $hubText "$hubText$\r$\n$\r$\niAgentHub is open now. It closes when you continue, and every instance running in it stops. You can continue each one afterwards."
      StrCpy $hubDoneText "$hubDoneText$\r$\n$\r$\nThe instances that were open can be continued from the list."
    ${endif}

    ${if} $hubUpdate == "1"
      StrCpy $hubText "$hubText$\r$\n$\r$\nClick $hubButton to start."
    ${else}
      StrCpy $hubText "$hubText$\r$\n$\r$\nClick Next to continue."
    ${endif}
  FunctionEnd

  Function hubWelcomeShow
    ${if} $hubUpdate == "1"
      GetDlgItem $0 $HWNDPARENT 1
      SendMessage $0 ${WM_SETTEXT} 0 "STR:$hubButton"
    ${endif}
  FunctionEnd

  Function hubWelcomeLeave
    ; Close an open iAgentHub the normal way, so it keeps which instances were open and offers them
    ; again when it starts. Versions before 1.2.1 do not know this; the usual closing takes over then.
    ; The worker (Settings → General → Run when nobody is signed in) is stopped too, so the files can be replaced;
    ; its startup task stays and runs the new version at the next start (or when the window asks for it).
    nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -C "schtasks.exe /End /TN ('iAgentHub-Worker-' + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) 2>&1 | Out-Null"`
    ${if} $hubRunning == "1"
      ${VersionCompare} "$hubOld" "1.2.1" $1
      ${if} $1 != 2
        ExecWait `"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --quit-for-update`
        StrCpy $2 0
        hubWait:
          Sleep 500
          Call hubIsRunning
          Pop $0
          IntOp $2 $2 + 1
          ${if} $0 == 0
          ${andif} $2 < 20
            Goto hubWait
          ${endif}
      ${endif}
    ${endif}

    ${if} $hubUpdate == "1"
      ; Past the "who is it for" and folder pages, straight to installing.
      SendMessage $HWNDPARENT 0x408 3 0
      Abort
    ${endif}
  FunctionEnd
!macroend

; Heading of the progress page. Only defines words here: the page itself comes right after this.
!macro customPageAfterChangeDir
  !define MUI_PAGE_HEADER_TEXT "$hubWorkTitle"
  !define MUI_PAGE_HEADER_SUBTEXT "$hubWorkText"
!macroend

; Last page, the same as electron-builder's, with words that fit an update.
!macro customFinishPage
  Function StartApp
    ${if} ${isUpdated}
      StrCpy $1 "--updated"
    ${else}
      StrCpy $1 ""
    ${endif}
    ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "$1"
  FunctionEnd

  !define MUI_FINISHPAGE_TITLE "$hubDoneTitle"
  !define MUI_FINISHPAGE_TEXT "$hubDoneText"
  !define MUI_FINISHPAGE_RUN
  !define MUI_FINISHPAGE_RUN_TEXT "Open iAgentHub"
  !define MUI_FINISHPAGE_RUN_FUNCTION "StartApp"
  !insertmacro MUI_PAGE_FINISH
!macroend

; Uninstalling removes the worker's startup task of this user, so nothing tries to start a program that is gone.
; An update also runs the old uninstaller: then the task is only stopped and kept.
!macro customUnInstall
  ${ifNot} ${isUpdated}
    nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -C "schtasks.exe /End /TN ('iAgentHub-Worker-' + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) 2>&1 | Out-Null; schtasks.exe /Delete /TN ('iAgentHub-Worker-' + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) /F 2>&1 | Out-Null"`
  ${else}
    nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -C "schtasks.exe /End /TN ('iAgentHub-Worker-' + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) 2>&1 | Out-Null"`
  ${endif}
!macroend
