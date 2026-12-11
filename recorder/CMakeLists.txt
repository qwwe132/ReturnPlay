cmake_minimum_required(VERSION 3.20)
project(returnplay-recorder LANGUAGES C CXX)

# OBS 공식 배포판 DLL + 같은 태그의 libobs 헤더로 빌드한다 (scripts/build.ps1 이 경로를 넘겨 줌)
set(OBS_INCLUDE_DIR "" CACHE PATH "libobs 헤더 폴더 (obs-studio 소스의 libobs/)")
set(OBS_LIB "" CACHE FILEPATH "obs.dll 로 만든 가져오기 라이브러리 obs.lib")
if(NOT OBS_INCLUDE_DIR OR NOT OBS_LIB)
  message(FATAL_ERROR "OBS_INCLUDE_DIR / OBS_LIB 를 지정하세요 (scripts/build.ps1 사용)")
endif()

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

set(RECORDER_SOURCES
  src/main.cpp
  src/recorder.cpp
  src/recorder.h
  src/ipc.cpp
  src/ipc.h
  src/jpeg.cpp
  src/jpeg.h
  src/exclude_audio.cpp
  src/exclude_audio.h
  src/gain_limiter.cpp
  src/gain_limiter.h
)

# 같은 소스로 두 개를 만든다:
#   returnplay-recorder.exe         창 없음 — 앱이 띄움 (작업 스케줄러로 띄워도 콘솔 창이 안 뜸)
#   returnplay-recorder-console.exe 콘솔 — 명령줄 시험용
function(add_recorder target win32)
  if(win32)
    add_executable(${target} WIN32 ${RECORDER_SOURCES})
    target_link_options(${target} PRIVATE /ENTRY:wmainCRTStartup)
  else()
    add_executable(${target} ${RECORDER_SOURCES})
  endif()
  target_include_directories(${target} PRIVATE ${OBS_INCLUDE_DIR} ${CMAKE_CURRENT_SOURCE_DIR}/obs-shim)
  target_link_libraries(${target} PRIVATE ${OBS_LIB} windowscodecs ole32 shell32 mmdevapi dxgi)
  target_compile_definitions(${target} PRIVATE UNICODE _UNICODE NOMINMAX WIN32_LEAN_AND_MEAN _CRT_SECURE_NO_WARNINGS)
  target_compile_options(${target} PRIVATE /utf-8 /W3 /wd4244 /wd4267)
  # 릴리스에서도 문제 추적용 심볼(pdb)을 만든다
  target_link_options(${target} PRIVATE /DEBUG:FULL)
endfunction()

add_recorder(returnplay-recorder ON)
add_recorder(returnplay-recorder-console OFF)
