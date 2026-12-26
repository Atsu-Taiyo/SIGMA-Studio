; electron-builder が NSIS インストーラーに読み込む追加分 (既定で build/installer.nsh)。
; NSIS は `protocols` を登録しない (登録するのは macOS の Info.plist と AppX だけ)。ここで sigma-studio: を
; インストール時に登録し、アプリを一度も起動していなくても、共有リンクと公開サイトの「SIGMA Studio で開く」が
; このアプリに届くようにする。
;
; SHELL_CONTEXT は「このユーザーだけ」なら HKCU、「すべてのユーザー」なら HKLM。
; HKCU は HKLM より優先されるため、全ユーザー版のパスを HKCU に複製しない。
; ほかの利用者の HKCU は各自の起動時に electron/link-protocol.ts が移行する。

!macro sigmaStudioWriteLink ROOT
  WriteRegStr ${ROOT} "Software\Classes\sigma-studio" "" "URL:sigma-studio"
  WriteRegStr ${ROOT} "Software\Classes\sigma-studio" "URL Protocol" ""
  WriteRegStr ${ROOT} "Software\Classes\sigma-studio\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr ${ROOT} "Software\Classes\sigma-studio\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
!macroend

; 消す exe を指しているときだけ消す (StrCmp と同じく大文字・小文字は区別しない)。$0 は呼び出し側のために戻す。
!macro sigmaStudioRemoveLink ROOT
  Push $0
  ClearErrors
  ReadRegStr $0 ${ROOT} "Software\Classes\sigma-studio\shell\open\command" ""
  ${ifNot} ${Errors}
    ${if} $0 == '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
      DeleteRegKey ${ROOT} "Software\Classes\sigma-studio"
    ${endIf}
  ${endIf}
  Pop $0
!macroend

!macro customInstall
  ClearErrors
  !insertmacro sigmaStudioWriteLink SHELL_CONTEXT
  ; 初回起動前にもリンクが届くよう、インストールした利用者の重複・消滅済みの旧登録を片付ける。
  ${if} $installMode == "all"
  ${andIfNot} ${Errors}
    Push $0
    Push $1
    Push $2
    Push $3
    ReadRegStr $3 HKCU "Software\Classes\sigma-studio" ""
    ReadRegStr $0 HKCU "Software\Classes\sigma-studio\shell\open\command" ""
    ; Electron と同じ引用形式だけを扱う。先頭の " と末尾の " "%1" を除く。
    StrCpy $1 $0 -6 1
    StrCpy $2 $1 2 1
    ${if} $3 == "URL:sigma-studio"
    ${andIf} $0 == '"$1" "%1"'
    ${andIf} $2 == ":\"
      ${StrContains} $2 '"' $1
      ${GetFileName} $3 "$1"
      ${if} $2 == ""
      ${andIf} $3 == "${APP_EXECUTABLE_FILENAME}"
        ; ファイル・パスがない場合 (2, 3) だけを旧版とみなし、アクセス拒否などは残す。
        System::Call 'kernel32::GetFileAttributesW(w r1)i.r2 ?e'
        Pop $3
        ${if} $2 != -1
          StrCpy $3 0
        ${endIf}
        ${if} $1 == "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
        ${orIf} $3 == 2
        ${orIf} $3 == 3
          DeleteRegKey HKCU "Software\Classes\sigma-studio"
        ${endIf}
      ${endIf}
    ${endIf}
    Pop $3
    Pop $2
    Pop $1
    Pop $0
  ${endIf}
!macroend

!macro customUnInstall
  !insertmacro sigmaStudioRemoveLink SHELL_CONTEXT
  !insertmacro sigmaStudioRemoveLink HKCU
!macroend
