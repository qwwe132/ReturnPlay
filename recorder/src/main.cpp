// ReturnPlay 녹화 헬퍼 (returnplay-recorder.exe)
//
// libobs 를 내장해 OBS 설치 없이 리플레이 버퍼를 돌린다. 앱(일렉트론)이 자식 프로세스로 띄우고
// stdin/stdout 한 줄 JSON 으로 조종한다 (ipc.h 참고). 앱이 죽어 stdin 이 닫히면 정리하고 종료한다.
//
// 명령줄 시험:
//   returnplay-recorder.exe --dir D:\ReplayHelperTest --seconds 30 --autostart
//   (실행 중 입력: save / status / shot / stop / start / quit)
//
// 이 프로그램은 GPL-2.0-or-later 입니다 (LICENSE). OBS Studio 의 libobs 와 플러그인을 사용합니다.

#include "ipc.h"
#include "jpeg.h"
#include "recorder.h"

#include <windows.h>
#include <shlobj.h>
#include <io.h>
#include <fcntl.h>

#include <chrono>
#include <condition_variable>
#include <cstdarg>
#include <cstdio>
#include <deque>
#include <filesystem>
#include <functional>
#include <mutex>
#include <string>
#include <vector>

#include <util/base.h>

static const char *kVersion = "0.1.0";

// 노트북(내장 + 외장 그래픽): 드라이버에 이 exe 를 고성능(외장) GPU 로 돌려 달라고 알린다.
// 게임은 보통 외장 GPU 에서 도는데 녹화가 내장 GPU 에서 돌면 매 프레임 GPU 사이 복사가 생겨 게임이 버벅인다
extern "C" {
__declspec(dllexport) DWORD NvOptimusEnablement = 1;
__declspec(dllexport) int AmdPowerXpressRequestHighPerformance = 1;
}

// ---------------------------------------------------------------- 메인 스레드 작업 큐

static std::mutex g_q_mutex;
static std::condition_variable g_q_cv;
static std::deque<std::function<void()>> g_queue;

static void post(std::function<void()> fn)
{
	{
		std::lock_guard<std::mutex> lock(g_q_mutex);
		g_queue.push_back(std::move(fn));
	}
	g_q_cv.notify_one();
}

// ---------------------------------------------------------------- 로그

static std::mutex g_log_mutex;
static FILE *g_log_file = nullptr;
static bool g_verbose = false;

static void log_handler(int lvl, const char *fmt, va_list args, void *)
{
	char buf[8192];
	vsnprintf(buf, sizeof(buf), fmt, args);
	const char *tag = lvl <= LOG_ERROR ? "error" : lvl <= LOG_WARNING ? "warning" : lvl <= LOG_INFO ? "info" : "debug";
	std::lock_guard<std::mutex> lock(g_log_mutex);
	if (g_log_file && lvl <= LOG_INFO) {
		SYSTEMTIME t;
		GetLocalTime(&t);
		fprintf(g_log_file, "%02d:%02d:%02d.%03d [%s] %s\n", t.wHour, t.wMinute, t.wSecond, t.wMilliseconds, tag,
			buf);
		fflush(g_log_file);
	}
	if (lvl <= LOG_WARNING || (g_verbose && lvl <= LOG_INFO))
		fprintf(stderr, "[%s] %s\n", tag, buf);
}

// ---------------------------------------------------------------- 유틸

static std::string to_utf8(const std::wstring &w)
{
	if (w.empty())
		return {};
	int n = WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), nullptr, 0, nullptr, nullptr);
	std::string s(n, '\0');
	WideCharToMultiByte(CP_UTF8, 0, w.c_str(), (int)w.size(), s.data(), n, nullptr, nullptr);
	return s;
}

static std::wstring to_wide(const std::string &s)
{
	if (s.empty())
		return {};
	int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), nullptr, 0);
	std::wstring w(n, L'\0');
	MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), w.data(), n);
	return w;
}

static std::string exe_dir()
{
	wchar_t path[MAX_PATH * 2];
	GetModuleFileNameW(nullptr, path, MAX_PATH * 2);
	std::filesystem::path p(path);
	std::string s = to_utf8(p.parent_path().wstring());
	for (char &c : s)
		if (c == '\\')
			c = '/';
	return s;
}

static std::string local_appdata_dir()
{
	PWSTR p = nullptr;
	std::string out;
	if (SUCCEEDED(SHGetKnownFolderPath(FOLDERID_LocalAppData, 0, nullptr, &p)))
		out = to_utf8(p);
	CoTaskMemFree(p);
	return out + "/ReturnPlay/recorder";
}

// ---------------------------------------------------------------- 상태

struct PendingShot {
	long long id;
	bool cli;
	uint32_t w, h;
	int quality;
	std::chrono::steady_clock::time_point deadline;
};

static Recorder g_rec;
static std::deque<std::pair<long long, bool>> g_pending_saves; // (요청 id, 명령줄 여부)
static std::vector<PendingShot> g_pending_shots;
static bool g_quit = false;
static int g_meter_interval_ms = 1000;
static bool g_elevated = false;

// 명령줄 한 단어 명령은 id 가 없으므로 결과를 "result" 알림으로 보여 준다
static void respond(long long id, bool cli, const char *cmd, obs_data_t *fields = nullptr)
{
	if (id >= 0) {
		ipc::reply_ok(id, fields);
	} else if (cli) {
		obs_data_t *d = obs_data_create();
		obs_data_set_string(d, "cmd", cmd);
		if (fields)
			obs_data_apply(d, fields);
		ipc::event("result", d);
		obs_data_release(d);
	}
}

static void emit_status()
{
	obs_data_t *d = obs_data_create();
	g_rec.fill_status(d);
	ipc::event("status", d);
	obs_data_release(d);
}

// ---------------------------------------------------------------- 명령 처리 (메인 스레드)

static void handle(obs_data_t *req)
{
	std::string cmd = obs_data_get_string(req, "cmd");
	long long id = obs_data_has_user_value(req, "id") ? obs_data_get_int(req, "id") : -1;
	bool cli = obs_data_get_bool(req, "cli");
	std::string err;

	if (cmd == "configure") {
		RecorderConfig cfg = g_rec.config();
		obs_data_t *c = obs_data_get_obj(req, "config");
		if (c) {
			cfg.load(c);
			obs_data_release(c);
		}
		if (!g_rec.configure(cfg, err))
			return ipc::reply_error(id, err);
		respond(id, cli, cmd.c_str());
		emit_status();
	} else if (cmd == "start_buffer") {
		if (!g_rec.start_buffer(err))
			return ipc::reply_error(id, err);
		obs_data_t *d = obs_data_create();
		obs_data_set_string(d, "encoder", g_rec.encoder_id().c_str());
		respond(id, cli, cmd.c_str(), d);
		obs_data_release(d);
		emit_status();
	} else if (cmd == "volumes") {
		// 소리 크기는 리플레이 버퍼가 켜져 있어도 바로 바꾼다 (configure 는 버퍼가 꺼져 있을 때만 됨)
		RecorderConfig c = g_rec.config();
		auto pct = [req](const char *k, int cur) { return obs_data_has_user_value(req, k) ? (int)obs_data_get_int(req, k) : cur; };
		g_rec.set_volumes(pct("game_volume", c.game_volume), pct("other_volume", c.other_volume), pct("mic_volume", c.mic_volume),
				  pct("mic_gate_db", c.mic_gate_db));
		respond(id, cli, cmd.c_str());
	} else if (cmd == "stop_buffer") {
		// 정지는 시작만 하고 바로 답한다. 실제로 멈추면 buffer_stopped 알림이 간다 (stopping = 그 알림이 올지)
		bool was_active = g_rec.buffer_active();
		g_rec.stop_buffer();
		obs_data_t *d = obs_data_create();
		obs_data_set_bool(d, "stopping", was_active);
		respond(id, cli, cmd.c_str(), d);
		obs_data_release(d);
	} else if (cmd == "save") {
		if (!g_rec.save(err))
			return ipc::reply_error(id, err);
		// 앱은 저장을 한 번에 하나씩 보낸다. 남아 있는 것은 저장 실패로 saved 가 안 와서 응답을 못 받은 옛 요청이다 —
		// 그대로 두면 이번 저장의 응답을 옛 요청이 가져가 그 뒤 응답이 계속 한 칸씩 밀린다
		for (auto &[old_id, old_cli] : g_pending_saves)
			ipc::reply_error(old_id, "저장이 끝났다는 알림을 받지 못했습니다");
		g_pending_saves.clear();
		g_pending_saves.emplace_back(id, cli); // 응답은 저장이 끝난 뒤 (경로 포함)
	} else if (cmd == "screenshot") {
		PendingShot s;
		s.id = id;
		s.cli = cli;
		s.w = obs_data_has_user_value(req, "width") ? (uint32_t)obs_data_get_int(req, "width") : 1920;
		s.h = obs_data_has_user_value(req, "height") ? (uint32_t)obs_data_get_int(req, "height") : 1080;
		s.quality = obs_data_has_user_value(req, "quality") ? (int)obs_data_get_int(req, "quality") : 80;
		if (s.w == 0 || s.h == 0 || s.w > 16384 || s.h > 16384)
			return ipc::reply_error(id, "스크린샷 크기가 잘못됐습니다");
		s.deadline = std::chrono::steady_clock::now() + std::chrono::seconds(3);
		g_pending_shots.push_back(s);
	} else if (cmd == "stop_frames") {
		g_rec.stop_frames();
		respond(id, cli, cmd.c_str());
	} else if (cmd == "meters") {
		if (obs_data_has_user_value(req, "interval_ms"))
			g_meter_interval_ms = (int)obs_data_get_int(req, "interval_ms");
		respond(id, cli, cmd.c_str());
	} else if (cmd == "status") {
		obs_data_t *d = obs_data_create();
		g_rec.fill_status(d);
		respond(id, cli, cmd.c_str(), d);
		obs_data_release(d);
	} else if (cmd == "encoders") {
		obs_data_t *d = obs_data_create();
		obs_data_array_t *arr = obs_data_array_create();
		for (auto &e : g_rec.available_video_encoders()) {
			obs_data_t *item = obs_data_create();
			obs_data_set_string(item, "id", e.c_str());
			obs_data_set_string(item, "name", obs_encoder_get_display_name(e.c_str()));
			obs_data_array_push_back(arr, item);
			obs_data_release(item);
		}
		obs_data_set_array(d, "encoders", arr);
		obs_data_array_release(arr);
		respond(id, cli, cmd.c_str(), d);
		obs_data_release(d);
	} else if (cmd == "quit" || cmd == "shutdown") {
		g_quit = true;
		respond(id, cli, cmd.c_str());
	} else {
		ipc::reply_error(id, "알 수 없는 명령: " + cmd);
	}
}

// 대기 중인 스크린샷 요청 처리 (프레임이 올 때까지 매 틱 다시 시도)
static void service_shots()
{
	auto now = std::chrono::steady_clock::now();
	// 한 번에 한 크기만 처리한다 (맨 앞 요청의 크기). 크기가 다른 요청을 번갈아 처리하면 프레임 받기를
	// 서로 다시 켜서 둘 다 프레임을 못 받는다 — 다른 크기는 앞 요청이 끝난 다음 차례에
	const uint32_t cur_w = g_pending_shots.front().w, cur_h = g_pending_shots.front().h;
	for (size_t i = 0; i < g_pending_shots.size();) {
		PendingShot &s = g_pending_shots[i];
		std::vector<uint8_t> bgra;
		uint32_t stride = 0;
		if (s.w != cur_w || s.h != cur_h) {
			if (now > s.deadline) {
				ipc::reply_error(s.id, "프레임을 받지 못했습니다 (시간 초과)");
				g_pending_shots.erase(g_pending_shots.begin() + i);
			} else {
				i++;
			}
		} else if (g_rec.latest_frame(s.w, s.h, bgra, stride)) {
			std::vector<uint8_t> jpg = encode_jpeg_bgra(bgra.data(), s.w, s.h, stride, s.quality);
			if (jpg.empty()) {
				ipc::reply_error(s.id, "JPEG 인코딩 실패");
			} else {
				obs_data_t *d = obs_data_create();
				obs_data_set_int(d, "width", s.w);
				obs_data_set_int(d, "height", s.h);
				// 최소화된 게임 창의 화면은 마지막 장면에서 멈춰 있다 — 앱이 이 프레임을 감지에 쓰지 않게 알린다
				obs_data_set_bool(d, "game_minimized", g_rec.game_minimized());
				if (s.cli) {
					// 명령줄: 파일로 저장하고 경로만 보여 준다
					std::string path = g_rec.config().output_dir + "/screenshot.jpg";
					FILE *f = _wfopen(to_wide(path).c_str(), L"wb");
					if (f) {
						fwrite(jpg.data(), 1, jpg.size(), f);
						fclose(f);
					}
					obs_data_set_string(d, "path", path.c_str());
				} else {
					std::string b64 = "data:image/jpeg;base64," + base64_encode(jpg);
					obs_data_set_string(d, "data_url", b64.c_str());
				}
				respond(s.id, s.cli, "screenshot", d);
				obs_data_release(d);
			}
			g_pending_shots.erase(g_pending_shots.begin() + i);
		} else if (now > s.deadline) {
			ipc::reply_error(s.id, "프레임을 받지 못했습니다 (시간 초과)");
			g_pending_shots.erase(g_pending_shots.begin() + i);
		} else {
			i++;
		}
	}
}

// ---------------------------------------------------------------- libobs 콜백 → 메인 스레드

static void on_saved(void *, const std::string &path)
{
	post([path]() {
		obs_data_t *d = obs_data_create();
		obs_data_set_string(d, "path", path.c_str());
		if (!g_pending_saves.empty()) {
			auto [id, cli] = g_pending_saves.front();
			g_pending_saves.pop_front();
			// 바로 다음 저장이 먹싱을 시작했으면 OBS 가 경로를 주지 않는다 — 빈 경로를 성공으로 답하지 않는다
			if (path.empty())
				ipc::reply_error(id, "저장된 파일 경로를 받지 못했습니다");
			else
				respond(id, cli, "save", d);
		}
		ipc::event("saved", d);
		obs_data_release(d);
	});
}

static void on_stopped(void *, int code, const std::string &error)
{
	post([code, error]() {
		// OBS 는 인코더 정리가 끝나기 전에 stop 신호를 낸다. 출력이 실제로 꺼진 뒤에 알려야
		// 앱이 이어 보내는 configure 가 거부되지 않고, 아래 status 에도 꺼진 상태가 실린다
		g_rec.wait_buffer_stopped(3000);
		obs_data_t *d = obs_data_create();
		obs_data_set_int(d, "code", code);
		obs_data_set_string(d, "error", error.c_str());
		ipc::event("buffer_stopped", d);
		obs_data_release(d);
		for (auto &[id, cli] : g_pending_saves)
			ipc::reply_error(id, "저장 전에 리플레이 버퍼가 멈췄습니다");
		g_pending_saves.clear();
		emit_status();
	});
}

static void on_hooked(void *, bool hooked, const std::string &exe)
{
	post([hooked, exe]() {
		obs_data_t *d = obs_data_create();
		obs_data_set_bool(d, "hooked", hooked);
		obs_data_set_string(d, "exe", exe.c_str());
		ipc::event("capture", d);
		obs_data_release(d);
	});
}

// 메인 스레드에서 불림 (configure·tick 안)
static void on_capture_changed(void *, const std::string &active, const std::string &reason)
{
	obs_data_t *d = obs_data_create();
	obs_data_set_string(d, "active", active.c_str());
	obs_data_set_string(d, "reason", reason.c_str());
	ipc::event("capture_changed", d);
	obs_data_release(d);
	emit_status();
}

static BOOL WINAPI ctrl_handler(DWORD)
{
	post([]() { g_quit = true; });
	return TRUE;
}

// ---------------------------------------------------------------- main

static void print_usage()
{
	fprintf(stderr, "returnplay-recorder %s\n"
			"  --game EXE          게임 실행 파일 이름 (기본 EternalReturn.exe)\n"
			"  --capture auto|game|window|monitor  (기본 auto: 게임 → 창 → 모니터 자동 전환)\n"
			"  --hook-timeout N    auto: 후킹 실패로 보는 시간(초, 기본 20)\n"
			"  --black-timeout N   auto: 검은 화면으로 보는 시간(초, 기본 10)\n"
			"  --dir PATH          리플레이 저장 폴더\n"
			"  --seconds N         리플레이 버퍼 길이 (기본 30)\n"
			"  --encoder ID        auto | obs_nvenc_h264_tex | h264_texture_amf | obs_qsv11_v2 | obs_x264\n"
			"  --bitrate KBPS      영상 비트레이트 (기본 20000)\n"
			"  --out WxH           출력 해상도 (기본 1920x1080, native = 모니터 그대로)\n"
			"  --fps N             (기본 60)\n"
			"  --scale WxH         인코더에서만 줄여 녹화 (예: 1280x720, 캔버스는 그대로)\n"
			"  --ext mp4|mkv\n"
			"  --no-game-audio --no-other-audio --no-mic\n"
			"  --mic <장치 id>     녹음할 마이크 (기본 default = 윈도우 기본 장치)\n"
			"  --game-volume N --other-volume N --mic-volume N   소리 크기 %% (기본 100, 0~400, 넘치면 리미터)\n"
			"  --mic-gate dB       마이크 입력 감도: 이보다 작은 소리는 녹음 안 함 (-59~-10, 기본 -60 = 끔)\n"
			"  --list-mics         녹음 장치 목록을 JSON 한 줄로 내고 끝\n"
			"  --autostart         바로 리플레이 버퍼 시작\n"
			"  --verbose           libobs 정보 로그도 stderr 로\n"
			"  --pipe NAME         stdin/stdout 대신 앱이 만든 이름 있는 파이프로 통신\n"
			"  --server-exe PATH   파이프를 만든 프로그램이 이 실행 파일인지 확인\n",
		kVersion);
}

int wmain(int argc, wchar_t **wargv)
{
	SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
	// COM 은 obs_startup 이 이 스레드에서 초기화한다 (먼저 다른 방식으로 초기화하면 실패함). JPEG(WIC)도 그걸 쓴다.
	// 창 없는(앱용) 빌드는 표준 입출력이 없을 수 있다
	if (_fileno(stdout) >= 0)
		_setmode(_fileno(stdout), _O_BINARY);
	if (_fileno(stdin) >= 0)
		_setmode(_fileno(stdin), _O_BINARY);
	SetConsoleOutputCP(CP_UTF8);
	SetConsoleCtrlHandler(ctrl_handler, TRUE);

	RecorderConfig cfg;
	bool autostart = false;
	std::string pipe_name, server_exe;
	for (int i = 1; i < argc; i++) {
		std::string a = to_utf8(wargv[i]);
		auto next = [&]() -> std::string { return i + 1 < argc ? to_utf8(wargv[++i]) : std::string(); };
		if (a == "--game")
			cfg.game_exe = next();
		else if (a == "--capture")
			cfg.capture = next();
		else if (a == "--hook-timeout")
			cfg.hook_timeout_sec = std::stoi(next());
		else if (a == "--black-timeout")
			cfg.black_timeout_sec = std::stoi(next());
		else if (a == "--pipe")
			pipe_name = next();
		else if (a == "--server-exe")
			server_exe = next();
		else if (a == "--no-foreground-check")
			cfg.require_foreground = false;
		else if (a == "--dir")
			cfg.output_dir = next();
		else if (a == "--seconds")
			cfg.buffer_sec = std::stoi(next());
		else if (a == "--encoder")
			cfg.encoder = next();
		else if (a == "--bitrate")
			cfg.bitrate_kbps = std::stoi(next());
		else if (a == "--fps")
			cfg.fps = (uint32_t)std::stoi(next());
		else if (a == "--ext")
			cfg.extension = next();
		else if (a == "--out") {
			std::string v = next();
			if (v == "native") {
				cfg.out_width = cfg.out_height = 0;
			} else {
				size_t x = v.find('x');
				cfg.out_width = (uint32_t)std::stoi(v.substr(0, x));
				cfg.out_height = (uint32_t)std::stoi(v.substr(x + 1));
			}
		} else if (a == "--scale") {
			std::string v = next();
			size_t x = v.find('x');
			cfg.scale_width = (uint32_t)std::stoi(v.substr(0, x));
			cfg.scale_height = (uint32_t)std::stoi(v.substr(x + 1));
		} else if (a == "--no-other-audio" || a == "--no-desktop")
			cfg.other_audio = false;
		else if (a == "--no-mic")
			cfg.mic_audio = false;
		else if (a == "--mic")
			cfg.mic_device = next();
		else if (a == "--game-volume")
			cfg.game_volume = std::stoi(next());
		else if (a == "--other-volume")
			cfg.other_volume = std::stoi(next());
		else if (a == "--mic-volume")
			cfg.mic_volume = std::stoi(next());
		else if (a == "--mic-gate")
			cfg.mic_gate_db = std::stoi(next());
		else if (a == "--no-game-audio")
			cfg.game_audio = false;
		else if (a == "--autostart")
			autostart = true;
		else if (a == "--verbose")
			g_verbose = true;
		else if (a == "--list-mics") {
			// 설정 화면용 마이크 목록을 한 줄 JSON 으로 내고 끝 (libobs 는 켜지 않음)
			CoInitializeEx(nullptr, COINIT_MULTITHREADED);
			obs_data_t *d = obs_data_create();
			obs_data_array_t *arr = obs_data_array_create();
			for (const MicDevice &m : list_mic_devices()) {
				obs_data_t *it = obs_data_create();
				obs_data_set_string(it, "id", m.id.c_str());
				obs_data_set_string(it, "name", m.name.c_str());
				obs_data_set_bool(it, "default", m.is_default);
				obs_data_array_push_back(arr, it);
				obs_data_release(it);
			}
			obs_data_set_array(d, "mics", arr);
			const char *json = obs_data_get_json(d);
			DWORD written = 0;
			std::string line = std::string(json ? json : "{}") + "\n";
			WriteFile(GetStdHandle(STD_OUTPUT_HANDLE), line.data(), (DWORD)line.size(), &written, nullptr);
			obs_data_array_release(arr);
			obs_data_release(d);
			CoUninitialize();
			return 0;
		} else if (a == "--help" || a == "-h") {
			print_usage();
			return 0;
		} else {
			fprintf(stderr, "알 수 없는 옵션: %s\n", a.c_str());
			print_usage();
			return 2;
		}
	}

	// 로그 파일: %LOCALAPPDATA%/ReturnPlay/recorder/logs
	std::string data_dir = local_appdata_dir();
	std::filesystem::create_directories(std::filesystem::path(to_wide(data_dir + "/logs")));
	{
		SYSTEMTIME t;
		GetLocalTime(&t);
		char name[64];
		snprintf(name, sizeof(name), "/logs/recorder-%04d%02d%02d-%02d%02d%02d.txt", t.wYear, t.wMonth, t.wDay,
			 t.wHour, t.wMinute, t.wSecond);
		g_log_file = _wfopen(to_wide(data_dir + name).c_str(), L"w");
	}
	base_set_log_handler(log_handler, nullptr);

	if (!pipe_name.empty()) {
		std::string perr;
		if (!ipc::use_pipes(pipe_name, server_exe, perr)) {
			blog(LOG_ERROR, "[recorder] %s", perr.c_str());
			if (g_log_file)
				fclose(g_log_file);
			return 3;
		}
		blog(LOG_INFO, "[recorder] 파이프 연결됨: %s", pipe_name.c_str());
	}
	{
		BOOL elevated = FALSE;
		HANDLE tok = nullptr;
		if (OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &tok)) {
			TOKEN_ELEVATION te = {};
			DWORD len = 0;
			if (GetTokenInformation(tok, TokenElevation, &te, sizeof(te), &len))
				elevated = te.TokenIsElevated;
			CloseHandle(tok);
		}
		g_elevated = elevated != FALSE;
		blog(LOG_INFO, "[recorder] 관리자 권한: %s", g_elevated ? "예" : "아니오");
	}

	g_rec.on_saved = on_saved;
	g_rec.on_stopped = on_stopped;
	g_rec.on_hooked = on_hooked;
	g_rec.on_capture_changed = on_capture_changed;

	// 영상 해상도·fps 는 시작할 때 정해지므로 명령줄 설정을 먼저 넣는다
	std::string err;
	g_rec.set_initial_config(cfg);
	if (!g_rec.startup(exe_dir(), data_dir + "/plugin_config", err)) {
		ipc::reply_error(-1, "시작 실패: " + err);
		return 1;
	}

	{
		obs_data_t *d = obs_data_create();
		obs_data_set_string(d, "version", kVersion);
		obs_data_set_string(d, "obs_version", obs_get_version_string());
		obs_data_set_bool(d, "elevated", g_elevated);
		obs_data_set_int(d, "base_width", g_rec.base_width());
		obs_data_set_int(d, "base_height", g_rec.base_height());
		obs_data_array_t *arr = obs_data_array_create();
		for (auto &e : g_rec.available_video_encoders()) {
			obs_data_t *item = obs_data_create();
			obs_data_set_string(item, "id", e.c_str());
			obs_data_array_push_back(arr, item);
			obs_data_release(item);
		}
		obs_data_set_array(d, "encoders", arr);
		obs_data_array_release(arr);
		ipc::event("ready", d);
		obs_data_release(d);
	}

	// 앱이 띄운 경우(파이프)는 ready 직후 앱이 configure 를 보내므로 여기서 캡처를 미리 만들지 않는다
	if (!pipe_name.empty()) {
	} else if (!g_rec.configure(cfg, err)) {
		ipc::reply_error(-1, "설정 실패: " + err);
	} else if (autostart) {
		if (!g_rec.start_buffer(err))
			ipc::reply_error(-1, err);
		emit_status();
	}

	// 콘솔에서 직접 돌릴 때는 음량 줄이 화면을 덮지 않게 5초마다
	if (GetFileType(GetStdHandle(STD_INPUT_HANDLE)) == FILE_TYPE_CHAR)
		g_meter_interval_ms = 5000;

	ipc::start_reader([](obs_data_t *req) {
		post([req]() {
			handle(req);
			obs_data_release(req);
		});
	});

	auto last_meter = std::chrono::steady_clock::now();
	while (!g_quit) {
		std::deque<std::function<void()>> work;
		{
			std::unique_lock<std::mutex> lock(g_q_mutex);
			g_q_cv.wait_for(lock, std::chrono::milliseconds(50), [] { return !g_queue.empty(); });
			work.swap(g_queue);
		}
		for (auto &fn : work)
			fn();
		if (!g_pending_shots.empty())
			service_shots();
		g_rec.tick();

		auto now = std::chrono::steady_clock::now();
		if (g_meter_interval_ms > 0 &&
		    now - last_meter >= std::chrono::milliseconds(g_meter_interval_ms)) {
			last_meter = now;
			obs_data_t *d = obs_data_create();
			obs_data_t *m = obs_data_create();
			g_rec.take_meters(m);
			obs_data_set_obj(d, "sources", m);
			obs_data_release(m);
			obs_data_set_bool(d, "game_elevated", g_rec.game_elevated());
			ipc::event("meters", d);
			obs_data_release(d);
		}
	}

	g_rec.shutdown();
	ipc::event("exit");
	if (g_log_file)
		fclose(g_log_file);
	return 0;
}
