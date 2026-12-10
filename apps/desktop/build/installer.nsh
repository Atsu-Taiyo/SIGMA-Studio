; electron-builder が NSIS インストーラーに読み込む追加分 (既定で build/installer.nsh)。
; NSIS は `protocols` を登録しない (登録するのは macOS の Info.plist と AppX だけ)。ここで sigma-studio: を
; インストール時に登録し、アプリを一度も起動していなくても、共有リンクと公開サイトの「SIGMA Studio で開く」が
; このアプリに届くようにする。
;
; 書く範囲は、起動時の登録 (main の app.setAsDefaultProtocolClient) と揃える。Electron は HKCU だけに
; `"<exe>" "%1"` を書き、Windows は同じ名前なら HKCU を HKLM より優先する。そこで:
; - インストール: SHELL_CONTEXT (「このユーザーだけ」なら HKCU、「すべてのユーザー」なら HKLM。ほかの利用者が
;   起動する前から届くように) と、HKCU (前に「このユーザーだけ」で入れた版や起動時の登録が残した、別の exe を
;   指す行を、この exe に向け直す) の両方に、Electron と同じ値を書く。
; - アンインストールと更新: SHELL_CONTEXT と HKCU のうち、消す exe を指している行だけを消す。ほかの exe
;   (別の場所に入れた版) を指す行には触らない。更新では、この後に新しい版のインストールがもう一度書く。
; 起動時の登録をやめない理由: 古い版は起動のたびに各利用者の HKCU に書いている。インストーラーが直せるのは
; 入れた利用者の HKCU だけなので、ほかの利用者の行は、新しい版を起動したときの登録でしか向け直せない。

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
  !insertmacro sigmaStudioWriteLink SHELL_CONTEXT
  !insertmacro sigmaStudioWriteLink HKCU
!macroend

!macro customUnInstall
  !insertmacro sigmaStudioRemoveLink SHELL_CONTEXT
  !insertmacro sigmaStudioRemoveLink HKCU
!macroend
