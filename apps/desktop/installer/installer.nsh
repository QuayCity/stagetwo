; Extra steps for the Windows installer (electron-builder NSIS). It installs for the signed-in user
; only. `stagetwo` (the command-line program) lands in resources\bin; putting that folder on the
; user's PATH makes `stagetwo` work in any new terminal. The PATH is read and written unexpanded, so
; entries such as %USERPROFILE%\bin stay as they are. Setting a variable through .NET, even one that
; is not there, tells running programs that the environment changed.

!macro customInstall
  nsExec::Exec `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$$d = '$INSTDIR\resources\bin'; $$p = (Get-Item 'HKCU:\Environment').GetValue('Path', '', 'DoNotExpandEnvironmentNames'); $$parts = @($$p -split ';' | Where-Object { $$_ }); if ($$parts -notcontains $$d) { Set-ItemProperty 'HKCU:\Environment' -Name Path -Type ExpandString -Value (($$parts + $$d) -join ';'); [Environment]::SetEnvironmentVariable('STAGETWO_SETUP', $$null, 'User') }"`
!macroend

!macro customUnInstall
  nsExec::Exec `powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$$d = '$INSTDIR\resources\bin'; $$p = (Get-Item 'HKCU:\Environment').GetValue('Path', '', 'DoNotExpandEnvironmentNames'); $$parts = @($$p -split ';' | Where-Object { $$_ -and $$_ -ne $$d }); Set-ItemProperty 'HKCU:\Environment' -Name Path -Type ExpandString -Value ($$parts -join ';'); [Environment]::SetEnvironmentVariable('STAGETWO_SETUP', $$null, 'User')"`
!macroend
