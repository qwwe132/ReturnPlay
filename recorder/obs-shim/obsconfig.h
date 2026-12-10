// OBS 빌드 때 CMake 가 libobs/obsconfig.h.in 으로 만드는 헤더를 Windows 배포판 값으로 대신한다.
// (공식 배포판 DLL 과 헤더만으로 빌드하므로 OBS 의 CMake 를 돌리지 않는다)
#pragma once

#define OBS_DATA_PATH "../../data"
#define OBS_PLUGIN_PATH "../../obs-plugins/64bit"
#define OBS_PLUGIN_DESTINATION "obs-plugins/64bit"

#define OBS_RELEASE_CANDIDATE 0
#define OBS_BETA 0
