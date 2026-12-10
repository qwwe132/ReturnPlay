// 앱(일렉트론)과의 통신: stdin/stdout 한 줄 JSON.
//
// 요청:  {"id": 3, "cmd": "save", ...}
// 응답:  {"id": 3, "ok": true, ...}  또는  {"id": 3, "ok": false, "error": "..."}
// 알림:  {"event": "saved", "path": "..."}
//
// 명령줄 시험용으로 JSON 이 아닌 한 단어 명령(save, start, stop, status, quit)도 받는다.
#pragma once

#include <obs.h>

#include <functional>
#include <string>

namespace ipc {

// 이름 있는 파이프로 통신 (작업 스케줄러로 관리자 실행될 때는 stdin/stdout 을 앱과 이을 수 없음).
// 앱이 만든 \\.\pipe\<name>-in (앱→헬퍼), \\.\pipe\<name>-out (헬퍼→앱) 에 붙는다.
// server_exe 가 비어 있지 않으면 파이프를 만든 프로세스의 실행 파일이 그것과 같은지 확인한다
// (관리자 권한 헬퍼가 아무 프로그램이 만든 파이프의 명령을 받지 않도록).
bool use_pipes(const std::string &name, const std::string &server_exe, std::string &err);

// stdout(또는 파이프)으로 JSON 한 줄을 쓴다 (스레드 안전)
void write(obs_data_t *msg);

// {"event": name, ...fields}
void event(const char *name, obs_data_t *fields = nullptr);

// 요청 id 에 대한 성공 응답 (id < 0 이면 아무것도 안 함)
void reply_ok(long long id, obs_data_t *fields = nullptr);
void reply_error(long long id, const std::string &error);

// stdin 을 줄 단위로 읽어 handler(요청 obs_data) 를 부르는 스레드를 시작한다.
// stdin 이 닫히면(앱이 죽음) {"cmd":"quit"} 을 넘긴다.
void start_reader(std::function<void(obs_data_t *)> handler);

} // namespace ipc
