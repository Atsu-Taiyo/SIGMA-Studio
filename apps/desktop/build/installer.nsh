; electron-builder が NSIS インストーラーに読み込む追加分 (既定で build/installer.nsh)。
; NSIS は `protocols` を登録しない (登録するのは macOS の Info.plist と AppX だけ)。ここで sigma-studio: を
; インストール時に登録し、アプリを一度も起動していなくても、共有リンクと公開サイトの「SIGMA Studio で開く」が
; このアプリに届くようにする。起動後は main の app.setAsDefaultProtocolClient が同じ値を書く。
; SHELL_CONTEXT は「このユーザーだけ」なら HKCU、「すべてのユーザー」なら HKLM。

!macro customInstall
  WriteRegStr SHELL_CONTEXT "Software\Classes\sigma-studio" "" "URL:Sigma Studio"
  WriteRegStr SHELL_CONTEXT "Software\Classes\sigma-studio" "URL Protocol" ""
  WriteRegStr SHELL_CONTEXT "Software\Classes\sigma-studio\DefaultIcon" "" "$INSTDIR\${APP_EXECUTABLE_FILENAME},0"
  WriteRegStr SHELL_CONTEXT "Software\Classes\sigma-studio\shell\open\command" "" '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" "%1"'
!macroend

; 更新のときも古い版のアンインストーラーが動くが、リンクはそのまま新しい版で開くので消さない。
!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegKey SHELL_CONTEXT "Software\Classes\sigma-studio"
  ${endIf}
!macroend
