#include "ipc.h"

#include <windows.h>

#include <chrono>
#include <cstdio>
#include <iostream>
#include <mutex>
#include <sstream>
#include <thread>

namespace ipc {

static std::mutex g_out_mutex;
static HANDLE g_pipe_in = INVALID_HANDLE_VALUE;
static HANDLE g_pipe_out = INVALID_HANDLE_VALUE;

static std::wstring widen(const std::string &s)
{
	int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), -1, nullptr, 0);
	std::wstring w(n > 0 ? n - 1 : 0, L'\0');
	if (n > 1)
		MultiByteToWideChar(CP_UTF8, 0, s.c_str(), -1, w.data(), n);
	return w;
}

static HANDLE open_pipe(const std::wstring &path, DWORD access)
{
	auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(15);
	while (std::chrono::steady_clock::now() < deadline) {
		HANDLE h = CreateFileW(path.c_str(), access, 0, nullptr, OPEN_EXISTING, 0, nullptr);
		if (h != INVALID_HANDLE_VALUE)
			return h;
		DWORD e = GetLastError();
		if (e == ERROR_PIPE_BUSY)
			WaitNamedPipeW(path.c_str(), 1000);
		else
			Sleep(200);
	}
	return INVALID_HANDLE_VALUE;
}

static bool server_matches(HANDLE pipe, const std::wstring &expected)
{
	ULONG pid = 0;
	if (!GetNamedPipeServerProcessId(pipe, &pid))
		return false;
	HANDLE proc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
	if (!proc)
		return false;
	wchar_t path[MAX_PATH * 2];
	DWORD len = MAX_PATH * 2;
	bool ok = QueryFullProcessImageNameW(proc, 0, path, &len) && _wcsicmp(path, expected.c_str()) == 0;
	CloseHandle(proc);
	return ok;
}

bool use_pipes(const std::string &name, const std::string &server_exe, std::string &err)
{
	std::wstring base = L"\\\\.\\pipe\\" + widen(name);
	g_pipe_in = open_pipe(base + L"-in", GENERIC_READ);
	g_pipe_out = open_pipe(base + L"-out", GENERIC_WRITE);
	if (g_pipe_in == INVALID_HANDLE_VALUE || g_pipe_out == INVALID_HANDLE_VALUE) {
		err = "앱의 파이프에 연결하지 못했습니다: " + name;
		return false;
	}
	if (!server_exe.empty()) {
		std::wstring exp = widen(server_exe);
		if (!server_matches(g_pipe_in, exp) || !server_matches(g_pipe_out, exp)) {
			err = "파이프를 만든 프로그램이 ReturnPlay 가 아닙니다";
			CloseHandle(g_pipe_in);
			CloseHandle(g_pipe_out);
			g_pipe_in = g_pipe_out = INVALID_HANDLE_VALUE;
			return false;
		}
	}
	return true;
}

void write(obs_data_t *msg)
{
	const char *json = obs_data_get_json(msg); // 한 줄(압축) JSON
	if (!json)
		return;
	std::lock_guard<std::mutex> lock(g_out_mutex);
	if (g_pipe_out != INVALID_HANDLE_VALUE) {
		std::string line = std::string(json) + "\n";
		DWORD written = 0;
		WriteFile(g_pipe_out, line.data(), (DWORD)line.size(), &written, nullptr);
		return;
	}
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
		auto read_line = [](std::string &line) -> bool {
			if (g_pipe_in == INVALID_HANDLE_VALUE)
				return (bool)std::getline(std::cin, line);
			static std::string buf;
			for (;;) {
				size_t nl = buf.find('\n');
				if (nl != std::string::npos) {
					line = buf.substr(0, nl);
					buf.erase(0, nl + 1);
					return true;
				}
				char chunk[4096];
				DWORD got = 0;
				if (!ReadFile(g_pipe_in, chunk, sizeof(chunk), &got, nullptr) || got == 0)
					return false; // 앱이 파이프를 닫음
				buf.append(chunk, got);
			}
		};
		std::string line;
		while (read_line(line)) {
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
