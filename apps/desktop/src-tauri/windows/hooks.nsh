; 笔记 NSIS 安装器钩子（tauri.conf.json → bundle.windows.nsis.installerHooks）。
; 本文件在 Tauri 模板的顶层被 !include，钩子宏在对应 Section 里展开。
;
; Tauri 模板已自带：
;   - 安装/卸载前用 Restart Manager 检测正在运行的 note.exe（按完整路径，托盘常驻也能查到），
;     提示「笔记 正在运行！点击确定以终止运行」，确定后结束进程再继续，取消则中止，不会替换到一半。
;   - 卸载页「删除应用程序数据」默认不勾选（只在用户勾选或带 /DELETEAPPDATA 时删 %LOCALAPPDATA%\cn.niuwancheng.note）。
; 这里补三件事：
;   1. 文件写入失败时只给「重试 / 取消」，不给「忽略」，避免装出缺文件的半成品。
;   2. 旧 note.exe 被杀毒软件扫描、索引服务或刚退出的进程短暂占用（Windows 错误 5、32、33）时自动重试。
;   3. 由新版安装器发起的卸载（升级）一律不删应用数据，见文件末尾。

AllowSkipFiles off

; 等待文件可独占写入。只对错误 5/32/33 重试，最多 10 次，间隔 250ms 递增（合计约 13.75 秒）；
; 其他错误（如 2 文件不存在）立即结束，交给后面的 File 命令处理（失败时弹「重试 / 取消」）。
!macro NOTE_WAIT_UNLOCK FILE
  Push $0
  Push $1
  Push $2
  Push $3
  StrCpy $2 0
  IfFileExists "${FILE}" 0 note_unlock_done
  note_unlock_loop:
    ; GENERIC_WRITE, 不共享, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL
    System::Call 'kernel32::CreateFileW(w "${FILE}", i 0x40000000, i 0, p 0, i 3, i 0x80, p 0) i .r0 ?e'
    Pop $1
    ${If} $0 <> -1
      System::Call 'kernel32::CloseHandle(i r0)'
      Goto note_unlock_done
    ${EndIf}
    ${If} $1 = 5
    ${OrIf} $1 = 32
    ${OrIf} $1 = 33
      ${If} $2 < 10
        IntOp $2 $2 + 1
        IntOp $3 $2 * 250
        DetailPrint "${FILE} 被占用（错误 $1），$3 毫秒后第 $2 次重试"
        Sleep $3
        Goto note_unlock_loop
      ${EndIf}
      DetailPrint "${FILE} 仍被占用（错误 $1），继续安装，写入失败时会提示重试"
    ${EndIf}
  note_unlock_done:
  Pop $3
  Pop $2
  Pop $1
  Pop $0
!macroend

; 应用正在运行时不等，直接交给模板随后的 Restart Manager 检测去提示用户。
; 是否在运行：tauri-plugin-single-instance 在 Windows 上创建命名互斥量 "<identifier>-sim"，
; 能打开就说明本应用（当前会话）正在运行；不按进程名 note.exe 判断，避免误认其他同名程序。
!macro NOTE_WAIT_UNLOCK_IF_NOT_RUNNING
  Push $0
  ; SYNCHRONIZE = 0x00100000
  System::Call 'kernel32::OpenMutexW(i 0x00100000, i 0, w "${BUNDLEID}-sim") i .r0'
  ${If} $0 = 0
    !insertmacro NOTE_WAIT_UNLOCK "$INSTDIR\${MAINBINARYNAME}.exe"
  ${Else}
    System::Call 'kernel32::CloseHandle(i r0)'
  ${EndIf}
  Pop $0
!macroend

; 升级时保留数据：
; 手动双击新版安装包升级时，Tauri 模板的「已安装」页默认选「安装前卸载」，以 `uninstall.exe _?=<目录>`
; 调用旧卸载器，**不带 /UPDATE**，旧卸载器的确认页仍有「删除应用程序数据」勾选框（默认不勾）。
; 为防止升级途中误勾导致登录信息和离线速记丢失：安装器启动界面时设置环境变量，
; 由它启动的卸载器继承该变量，在卸载钩子里强制不删数据。用户从「设置 → 应用」直接卸载时没有这个变量，勾选框照常生效。
!define MUI_CUSTOMFUNCTION_GUIINIT NoteInstallerGuiInit
Function NoteInstallerGuiInit
  System::Call 'kernel32::SetEnvironmentVariableW(w "NOTE_INSTALLER_UPGRADE", w "1")'
FunctionEnd

!macro NSIS_HOOK_PREINSTALL
  !insertmacro NOTE_WAIT_UNLOCK_IF_NOT_RUNNING
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro NOTE_WAIT_UNLOCK_IF_NOT_RUNNING
  Push $0
  ReadEnvStr $0 NOTE_INSTALLER_UPGRADE
  ${If} $0 == "1"
  ${AndIf} $DeleteAppDataCheckboxState = 1
    DetailPrint "由新版安装器调用（升级），保留应用数据"
    StrCpy $DeleteAppDataCheckboxState 0
  ${EndIf}
  Pop $0
!macroend
