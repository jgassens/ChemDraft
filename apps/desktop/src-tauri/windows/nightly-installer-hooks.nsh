; Nightly registers no file types and leaves App Paths to the stable app.

; Refuses a folder that holds regular ChemDraft. Silent (/S) and passive (/P) runs show no dialog.
!macro NSIS_HOOK_PREINSTALL
  ${If} ${FileExists} "$INSTDIR\chemdraft.exe"
    ${IfNot} ${Silent}
    ${AndIf} $PassiveMode <> 1
      MessageBox MB_OK|MB_ICONSTOP "This folder holds regular ChemDraft. Run the installer again and choose another folder for ChemDraft Nightly."
    ${EndIf}
    SetErrorLevel 1
    Quit
  ${EndIf}
!macroend
