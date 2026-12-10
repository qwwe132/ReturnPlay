#include "ipc.h"

#include <cstdio>
#include <iostream>
#include <mutex>
#include <sstream>
#include <thread>

namespace ipc {

static std::mutex g_out_mutex;

void write(obs_data_t *msg)
{
	const char *json = obs_data_get_json(msg); // 한 줄(압축) JSON
	if (!json)
		return;
	std::lock_guard<std::mutex> lock(g_out_mutex);
	fputs(json, stdout);
	fputc('\n', stdout);
	fflush(stdout);
}

void event(const char *name, obs_data_t *fields)
{
	obs_data_t *msg = obs_data_create();
	obs_data_set_string(msg, "event", name);
	if (fields)
		obs_data_apply(msg, fields);
	write(msg);
	obs_data_release(msg);
}

void reply_ok(long long id, obs_data_t *fields)
{
	if (id < 0)
		return;
	obs_data_t *msg = obs_data_create();
	obs_data_set_int(msg, "id", id);
	obs_data_set_bool(msg, "ok", true);
	if (fields)
		obs_data_apply(msg, fields);
	write(msg);
	obs_data_release(msg);
}

void reply_error(long long id, const std::string &error)
{
	obs_data_t *msg = obs_data_create();
	if (id >= 0)
		obs_data_set_int(msg, "id", id);
	else
		obs_data_set_string(msg, "event", "error");
	obs_data_set_bool(msg, "ok", false);
	obs_data_set_string(msg, "error", error.c_str());
	write(msg);
	obs_data_release(msg);
}

static obs_data_t *parse_line(const std::string &raw)
{
	// 일부 셸은 stdin 앞에 UTF-8 BOM 을 붙인다
	std::string line = raw.rfind("\xEF\xBB\xBF", 0) == 0 ? raw.substr(3) : raw;
	size_t start = line.find_first_not_of(" \t\r\n");
	if (start == std::string::npos)
		return nullptr;
	if (line[start] == '{')
		return obs_data_create_from_json(line.c_str() + start);

	// 명령줄 시험용 한 단어 명령: "save", "start", "stop", "status", "quit", "shot"
	std::istringstream ss(line);
	std::string word;
	ss >> word;
	static const struct {
		const char *alias;
		const char *cmd;
	} aliases[] = {{"start", "start_buffer"}, {"stop", "stop_buffer"}, {"q", "quit"}, {"exit", "quit"},
		       {"shot", "screenshot"}};
	for (auto &a : aliases)
		if (word == a.alias)
			word = a.cmd;
	obs_data_t *req = obs_data_create();
	obs_data_set_string(req, "cmd", word.c_str());
	obs_data_set_int(req, "id", -1); // 응답 대신 알림/로그로 결과 표시
	obs_data_set_bool(req, "cli", true);
	return req;
}

void start_reader(std::function<void(obs_data_t *)> handler)
{
	std::thread([handler]() {
		std::string line;
		while (std::getline(std::cin, line)) {
			obs_data_t *req = parse_line(line);
			if (!req) {
				if (line.find_first_not_of(" \t\r\n") != std::string::npos)
					reply_error(-1, "JSON 을 읽지 못했습니다: " + line.substr(0, 200));
				continue;
			}
			handler(req); // handler 가 release 책임
		}
		obs_data_t *quit = obs_data_create();
		obs_data_set_string(quit, "cmd", "quit");
		obs_data_set_int(quit, "id", -1);
		handler(quit);
	}).detach();
}

} // namespace ipc
