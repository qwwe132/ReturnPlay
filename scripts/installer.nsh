; 앱을 제거할 때 "관리자 권한으로 녹화"용 작업 스케줄러 항목을 지운다 (src/main/elevation.ts 가 등록한 것).
; 남겨 두면 확인 창 없이 관리자 권한으로 실행되는 항목이 지워진 경로를 가리킨 채 남는다.
; 새 버전을 덮어 설치할 때(옛 버전 제거)는 건너뛴다. 작업 이름·삭제는 앱이 한다 (main.ts --remove-admin-task).
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ${if} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
      ExecWait '"$INSTDIR\${APP_EXECUTABLE_FILENAME}" --remove-admin-task'
    ${endIf}
  ${endIf}
!macroend
