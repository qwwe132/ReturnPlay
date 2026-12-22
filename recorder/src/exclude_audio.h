#pragma once

// "게임 외 소리" 소스 id — 설정 exclude_exe 프로세스(트리)를 뺀 PC 전체 소리 (exclude_audio.cpp)
constexpr const char *kExcludeAudioSourceId = "rp_exclude_process_audio";

// "게임 소리" 소스 id — 설정 include_exe 프로세스(트리)의 소리만
constexpr const char *kGameAudioSourceId = "rp_process_audio";

// obs_startup 뒤 한 번 부른다
void register_exclude_audio_source();
