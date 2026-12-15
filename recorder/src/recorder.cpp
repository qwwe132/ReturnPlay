#include "recorder.h"
#include "exclude_audio.h"
#include "gain_limiter.h"

#include <windows.h>
#include <dxgi1_6.h>
#include <tlhelp32.h>
#include <initguid.h>
#include <mmdeviceapi.h>
#include <functiondiscoverykeys_devpkey.h>

#include <algorithm>
#include <cmath>
#include <cstring>
#include <type_traits>

// ---------------------------------------------------------------- 그래픽카드 고르기

struct AdapterPick {
	uint32_t index = 0;
	std::string name;
	uint32_t vendor = 0;
};

static std::string narrow(const wchar_t *w)
{
	int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, nullptr, 0, nullptr, nullptr);
	std::string s(n > 0 ? n - 1 : 0, '\0');
	if (n > 1)
		WideCharToMultiByte(CP_UTF8, 0, w, -1, s.data(), n, nullptr, nullptr);
	return s;
}

// 고성능 GPU(노트북이면 외장)를 골라 libobs 가 쓰는 EnumAdapters1 순번으로 돌려준다.
// 데스크톱(모니터가 외장에 꽂힘)은 보통 예전과 같은 0번. 못 고르면 0번
static AdapterPick pick_adapter()
{
	AdapterPick pick;
	IDXGIFactory1 *f1 = nullptr;
	if (FAILED(CreateDXGIFactory1(__uuidof(IDXGIFactory1), (void **)&f1)) || !f1)
		return pick;

	LUID want = {};
	bool have_want = false;
	IDXGIFactory6 *f6 = nullptr;
	if (SUCCEEDED(f1->QueryInterface(__uuidof(IDXGIFactory6), (void **)&f6)) && f6) {
		IDXGIAdapter1 *a = nullptr;
		if (SUCCEEDED(f6->EnumAdapterByGpuPreference(0, DXGI_GPU_PREFERENCE_HIGH_PERFORMANCE, __uuidof(IDXGIAdapter1), (void **)&a)) && a) {
			DXGI_ADAPTER_DESC1 d;
			if (SUCCEEDED(a->GetDesc1(&d)) && !(d.Flags & DXGI_ADAPTER_FLAG_SOFTWARE)) {
				want = d.AdapterLuid;
				have_want = true;
			}
			a->Release();
		}
		f6->Release();
	}

	bool found = false;
	IDXGIAdapter1 *a = nullptr;
	for (UINT i = 0; f1->EnumAdapters1(i, &a) != DXGI_ERROR_NOT_FOUND; i++) {
		DXGI_ADAPTER_DESC1 d;
		if (SUCCEEDED(a->GetDesc1(&d))) {
			std::string name = narrow(d.Description);
			blog(LOG_INFO, "[recorder] 그래픽카드 %u: %s (제조사 %04x, 전용 메모리 %llu MB%s)", i, name.c_str(), d.VendorId,
			     (unsigned long long)(d.DedicatedVideoMemory >> 20), (d.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) ? ", 소프트웨어" : "");
			bool match = have_want && d.AdapterLuid.LowPart == want.LowPart && d.AdapterLuid.HighPart == want.HighPart;
			if (i == 0 || (match && !found)) {
				pick.index = i;
				pick.name = name;
				pick.vendor = d.VendorId;
				if (match)
					found = true;
			}
		}
		a->Release();
	}
	f1->Release();
	return pick;
}

// ---------------------------------------------------------------- 설정

void RecorderConfig::load(obs_data_t *d)
{
	auto str = [d](const char *k, std::string &v) {
		if (obs_data_has_user_value(d, k))
			v = obs_data_get_string(d, k);
	};
	auto num = [d](const char *k, auto &v) {
		if (obs_data_has_user_value(d, k))
			v = (std::remove_reference_t<decltype(v)>)obs_data_get_int(d, k);
	};
	auto flag = [d](const char *k, bool &v) {
		if (obs_data_has_user_value(d, k))
			v = obs_data_get_bool(d, k);
	};
	str("game_exe", game_exe);
	str("capture", capture);
	flag("skip_window", skip_window);
	num("hook_timeout_sec", hook_timeout_sec);
	num("black_timeout_sec", black_timeout_sec);
	flag("require_foreground", require_foreground);
	str("output_dir", output_dir);
	str("extension", extension);
	num("buffer_sec", buffer_sec);
	num("max_size_mb", max_size_mb);
	num("out_width", out_width);
	num("out_height", out_height);
	num("fps", fps);
	num("scale_width", scale_width);
	num("scale_height", scale_height);
	str("encoder", encoder);
	num("bitrate_kbps", bitrate_kbps);
	num("keyint_sec", keyint_sec);
	num("audio_bitrate_kbps", audio_bitrate_kbps);
	flag("game_audio", game_audio);
	flag("other_audio", other_audio);
	flag("mic_audio", mic_audio);
	str("mic_device", mic_device);
	flag("mic_mono", mic_mono);
	num("game_volume", game_volume);
	num("other_volume", other_volume);
	num("mic_volume", mic_volume);
	num("mic_gate_db", mic_gate_db);
	for (int *v : {&game_volume, &other_volume, &mic_volume})
		*v = std::clamp(*v, 0, 400);
	mic_gate_db = std::clamp(mic_gate_db, -100, -10);
}

void RecorderConfig::save(obs_data_t *d) const
{
	obs_data_set_string(d, "game_exe", game_exe.c_str());
	obs_data_set_string(d, "capture", capture.c_str());
	obs_data_set_bool(d, "skip_window", skip_window);
	obs_data_set_int(d, "hook_timeout_sec", hook_timeout_sec);
	obs_data_set_int(d, "black_timeout_sec", black_timeout_sec);
	obs_data_set_bool(d, "require_foreground", require_foreground);
	obs_data_set_string(d, "output_dir", output_dir.c_str());
	obs_data_set_string(d, "extension", extension.c_str());
	obs_data_set_int(d, "buffer_sec", buffer_sec);
	obs_data_set_int(d, "max_size_mb", max_size_mb);
	obs_data_set_int(d, "out_width", out_width);
	obs_data_set_int(d, "out_height", out_height);
	obs_data_set_int(d, "fps", fps);
	obs_data_set_int(d, "scale_width", scale_width);
	obs_data_set_int(d, "scale_height", scale_height);
	obs_data_set_string(d, "encoder", encoder.c_str());
	obs_data_set_int(d, "bitrate_kbps", bitrate_kbps);
	obs_data_set_int(d, "keyint_sec", keyint_sec);
	obs_data_set_int(d, "audio_bitrate_kbps", audio_bitrate_kbps);
	obs_data_set_bool(d, "game_audio", game_audio);
	obs_data_set_bool(d, "other_audio", other_audio);
	obs_data_set_bool(d, "mic_audio", mic_audio);
	obs_data_set_string(d, "mic_device", mic_device.c_str());
	obs_data_set_bool(d, "mic_mono", mic_mono);
	obs_data_set_int(d, "game_volume", game_volume);
	obs_data_set_int(d, "other_volume", other_volume);
	obs_data_set_int(d, "mic_volume", mic_volume);
	obs_data_set_int(d, "mic_gate_db", mic_gate_db);
}

// ---------------------------------------------------------------- 시작·종료

static const char *const kModules[] = {"win-capture", "win-wasapi", "obs-ffmpeg", "obs-nvenc", "obs-x264", "obs-qsv11"};

// OBS 창 문자열 형식 "제목:클래스:exe" — 제목·클래스를 비우고 exe 로만 찾게 한다 (priority 2 = exe 우선)
static std::string obs_encode(const std::string &v)
{
	std::string enc;
	for (char c : v)
		enc += c == '#' ? std::string("#22") : c == ':' ? std::string("#3A") : std::string(1, c);
	return enc;
}

static std::string window_by_exe(const std::string &exe)
{
	return "::" + obs_encode(exe);
}

static std::string to_utf8w(const wchar_t *w)
{
	int n = WideCharToMultiByte(CP_UTF8, 0, w, -1, nullptr, 0, nullptr, nullptr);
	std::string s(n > 0 ? n - 1 : 0, '\0');
	if (n > 1)
		WideCharToMultiByte(CP_UTF8, 0, w, -1, s.data(), n, nullptr, nullptr);
	return s;
}

// 찾은 창의 "제목:클래스:exe" — OBS 설정 창이 저장하는 것과 같은 형식. 창이 없으면 exe 만
static std::string window_string(HWND hwnd, const std::string &exe)
{
	if (!hwnd)
		return window_by_exe(exe);
	wchar_t title[512] = {}, cls[256] = {};
	GetWindowTextW(hwnd, title, 512);
	GetClassNameW(hwnd, cls, 256);
	return obs_encode(to_utf8w(title)) + ":" + obs_encode(to_utf8w(cls)) + ":" + obs_encode(exe);
}
static const int kPriorityExe = 2; // WINDOW_PRIORITY_EXE

static HWND find_window_by_exe(const std::string &exe);

// 창의 프로세스가 관리자 권한(상승)인지. 일반 권한에서는 상승된 프로세스의 토큰을 못 열므로 "접근 거부" 도 상승으로 본다
static bool window_process_elevated(HWND hwnd)
{
	DWORD pid = 0;
	GetWindowThreadProcessId(hwnd, &pid);
	if (!pid)
		return false;
	HANDLE proc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
	if (!proc)
		return GetLastError() == ERROR_ACCESS_DENIED;
	bool elevated = false;
	HANDLE token = nullptr;
	if (OpenProcessToken(proc, TOKEN_QUERY, &token)) {
		TOKEN_ELEVATION te = {};
		DWORD len = 0;
		if (GetTokenInformation(token, TokenElevation, &te, sizeof(te), &len))
			elevated = te.TokenIsElevated != 0;
		CloseHandle(token);
	} else {
		elevated = GetLastError() == ERROR_ACCESS_DENIED;
	}
	CloseHandle(proc);
	return elevated;
}

// 이 헬퍼가 관리자 권한(상승)으로 도는지. 일반 권한 헬퍼는 관리자 권한 게임에 게임 캡처 후킹을 못 한다
static bool self_elevated()
{
	HANDLE token = nullptr;
	if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token))
		return false;
	TOKEN_ELEVATION te = {};
	DWORD len = 0;
	bool elevated = GetTokenInformation(token, TokenElevation, &te, sizeof(te), &len) && te.TokenIsElevated;
	CloseHandle(token);
	return elevated;
}

// ---------------------------------------------------------------- OBS 게임 캡처 감지
// 게임 하나에 게임 캡처(후킹)는 한 프로그램만 된다 — 파이프 CaptureHook_Pipe<게임 PID> 를 인스턴스 1개로 만들어서
// 나중에 시도한 쪽은 init_pipe 실패. 사용자가 OBS 로 이 게임을 게임 캡처하고 있으면 헬퍼가 창 캡처로 비켜 준다.

static bool ieq_suffix(const std::string &s, const std::string &suffix)
{
	if (s.size() < suffix.size())
		return false;
	return _stricmp(s.c_str() + (s.size() - suffix.size()), suffix.c_str()) == 0;
}

static bool obs_process_running()
{
	HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
	if (snap == INVALID_HANDLE_VALUE)
		return false;
	PROCESSENTRY32W pe;
	pe.dwSize = sizeof(pe);
	bool found = false;
	for (BOOL ok = Process32FirstW(snap, &pe); ok && !found; ok = Process32NextW(snap, &pe))
		found = _wcsicmp(pe.szExeFile, L"obs64.exe") == 0 || _wcsicmp(pe.szExeFile, L"obs32.exe") == 0;
	CloseHandle(snap);
	return found;
}

static bool read_file(const std::wstring &path, std::string &out)
{
	FILE *f = _wfopen(path.c_str(), L"rb");
	if (!f)
		return false;
	char buf[65536];
	size_t n;
	out.clear();
	while ((n = fread(buf, 1, sizeof(buf), f)) > 0)
		out.append(buf, n);
	fclose(f);
	if (out.size() >= 3 && (unsigned char)out[0] == 0xEF && (unsigned char)out[1] == 0xBB && (unsigned char)out[2] == 0xBF)
		out.erase(0, 3);
	return true;
}

static std::wstring to_wide(const std::string &s)
{
	int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), -1, nullptr, 0);
	std::wstring w(n > 0 ? n - 1 : 0, L'\0');
	if (n > 1)
		MultiByteToWideChar(CP_UTF8, 0, s.c_str(), -1, w.data(), n);
	return w;
}

// ini 의 [Basic] SceneCollectionFile 값 (OBS 31 부터 user.ini, 그 전은 global.ini)
static std::string obs_scene_collection_file(const std::wstring &obs_dir)
{
	for (const wchar_t *ini : {L"user.ini", L"global.ini"}) {
		std::string text;
		if (!read_file(obs_dir + L"\\" + ini, text))
			continue;
		bool basic = false;
		size_t pos = 0;
		while (pos < text.size()) {
			size_t end = text.find('\n', pos);
			std::string line = text.substr(pos, end == std::string::npos ? std::string::npos : end - pos);
			pos = end == std::string::npos ? text.size() : end + 1;
			while (!line.empty() && (line.back() == '\r' || line.back() == ' '))
				line.pop_back();
			if (!line.empty() && line[0] == '[') {
				basic = line == "[Basic]";
				continue;
			}
			const char *key = "SceneCollectionFile=";
			if (basic && line.rfind(key, 0) == 0 && line.size() > strlen(key))
				return line.substr(strlen(key));
		}
	}
	return "";
}

// 켜진 OBS 가 이 게임을 게임 캡처하려 하는지. why 에 판단 근거.
// OBS 가 안 켜져 있으면 false. 켜져 있는데 설정을 못 읽으면(포터블 등) 안전하게 true.
static bool obs_wants_game_capture(const std::string &game_exe, std::string &why)
{
	if (!obs_process_running()) {
		why.clear();
		return false;
	}
	wchar_t appdata[MAX_PATH] = {};
	if (!GetEnvironmentVariableW(L"APPDATA", appdata, MAX_PATH)) {
		why = "OBS 켜짐 (설정 위치 모름)";
		return true;
	}
	std::wstring obs_dir = std::wstring(appdata) + L"\\obs-studio";
	std::string file = obs_scene_collection_file(obs_dir);
	if (file.empty()) {
		why = "OBS 켜짐 (장면 모음 설정 못 읽음)";
		return true;
	}
	if (!ieq_suffix(file, ".json"))
		file += ".json";
	std::string json;
	if (!read_file(obs_dir + L"\\basic\\scenes\\" + to_wide(file), json)) {
		why = "OBS 켜짐 (장면 모음 파일 못 읽음: " + file + ")";
		return true;
	}
	obs_data_t *d = obs_data_create_from_json(json.c_str());
	if (!d) {
		why = "OBS 켜짐 (장면 모음 파일 해석 실패)";
		return true;
	}
	bool wants = false;
	obs_data_array_t *sources = obs_data_get_array(d, "sources");
	size_t count = sources ? obs_data_array_count(sources) : 0;
	for (size_t i = 0; i < count && !wants; i++) {
		obs_data_t *src = obs_data_array_item(sources, i);
		if (strcmp(obs_data_get_string(src, "id"), "game_capture") == 0 &&
		    (!obs_data_has_user_value(src, "enabled") || obs_data_get_bool(src, "enabled"))) {
			obs_data_t *s = obs_data_get_obj(src, "settings");
			// 저장 안 된 값은 OBS 기본값: capture_mode = any_fullscreen (아무 전체화면 = 이 게임도 잡음)
			std::string mode = s && obs_data_has_user_value(s, "capture_mode") ? obs_data_get_string(s, "capture_mode")
											: "any_fullscreen";
			std::string window = s ? obs_data_get_string(s, "window") : "";
			if (mode != "window" || ieq_suffix(window, ":" + obs_encode(game_exe))) {
				wants = true;
				why = std::string("OBS 게임 캡처 \"") + obs_data_get_string(src, "name") + "\" (" + mode + ")";
			}
			obs_data_release(s);
		}
		obs_data_release(src);
	}
	obs_data_array_release(sources);
	obs_data_release(d);
	if (!wants)
		why = "OBS 켜짐, 이 게임 게임 캡처 없음";
	return wants;
}

static std::string device_id(IMMDevice *dev)
{
	LPWSTR wid = nullptr;
	if (FAILED(dev->GetId(&wid)))
		return "";
	std::string id = to_utf8w(wid);
	CoTaskMemFree(wid);
	return id;
}

static std::string device_name(IMMDevice *dev)
{
	std::string name;
	IPropertyStore *props = nullptr;
	if (SUCCEEDED(dev->OpenPropertyStore(STGM_READ, &props))) {
		PROPVARIANT v;
		PropVariantInit(&v);
		if (SUCCEEDED(props->GetValue(PKEY_Device_FriendlyName, &v)) && v.vt == VT_LPWSTR)
			name = to_utf8w(v.pwszVal);
		PropVariantClear(&v);
		props->Release();
	}
	return name;
}

// 윈도우 "기본 장치"(eConsole) 녹음 장치의 id·이름.
// OBS 의 마이크 "default" 는 "기본 통신 장치"(eCommunications)를 써서, 둘을 다르게 둔 PC 에서는 엉뚱한 마이크를 잡는다.
static bool default_capture_device(std::string &id, std::string &name)
{
	IMMDeviceEnumerator *en = nullptr;
	if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, __uuidof(IMMDeviceEnumerator),
				    (void **)&en)))
		return false;
	IMMDevice *dev = nullptr;
	bool ok = false;
	if (SUCCEEDED(en->GetDefaultAudioEndpoint(eCapture, eConsole, &dev))) {
		id = device_id(dev);
		name = device_name(dev);
		ok = !id.empty();
		dev->Release();
	}
	en->Release();
	return ok;
}

// 지금 꽂혀 있는(활성) 녹음 장치인지. 맞으면 name 에 이름
static bool active_capture_device(const std::string &id, std::string &name)
{
	IMMDeviceEnumerator *en = nullptr;
	if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, __uuidof(IMMDeviceEnumerator),
				    (void **)&en)))
		return false;
	IMMDevice *dev = nullptr;
	DWORD state = 0;
	std::wstring wid(id.size() + 1, L'\0');
	wid.resize(MultiByteToWideChar(CP_UTF8, 0, id.c_str(), -1, wid.data(), (int)wid.size()) - 1);
	bool ok = SUCCEEDED(en->GetDevice(wid.c_str(), &dev)) && SUCCEEDED(dev->GetState(&state)) &&
		  state == DEVICE_STATE_ACTIVE;
	if (ok)
		name = device_name(dev);
	if (dev)
		dev->Release();
	en->Release();
	return ok;
}

std::vector<MicDevice> list_mic_devices()
{
	std::vector<MicDevice> out;
	IMMDeviceEnumerator *en = nullptr;
	if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, __uuidof(IMMDeviceEnumerator),
				    (void **)&en)))
		return out;
	std::string def_id, def_name;
	default_capture_device(def_id, def_name);
	IMMDeviceCollection *col = nullptr;
	if (SUCCEEDED(en->EnumAudioEndpoints(eCapture, DEVICE_STATE_ACTIVE, &col))) {
		UINT n = 0;
		col->GetCount(&n);
		for (UINT i = 0; i < n; i++) {
			IMMDevice *dev = nullptr;
			if (FAILED(col->Item(i, &dev)))
				continue;
			MicDevice m;
			m.id = device_id(dev);
			m.name = device_name(dev);
			m.is_default = m.id == def_id;
			if (!m.id.empty())
				out.push_back(m);
			dev->Release();
		}
		col->Release();
	}
	en->Release();
	return out;
}

// 설정의 마이크 장치 → 실제 device_id. "default" 는 윈도우 기본 장치, 고른 장치가 빠져 있으면 기본 장치로 대신 녹음
static std::string resolve_mic(const std::string &setting, std::string &name)
{
	if (setting != "default" && !setting.empty() && active_capture_device(setting, name))
		return setting;
	std::string id;
	if (default_capture_device(id, name)) {
		if (setting != "default" && !setting.empty())
			name += " (고른 마이크가 없어 기본 장치로)";
		return id;
	}
	return "default"; // 못 찾으면 OBS 방식(기본 통신 장치)
}

// 자동(auto) 캡처 순서: 게임 → 창 → 모니터.
// 단 게임 캡처를 못 쓰는 동안(OBS 가 이 게임을 게임 캡처함 / 게임만 관리자 권한) 은 창 캡처로 비켜 있다가,
// 그 이유가 없어지면 게임 캡처로 돌아온다 (Recorder::game_blocked). 후킹 실패·검은 화면으로 넘어간 건 돌아오지 않는다.
static const char *const kAutoCaptureChain[] = {"game", "window", "monitor"};
static const size_t kAutoCaptureCount = sizeof(kAutoCaptureChain) / sizeof(kAutoCaptureChain[0]);
// 게임 캡처를 양보할 때 갈 자리: 보통 창 캡처(1), 창 캡처를 건너뛰는 설정이면 모니터 캡처(2)
static size_t yield_pos(const RecorderConfig &cfg)
{
	return cfg.skip_window ? 2 : 1;
}

// 이 밝기(0~255) 이하 화소만 있으면 검은 화면으로 본다 (압축·감마 오차 여유)
static const int kBlackThreshold = 12;

bool Recorder::startup(const std::string &exe_dir, const std::string &config_dir, std::string &err)
{
	// OBS 는 작업 폴더(bin/64bit) 기준 ../../data/libobs 에서 셰이더 등을 찾는다
	std::wstring wdir(exe_dir.size() + 1, L'\0');
	wdir.resize(MultiByteToWideChar(CP_UTF8, 0, exe_dir.c_str(), -1, wdir.data(), (int)wdir.size()) - 1);
	SetCurrentDirectoryW(wdir.c_str());
	root_dir_ = exe_dir + "/../..";

	if (!obs_startup("ko-KR", config_dir.c_str(), nullptr)) {
		err = "obs_startup 실패";
		return false;
	}

	register_exclude_audio_source();
	register_gain_limiter_filter();

	obs_audio_info ai = {};
	ai.samples_per_sec = 48000;
	ai.speakers = SPEAKERS_STEREO;
	if (!obs_reset_audio(&ai)) {
		err = "오디오 초기화 실패";
		return false;
	}

	// 캔버스 = 주 모니터 해상도 (DPI 인식은 main 에서 켬)
	base_w_ = (uint32_t)GetSystemMetrics(SM_CXSCREEN);
	base_h_ = (uint32_t)GetSystemMetrics(SM_CYSCREEN);
	out_w_ = cfg_.out_width ? cfg_.out_width : base_w_;
	out_h_ = cfg_.out_height ? cfg_.out_height : base_h_;

	obs_video_info ovi = {};
	ovi.graphics_module = "libobs-d3d11";
	ovi.fps_num = cfg_.fps;
	ovi.fps_den = 1;
	ovi.base_width = base_w_;
	ovi.base_height = base_h_;
	ovi.output_width = out_w_;
	ovi.output_height = out_h_;
	ovi.output_format = VIDEO_FORMAT_NV12;
	{
		AdapterPick ap = pick_adapter();
		adapter_index_ = ap.index;
		adapter_name_ = ap.name;
		adapter_vendor_ = ap.vendor;
		blog(LOG_INFO, "[recorder] 쓸 그래픽카드: %u번 %s", ap.index, ap.name.c_str());
	}
	ovi.adapter = adapter_index_;
	ovi.gpu_conversion = true;
	ovi.colorspace = VIDEO_CS_709;
	ovi.range = VIDEO_RANGE_PARTIAL;
	ovi.scale_type = OBS_SCALE_BICUBIC;
	int rc = obs_reset_video(&ovi);
	if (rc != OBS_VIDEO_SUCCESS) {
		err = "영상(D3D11) 초기화 실패 (코드 " + std::to_string(rc) + ")";
		return false;
	}

	for (const char *m : kModules) {
		std::string bin = root_dir_ + "/core/" + m + "/" + m + ".dll";
		std::string data = root_dir_ + "/core/" + m + "/data";
		obs_module_t *mod = nullptr;
		int code = obs_open_module(&mod, bin.c_str(), data.c_str());
		if (code != MODULE_SUCCESS) {
			blog(LOG_WARNING, "[recorder] 모듈 열기 실패: %s (코드 %d)", m, code);
			continue;
		}
		if (!obs_init_module(mod))
			blog(LOG_WARNING, "[recorder] 모듈 초기화 실패: %s", m);
	}
	obs_post_load_modules();
	started_ = true;
	return true;
}

void Recorder::shutdown()
{
	if (!started_)
		return;
	stop_frames();
	release_pipeline();
	obs_shutdown();
	started_ = false;
}

void Recorder::release_pipeline()
{
	if (output_) {
		if (obs_output_active(output_))
			obs_output_force_stop(output_);
		signal_handler_t *sh = obs_output_get_signal_handler(output_);
		signal_handler_disconnect(sh, "saved", saved_cb, this);
		signal_handler_disconnect(sh, "stop", stop_cb, this);
		obs_output_release(output_);
		output_ = nullptr;
	}
	if (venc_) {
		obs_encoder_release(venc_);
		venc_ = nullptr;
	}
	for (auto &a : aenc_) {
		if (a)
			obs_encoder_release(a);
		a = nullptr;
	}
	for (int ch = 0; ch <= 4; ch++)
		obs_set_output_source(ch, nullptr);
	for (auto &slot : audio_) {
		if (slot.meter) {
			obs_volmeter_remove_callback(slot.meter, meter_cb, &slot);
			obs_volmeter_detach_source(slot.meter);
			obs_volmeter_destroy(slot.meter);
			slot.meter = nullptr;
		}
		if (slot.gain) {
			if (slot.source)
				obs_source_filter_remove(slot.source, slot.gain);
			obs_source_release(slot.gain);
			slot.gain = nullptr;
		}
		if (slot.source) {
			obs_source_release(slot.source);
			slot.source = nullptr;
		}
		slot.peak_db = -100.0f;
		slot.got_audio = false;
	}
	stop_black_probe();
	drop_prev_capture(nullptr);
	if (capture_) {
		if (capture_active_ == "game") {
			signal_handler_t *sh = obs_source_get_signal_handler(capture_);
			signal_handler_disconnect(sh, "hooked", hooked_cb, this);
			signal_handler_disconnect(sh, "unhooked", unhooked_cb, this);
		}
		obs_source_release(capture_);
		capture_ = nullptr;
	}
	capture_item_ = nullptr;
	capture_active_.clear();
	capture_reason_.clear();
	if (scene_) {
		obs_scene_release(scene_);
		scene_ = nullptr;
	}
	hooked_ = false;
	active_encoder_.clear();
}

// ---------------------------------------------------------------- 장면·소스

bool Recorder::configure(const RecorderConfig &cfg, std::string &err)
{
	if (buffer_active()) {
		err = "리플레이 버퍼가 켜져 있는 동안에는 설정을 바꿀 수 없습니다";
		return false;
	}
	// 같은 설정이 다시 오면 (앱이 연결·버퍼 시작 때마다 보냄) 캡처를 다시 만들지 않는다
	if (scene_) {
		obs_data_t *a = obs_data_create();
		obs_data_t *b = obs_data_create();
		cfg.save(a);
		cfg_.save(b);
		bool same = strcmp(obs_data_get_json(a), obs_data_get_json(b)) == 0;
		obs_data_release(a);
		obs_data_release(b);
		if (same)
			return true;
	}
	bool video_changed = cfg.fps != cfg_.fps || cfg.out_width != cfg_.out_width || cfg.out_height != cfg_.out_height;
	release_pipeline();
	stop_frames();
	const RecorderConfig old = cfg_;
	cfg_ = cfg;

	if (video_changed) {
		out_w_ = cfg_.out_width ? cfg_.out_width : base_w_;
		out_h_ = cfg_.out_height ? cfg_.out_height : base_h_;
		obs_video_info ovi = {};
		obs_get_video_info(&ovi);
		ovi.graphics_module = "libobs-d3d11";
		ovi.fps_num = cfg_.fps;
		ovi.fps_den = 1;
		ovi.output_width = out_w_;
		ovi.output_height = out_h_;
		int rc = obs_reset_video(&ovi);
		if (rc != OBS_VIDEO_SUCCESS) {
			// 옛 설정으로 되돌린다 — 안 그러면 다음 configure 가 "영상 설정은 그대로"로 보고 fps·해상도를 다시 적용하지 않는다
			cfg_ = old;
			out_w_ = cfg_.out_width ? cfg_.out_width : base_w_;
			out_h_ = cfg_.out_height ? cfg_.out_height : base_h_;
			err = "영상 설정 변경 실패 (코드 " + std::to_string(rc) + ")";
			return false;
		}
	}
	if (!build_sources(err)) {
		// 만들다 만 장면을 남기면 같은 설정이 다시 올 때 "이미 됨"으로 넘어가 캡처 없이 녹화된다
		release_pipeline();
		return false;
	}
	return true;
}

void Recorder::add_audio(int slot_idx, const char *id, obs_data_t *settings, uint32_t mixers, int channel)
{
	AudioSlot &slot = audio_[slot_idx];
	std::string name = std::string("rp-audio-") + slot.name;
	slot.source = obs_source_create(id, name.c_str(), settings, nullptr);
	if (!slot.source) {
		blog(LOG_WARNING, "[recorder] 오디오 소스 만들기 실패: %s (%s)", slot.name, id);
		return;
	}
	obs_source_set_audio_mixers(slot.source, mixers);
	// 소리 크기 필터는 늘 붙여 둔다 (100% 면 아무것도 안 함) — 녹화 중에 크기를 바꿀 수 있게
	obs_data_t *g = obs_data_create();
	obs_data_set_double(g, "gain", 1.0);
	slot.gain = obs_source_create_private(kGainLimiterId, (name + "-gain").c_str(), g);
	obs_data_release(g);
	if (slot.gain)
		obs_source_filter_add(slot.source, slot.gain);
	if (slot_idx == 2)
		apply_volume(slot, cfg_.mic_volume, cfg_.mic_gate_db);
	else
		apply_volume(slot, slot_idx == 0 ? cfg_.game_volume : cfg_.other_volume);
	obs_set_output_source(channel, slot.source);
	slot.meter = obs_volmeter_create(OBS_FADER_LOG);
	obs_volmeter_attach_source(slot.meter, slot.source);
	obs_volmeter_add_callback(slot.meter, meter_cb, &slot);
}

void Recorder::apply_volume(AudioSlot &slot, int percent, int gate_db)
{
	if (!slot.gain)
		return;
	obs_data_t *g = obs_data_create();
	obs_data_set_double(g, "gain", std::clamp(percent, 0, 400) / 100.0);
	// 입력 감도: dB → 크기 (0~1). -60 이하는 끔
	obs_data_set_double(g, "gate", gate_db > -60 ? std::pow(10.0, std::min(gate_db, -10) / 20.0) : 0.0);
	obs_source_update(slot.gain, g);
	obs_data_release(g);
}

void Recorder::set_volumes(int game, int other, int mic, int mic_gate_db)
{
	cfg_.mic_gate_db = std::clamp(mic_gate_db, -100, -10);
	cfg_.game_volume = std::clamp(game, 0, 400);
	cfg_.other_volume = std::clamp(other, 0, 400);
	cfg_.mic_volume = std::clamp(mic, 0, 400);
	apply_volume(audio_[0], cfg_.game_volume);
	apply_volume(audio_[1], cfg_.other_volume);
	apply_volume(audio_[2], cfg_.mic_volume, cfg_.mic_gate_db);
	if (cfg_.mic_gate_db > -60)
		blog(LOG_INFO, "[recorder] 소리 크기: 게임 %d%%, 게임 외 %d%%, 마이크 %d%% (입력 감도 %d dB)", cfg_.game_volume, cfg_.other_volume, cfg_.mic_volume,
		     cfg_.mic_gate_db);
	else
		blog(LOG_INFO, "[recorder] 소리 크기: 게임 %d%%, 게임 외 %d%%, 마이크 %d%%", cfg_.game_volume, cfg_.other_volume, cfg_.mic_volume);
}

bool Recorder::build_sources(std::string &err)
{
	scene_ = obs_scene_create_private("rp-scene");

	chain_pos_ = 0;
	game_failed_ = false;
	game_yielded_ = false;
	self_elevated_ = self_elevated();
	last_block_check_ = {};
	std::string first = cfg_.capture == "auto" ? kAutoCaptureChain[0] : cfg_.capture;
	if (first != "game" && first != "window" && first != "monitor") {
		err = "알 수 없는 캡처 방식: " + cfg_.capture + " (auto | game | window | monitor)";
		return false;
	}
	std::string first_reason = cfg_.capture == "auto" ? "자동 — 첫 방식" : "설정에서 고름";
	if (cfg_.capture == "auto") {
		HWND hwnd = find_window_by_exe(cfg_.game_exe);
		std::string why;
		if (game_blocked(hwnd && window_process_elevated(hwnd), why)) {
			chain_pos_ = yield_pos(cfg_);
			first = kAutoCaptureChain[chain_pos_];
			first_reason = "자동 — 게임 캡처 못 씀: " + why;
			game_yielded_ = true;
		}
	}
	if (!set_capture(first, first_reason)) {
		err = "화면 캡처 소스를 만들지 못했습니다 (" + first + ")";
		return false;
	}
	start_black_probe();
	obs_set_output_source(0, obs_scene_get_source(scene_));

	// 트랙(믹서 비트): 1=켠 소리 합본, 2=게임, 3=게임 외 소리, 4=마이크. 꺼진 소리는 소스를 만들지 않아 합본에도 없다
	if (cfg_.game_audio) {
		obs_data_t *s = obs_data_create();
		obs_data_set_string(s, "window", window_string(find_window_by_exe(cfg_.game_exe), cfg_.game_exe).c_str());
		obs_data_set_int(s, "priority", kPriorityExe);
		add_audio(0, "wasapi_process_output_capture", s, (1 << 0) | (1 << 1), 1);
		obs_data_release(s);
	}
	if (cfg_.other_audio) {
		obs_data_t *s = obs_data_create();
		obs_data_set_string(s, "exclude_exe", cfg_.game_exe.c_str());
		add_audio(1, kExcludeAudioSourceId, s, (1 << 0) | (1 << 2), 2);
		obs_data_release(s);
	}
	if (cfg_.mic_audio) {
		obs_data_t *s = obs_data_create();
		mic_device_id_ = resolve_mic(cfg_.mic_device, mic_device_name_);
		obs_data_set_string(s, "device_id", mic_device_id_.c_str());
		blog(LOG_INFO, "[recorder] 마이크: %s (%s)%s", mic_device_name_.c_str(), mic_device_id_.c_str(), cfg_.mic_mono ? ", 모노" : "");
		if (cfg_.mic_gate_db > -60)
			blog(LOG_INFO, "[recorder] 마이크 입력 감도: %d dB 아래는 녹음 안 함", cfg_.mic_gate_db);
		add_audio(2, "wasapi_input_capture", s, (1 << 0) | (1 << 3), 3);
		// OBS 고급 오디오 속성의 "모노"와 같다: 채널을 섞어 양쪽에 똑같이
		if (cfg_.mic_mono && audio_[2].source)
			obs_source_set_flags(audio_[2].source, obs_source_get_flags(audio_[2].source) | OBS_SOURCE_FLAG_FORCE_MONO);
		obs_data_release(s);
	}
	return true;
}

// ---------------------------------------------------------------- 인코더

std::vector<std::string> Recorder::available_video_encoders() const
{
	std::vector<std::string> ids;
	const char *id = nullptr;
	for (size_t i = 0; obs_enum_encoder_types(i, &id); i++) {
		if (obs_get_encoder_type(id) != OBS_ENCODER_VIDEO)
			continue;
		if (obs_get_encoder_caps(id) & (OBS_ENCODER_CAP_DEPRECATED | OBS_ENCODER_CAP_INTERNAL))
			continue;
		ids.push_back(id);
	}
	return ids;
}

std::vector<std::string> Recorder::encoder_candidates() const
{
	std::vector<std::string> avail = available_video_encoders();
	auto has = [&](const std::string &id) { return std::find(avail.begin(), avail.end(), id) != avail.end(); };
	std::vector<std::string> out;
	if (cfg_.encoder != "auto" && !cfg_.encoder.empty()) {
		out.push_back(cfg_.encoder);
		return out;
	}
	// 하드웨어 우선: 쓰는 그래픽카드의 인코더 먼저 (텍스처 인코더는 같은 GPU 여야 복사 없이 넘어감),
	// 그다음 NVIDIA → AMD → 인텔 → CPU(x264)
	const char *own = adapter_vendor_ == 0x10DE ? "obs_nvenc_h264_tex"
			  : adapter_vendor_ == 0x1002 ? "h264_texture_amf"
			  : adapter_vendor_ == 0x8086 ? "obs_qsv11_v2"
						      : nullptr;
	if (own && has(own))
		out.push_back(own);
	for (const char *id : {"obs_nvenc_h264_tex", "h264_texture_amf", "obs_qsv11_v2", "obs_x264"})
		if (has(id) && std::find(out.begin(), out.end(), id) == out.end())
			out.push_back(id);
	return out;
}

obs_data_t *Recorder::video_encoder_settings(const std::string &id) const
{
	obs_data_t *s = obs_data_create();
	obs_data_set_string(s, "rate_control", "CBR");
	obs_data_set_int(s, "bitrate", cfg_.bitrate_kbps);
	obs_data_set_int(s, "keyint_sec", cfg_.keyint_sec);
	obs_data_set_string(s, "profile", "high");
	if (id.rfind("obs_nvenc", 0) == 0) {
		obs_data_set_string(s, "preset", "p5");
		obs_data_set_string(s, "tune", "hq");
		obs_data_set_string(s, "multipass", "qres");
		obs_data_set_int(s, "bf", 2);
	} else if (id.find("amf") != std::string::npos) {
		obs_data_set_string(s, "preset", "quality");
	} else if (id == "obs_x264") {
		obs_data_set_string(s, "preset", "veryfast");
	}
	return s;
}

bool Recorder::create_encoders(const std::string &video_id, std::string &err)
{
	obs_data_t *vs = video_encoder_settings(video_id);
	venc_ = obs_video_encoder_create(video_id.c_str(), "rp-video", vs, nullptr);
	obs_data_release(vs);
	if (!venc_) {
		err = "영상 인코더를 만들지 못했습니다: " + video_id;
		return false;
	}
	// 출력보다 작게 녹화: 인코더 앞에서 GPU 로 줄인다 (캔버스·감지기 화면은 그대로)
	if (cfg_.scale_width && cfg_.scale_height && (cfg_.scale_width != out_w_ || cfg_.scale_height != out_h_)) {
		obs_encoder_set_scaled_size(venc_, cfg_.scale_width, cfg_.scale_height);
		obs_encoder_set_gpu_scale_type(venc_, OBS_SCALE_BICUBIC);
		blog(LOG_INFO, "[recorder] 인코더 크기 %ux%u (출력 %ux%u)", cfg_.scale_width, cfg_.scale_height, out_w_, out_h_);
	}
	obs_encoder_set_video(venc_, obs_get_video());

	obs_data_t *as = obs_data_create();
	obs_data_set_int(as, "bitrate", cfg_.audio_bitrate_kbps);
	for (size_t i = 0; i < aenc_.size(); i++) {
		std::string name = "rp-aac-" + std::to_string(i + 1);
		aenc_[i] = obs_audio_encoder_create("ffmpeg_aac", name.c_str(), as, i, nullptr);
		if (!aenc_[i]) {
			obs_data_release(as);
			err = "AAC 오디오 인코더를 만들지 못했습니다";
			return false;
		}
		obs_encoder_set_audio(aenc_[i], obs_get_audio());
	}
	obs_data_release(as);
	return true;
}

// ---------------------------------------------------------------- 리플레이 버퍼

bool Recorder::buffer_active() const
{
	return output_ && obs_output_active(output_);
}

bool Recorder::start_buffer(std::string &err)
{
	if (!scene_) {
		err = "설정(configure)이 아직 안 됐습니다";
		return false;
	}
	if (buffer_active())
		return true;
	if (cfg_.output_dir.empty()) {
		err = "저장 폴더(output_dir)가 비어 있습니다";
		return false;
	}

	if (!output_) {
		obs_data_t *s = obs_data_create();
		obs_data_set_string(s, "directory", cfg_.output_dir.c_str());
		obs_data_set_string(s, "format", "Replay %CCYY-%MM-%DD %hh-%mm-%ss");
		obs_data_set_string(s, "extension", cfg_.extension.c_str());
		obs_data_set_bool(s, "allow_spaces", true);
		obs_data_set_int(s, "max_time_sec", cfg_.buffer_sec);
		obs_data_set_int(s, "max_size_mb", cfg_.max_size_mb);
		output_ = obs_output_create("replay_buffer", "rp-replay", s, nullptr);
		obs_data_release(s);
		if (!output_) {
			err = "replay_buffer 출력을 만들지 못했습니다 (obs-ffmpeg 모듈 확인)";
			return false;
		}
		signal_handler_t *sh = obs_output_get_signal_handler(output_);
		signal_handler_connect(sh, "saved", saved_cb, this);
		signal_handler_connect(sh, "stop", stop_cb, this);
	}

	std::vector<std::string> cands = encoder_candidates();
	if (cands.empty()) {
		err = "쓸 수 있는 영상 인코더가 없습니다";
		return false;
	}
	std::string errors;
	for (const std::string &id : cands) {
		if (venc_) {
			obs_encoder_release(venc_);
			venc_ = nullptr;
		}
		for (auto &a : aenc_) {
			if (a)
				obs_encoder_release(a);
			a = nullptr;
		}
		std::string e;
		if (!create_encoders(id, e)) {
			errors += e + "; ";
			continue;
		}
		obs_output_set_video_encoder(output_, venc_);
		for (size_t i = 0; i < aenc_.size(); i++)
			obs_output_set_audio_encoder(output_, aenc_[i], i);
		if (obs_output_start(output_)) {
			active_encoder_ = id;
			blog(LOG_INFO, "[recorder] 리플레이 버퍼 시작: 인코더 %s, %d초", id.c_str(), cfg_.buffer_sec);
			return true;
		}
		const char *le = obs_output_get_last_error(output_);
		blog(LOG_WARNING, "[recorder] 인코더 %s 로 시작 실패: %s", id.c_str(), le ? le : "(이유 없음)");
		errors += id + ": " + (le ? le : "시작 실패") + "; ";
	}
	err = "리플레이 버퍼 시작 실패 — " + errors;
	return false;
}

void Recorder::stop_buffer()
{
	if (output_ && obs_output_active(output_))
		obs_output_stop(output_);
}

bool Recorder::wait_buffer_stopped(int timeout_ms)
{
	auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(timeout_ms);
	while (buffer_active()) {
		if (std::chrono::steady_clock::now() >= deadline)
			return false;
		Sleep(5);
	}
	return true;
}

bool Recorder::save(std::string &err)
{
	if (!buffer_active()) {
		err = "리플레이 버퍼가 꺼져 있습니다";
		return false;
	}
	proc_handler_t *ph = obs_output_get_proc_handler(output_);
	calldata_t cd = {};
	proc_handler_call(ph, "save", &cd);
	calldata_free(&cd);
	return true;
}

void Recorder::saved_cb(void *param, calldata_t *)
{
	Recorder *self = static_cast<Recorder *>(param);
	proc_handler_t *ph = obs_output_get_proc_handler(self->output_);
	calldata_t cd = {};
	proc_handler_call(ph, "get_last_replay", &cd);
	const char *path = calldata_string(&cd, "path");
	std::string p = path ? path : "";
	calldata_free(&cd);
	if (self->on_saved)
		self->on_saved(self->cb_param, p);
}

void Recorder::stop_cb(void *param, calldata_t *cd)
{
	Recorder *self = static_cast<Recorder *>(param);
	int code = (int)calldata_int(cd, "code");
	const char *le = self->output_ ? obs_output_get_last_error(self->output_) : nullptr;
	if (self->on_stopped)
		self->on_stopped(self->cb_param, code, le ? le : "");
}

void Recorder::hooked_cb(void *param, calldata_t *cd)
{
	Recorder *self = static_cast<Recorder *>(param);
	const char *exe = calldata_string(cd, "executable");
	std::string name = exe ? exe : "";
	self->hooked_ = true;
	{
		std::lock_guard<std::mutex> lock(self->hooked_mutex_);
		self->hooked_exe_ = name;
	}
	self->hooked_changed_ = true; // 검은 화면 시간은 후킹된 때부터 (tick 에서 처리)
	if (self->on_hooked)
		self->on_hooked(self->cb_param, true, name);
}

void Recorder::unhooked_cb(void *param, calldata_t *)
{
	Recorder *self = static_cast<Recorder *>(param);
	self->hooked_ = false;
	std::string name;
	{
		std::lock_guard<std::mutex> lock(self->hooked_mutex_);
		name = self->hooked_exe_;
	}
	if (self->on_hooked)
		self->on_hooked(self->cb_param, false, name);
}

// ---------------------------------------------------------------- 음량계

void Recorder::meter_cb(void *param, const float[MAX_AUDIO_CHANNELS], const float peak[MAX_AUDIO_CHANNELS],
			const float[MAX_AUDIO_CHANNELS])
{
	AudioSlot *slot = static_cast<AudioSlot *>(param);
	float m = -100.0f;
	for (int c = 0; c < 2; c++)
		if (std::isfinite(peak[c]))
			m = std::max(m, peak[c]);
	// 1초마다 읽고 초기화하는 표시용 값이라 잠금 없이 float 하나만 바꾼다
	if (m > slot->peak_db)
		slot->peak_db = m;
	slot->got_audio = true;
	slot->updates++;
}

void Recorder::take_meters(obs_data_t *d)
{
	for (auto &slot : audio_) {
		if (!slot.source)
			continue;
		obs_data_t *m = obs_data_create();
		obs_data_set_double(m, "peak_db", std::round((double)slot.peak_db * 10.0) / 10.0);
		obs_data_set_bool(m, "active", obs_source_active(slot.source));
		obs_data_set_int(m, "updates", slot.updates.exchange(0));
		obs_data_set_obj(d, slot.name, m);
		obs_data_release(m);
		slot.peak_db = -100.0f;
	}
}

// ---------------------------------------------------------------- 상태

void Recorder::fill_status(obs_data_t *d) const
{
	obs_data_set_bool(d, "buffer_active", buffer_active());
	obs_data_set_string(d, "encoder", active_encoder_.c_str());
	obs_data_set_bool(d, "hooked", hooked_);
	obs_data_set_string(d, "capture_mode", cfg_.capture.c_str());     // 설정값 auto|game|window|monitor
	obs_data_set_string(d, "capture_active", capture_active_.c_str()); // 지금 쓰는 방식 game|window|monitor
	obs_data_set_string(d, "capture_reason", capture_reason_.c_str());
	obs_data_set_bool(d, "game_window", game_window_);
	obs_data_set_bool(d, "game_minimized", game_minimized_);
	obs_data_set_bool(d, "game_elevated", game_elevated_);
	obs_data_set_bool(d, "black", black_);
	obs_data_set_string(d, "mic_device_name", mic_device_name_.c_str());
	{
		std::lock_guard<std::mutex> lock(hooked_mutex_);
		obs_data_set_string(d, "hooked_exe", hooked_exe_.c_str());
	}
	obs_data_set_int(d, "base_width", base_w_);
	obs_data_set_int(d, "base_height", base_h_);
	obs_data_set_string(d, "adapter", adapter_name_.c_str());
	obs_data_set_int(d, "out_width", out_w_);
	obs_data_set_int(d, "out_height", out_h_);
	obs_data_t *c = obs_data_create();
	cfg_.save(c);
	obs_data_set_obj(d, "config", c);
	obs_data_release(c);
}

// ---------------------------------------------------------------- 감지기용 프레임

bool Recorder::latest_frame(uint32_t width, uint32_t height, std::vector<uint8_t> &out, uint32_t &stride)
{
	bool restart = false;
	{
		std::lock_guard<std::mutex> lock(frame_mutex_);
		if (!frames_on_ || frame_w_ != width || frame_h_ != height)
			restart = true;
		else if (frame_ready_) {
			out = frame_;
			stride = frame_stride_;
			return true;
		}
	}
	if (restart) {
		// 콜백 등록·해제는 영상 스레드 잠금을 잡으므로 frame_mutex_ 밖에서 한다
		stop_frames();
		{
			std::lock_guard<std::mutex> lock(frame_mutex_);
			frame_w_ = width;
			frame_h_ = height;
			frame_ready_ = false;
			frames_on_ = true;
		}
		video_scale_info conv = {};
		conv.format = VIDEO_FORMAT_BGRA;
		conv.width = width;
		conv.height = height;
		conv.range = VIDEO_RANGE_FULL;
		conv.colorspace = VIDEO_CS_DEFAULT;
		uint32_t divisor = std::max<uint32_t>(1, cfg_.fps / 4); // 초당 4장 정도만 받아 둔다
		obs_add_raw_video_callback2(&conv, divisor, raw_video_cb, this);
	}
	return false;
}

void Recorder::stop_frames()
{
	bool was_on;
	{
		std::lock_guard<std::mutex> lock(frame_mutex_);
		was_on = frames_on_;
		frames_on_ = false;
		frame_ready_ = false;
	}
	if (was_on)
		obs_remove_raw_video_callback(raw_video_cb, this);
}

void Recorder::raw_video_cb(void *param, struct video_data *frame)
{
	Recorder *self = static_cast<Recorder *>(param);
	std::lock_guard<std::mutex> lock(self->frame_mutex_);
	if (!self->frames_on_)
		return;
	self->frame_stride_ = frame->linesize[0];
	size_t size = (size_t)frame->linesize[0] * self->frame_h_;
	self->frame_.assign(frame->data[0], frame->data[0] + size);
	self->frame_ready_ = true;
}

// ---------------------------------------------------------------- 화면 캡처 방식

// exe 이름으로 보이는 최상위 창 중 가장 큰 것을 찾는다
struct FindWin {
	std::wstring exe;
	HWND best = nullptr;
	LONG best_area = -1;
};

static BOOL CALLBACK find_win_proc(HWND hwnd, LPARAM lp)
{
	FindWin *f = reinterpret_cast<FindWin *>(lp);
	if (!IsWindowVisible(hwnd) || GetWindow(hwnd, GW_OWNER))
		return TRUE;
	DWORD pid = 0;
	GetWindowThreadProcessId(hwnd, &pid);
	HANDLE proc = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, FALSE, pid);
	if (!proc)
		return TRUE;
	wchar_t path[MAX_PATH * 2];
	DWORD len = MAX_PATH * 2;
	bool match = false;
	if (QueryFullProcessImageNameW(proc, 0, path, &len)) {
		const wchar_t *name = wcsrchr(path, L'\\');
		name = name ? name + 1 : path;
		match = _wcsicmp(name, f->exe.c_str()) == 0;
	}
	CloseHandle(proc);
	if (match) {
		RECT r = {};
		GetWindowRect(hwnd, &r);
		LONG area = (r.right - r.left) * (r.bottom - r.top);
		if (area > f->best_area) {
			f->best_area = area;
			f->best = hwnd;
		}
	}
	return TRUE;
}

static HWND find_window_by_exe(const std::string &exe)
{
	FindWin f;
	int n = MultiByteToWideChar(CP_UTF8, 0, exe.c_str(), -1, nullptr, 0);
	f.exe.resize(n);
	MultiByteToWideChar(CP_UTF8, 0, exe.c_str(), -1, f.exe.data(), n);
	f.exe.resize(n - 1);
	EnumWindows(find_win_proc, reinterpret_cast<LPARAM>(&f));
	return f.best;
}

// monitor_capture 의 monitor_id = 모니터 장치 인터페이스 이름 (OBS 설정 창이 넣는 값과 같은 형식)
static std::string monitor_id_for(HWND hwnd)
{
	HMONITOR mon = hwnd ? MonitorFromWindow(hwnd, MONITOR_DEFAULTTOPRIMARY)
			    : MonitorFromPoint(POINT{0, 0}, MONITOR_DEFAULTTOPRIMARY);
	MONITORINFOEXA mi;
	mi.cbSize = sizeof(mi);
	if (!GetMonitorInfoA(mon, (LPMONITORINFO)&mi))
		return "";
	DISPLAY_DEVICEA dev;
	dev.cb = sizeof(dev);
	if (EnumDisplayDevicesA(mi.szDevice, 0, &dev, EDD_GET_DEVICE_INTERFACE_NAME))
		return dev.DeviceID;
	return mi.szDevice; // OBS 도 못 찾으면 \\.\DISPLAY1 형식으로 다시 찾는다
}

obs_source_t *Recorder::create_capture_source(const std::string &mode)
{
	// OBS 기본값을 그대로 쓰고, 대상 지정에 필요한 값만 넣는다
	obs_data_t *s = obs_data_create();
	const char *id = nullptr;
	std::string win = window_string(find_window_by_exe(cfg_.game_exe), cfg_.game_exe);
	capture_window_str_ = win;
	if (mode == "game") {
		id = "game_capture";
		obs_data_set_string(s, "capture_mode", "window"); // 기본값은 "아무 전체화면" — 게임 창만 잡도록
		obs_data_set_string(s, "window", win.c_str());
		obs_data_set_int(s, "priority", kPriorityExe);
		obs_data_set_bool(s, "anti_cheat_hook", true); // OBS 기본값도 켬 — 바뀌지 않도록 명시
	} else if (mode == "window") {
		id = "window_capture";
		obs_data_set_string(s, "window", win.c_str());
		obs_data_set_int(s, "priority", kPriorityExe);
		obs_data_set_int(s, "method", 2); // METHOD_WGC (윈도우 11 은 테두리 없음 — libobs-winrt 가 처리)
	} else if (mode == "monitor") {
		id = "monitor_capture";
		obs_data_set_string(s, "monitor_id", monitor_id_for(find_window_by_exe(cfg_.game_exe)).c_str());
	}
	static int serial = 0;
	std::string name = "rp-capture-" + mode + "-" + std::to_string(++serial);
	obs_source_t *src = id ? obs_source_create(id, name.c_str(), s, nullptr) : nullptr;
	obs_data_release(s);
	return src;
}

// 게임 캡처를 지금 쓸 수 없는 이유가 있는지 (auto 에서만 씀). 있으면 why 에 이유
bool Recorder::game_blocked(bool game_elevated, std::string &why)
{
	if (game_elevated && !self_elevated_) {
		why = "게임이 관리자 권한, 녹화 프로그램은 일반 권한";
		return true;
	}
	return obs_wants_game_capture(cfg_.game_exe, why);
}

bool Recorder::set_capture(const std::string &mode, const std::string &reason)
{
	obs_source_t *src = create_capture_source(mode);
	if (!src) {
		blog(LOG_WARNING, "[recorder] 캡처 소스 만들기 실패: %s", mode.c_str());
		return false;
	}

	// 버퍼가 켜져 있어도 장면 안의 소스만 바꾸므로 녹화는 끊기지 않는다.
	// 옛 캡처는 바로 빼지 않고 새 캡처 위에 남겨 둔다: 창 캡처(WGC)는 첫 프레임까지 1초쯤, 게임 캡처는 후킹까지 걸려
	// 그동안 화면이 검게 녹화됐다. 새 캡처는 밑에서 준비하고(가려져 있어도 장면에 보이는 상태라 캡처는 돈다),
	// 화면을 내기 시작하면 tick 에서 옛 캡처를 뺀다. 위에 얹으면 후킹 직후 빈 첫 화면이 잠깐 보였다
	drop_prev_capture(nullptr); // 아직 남아 있던 더 옛 캡처는 바로 뺀다
	if (capture_) {
		if (capture_active_ == "game") {
			signal_handler_t *sh = obs_source_get_signal_handler(capture_);
			signal_handler_disconnect(sh, "hooked", hooked_cb, this);
			signal_handler_disconnect(sh, "unhooked", unhooked_cb, this);
		}
		prev_capture_ = capture_;
		prev_item_ = capture_item_;
		prev_since_ = std::chrono::steady_clock::now();
		new_ready_ = false;
	}
	capture_ = src;
	capture_active_ = mode;
	capture_reason_ = reason;
	hooked_ = false;
	if (mode == "game") {
		signal_handler_t *sh = obs_source_get_signal_handler(capture_);
		signal_handler_connect(sh, "hooked", hooked_cb, this);
		signal_handler_connect(sh, "unhooked", unhooked_cb, this);
	}

	capture_item_ = obs_scene_add(scene_, capture_);
	if (prev_item_)
		obs_sceneitem_set_order(capture_item_, OBS_ORDER_MOVE_BOTTOM);
	vec2 bounds;
	vec2_set(&bounds, (float)base_w_, (float)base_h_);
	obs_sceneitem_set_bounds_type(capture_item_, OBS_BOUNDS_SCALE_INNER);
	obs_sceneitem_set_bounds(capture_item_, &bounds);
	obs_sceneitem_set_bounds_alignment(capture_item_, OBS_ALIGN_CENTER);

	auto now = std::chrono::steady_clock::now();
	fg_since_ = now;
	bright_since_ = now;
	black_ = false;
	probe_max_ = -1;
	blog(LOG_INFO, "[recorder] 캡처 방식: %s (%s)", mode.c_str(), reason.c_str());
	if (on_capture_changed)
		on_capture_changed(cb_param, mode, reason);
	return true;
}

void Recorder::drop_prev_capture(const char *why)
{
	if (!prev_capture_)
		return;
	if (prev_item_)
		obs_sceneitem_remove(prev_item_);
	obs_source_release(prev_capture_);
	prev_capture_ = nullptr;
	prev_item_ = nullptr;
	if (why)
		blog(LOG_INFO, "[recorder] 이전 캡처 뺌 (%s)", why);
}

void Recorder::tick()
{
	if (!scene_ || !capture_)
		return;
	auto now = std::chrono::steady_clock::now();
	if (now - last_tick_ < std::chrono::milliseconds(500))
		return;
	last_tick_ = now;

	// 바꾼 캡처가 화면을 내기 시작하면(크기가 생기면) 0.5초 더 겹쳐 두었다가 옛 캡처를 뺀다. 5초 안에 안 되면 그냥 뺀다
	if (prev_capture_) {
		bool ready = obs_source_get_width(capture_) > 0 && obs_source_get_height(capture_) > 0;
		if (ready && !new_ready_) {
			new_ready_ = true;
			ready_since_ = now;
		}
		if (new_ready_ && now - ready_since_ >= std::chrono::milliseconds(500))
			drop_prev_capture("새 캡처 화면 나옴");
		else if (now - prev_since_ >= std::chrono::seconds(5))
			drop_prev_capture("새 캡처 5초 동안 화면 없음");
	}

	// 5초마다 마이크 다시 확인: "default" 면 윈도우 기본 장치가 바뀔 때 따라가고,
	// 고른 장치를 뺐으면 기본 장치로 대신 녹음하다가 다시 꽂으면 돌아간다
	if (audio_[2].source && now - last_mic_check_ >= std::chrono::seconds(5)) {
		last_mic_check_ = now;
		std::string name;
		std::string id = resolve_mic(cfg_.mic_device, name);
		if (id != mic_device_id_) {
			mic_device_id_ = id;
			mic_device_name_ = name;
			obs_data_t *u = obs_data_create();
			obs_data_set_string(u, "device_id", id.c_str());
			obs_source_update(audio_[2].source, u);
			obs_data_release(u);
			blog(LOG_INFO, "[recorder] 마이크가 바뀜: %s", name.c_str());
		}
	}

	HWND hwnd = find_window_by_exe(cfg_.game_exe);
	bool fg = hwnd && !IsIconic(hwnd) && (!cfg_.require_foreground || GetForegroundWindow() == hwnd);
	game_window_ = hwnd != nullptr;
	bool minimized = hwnd && IsIconic(hwnd);
	if (minimized != game_minimized_)
		blog(LOG_INFO, "[recorder] 게임 창 최소화: %s", minimized ? "예" : "아니오");
	game_minimized_ = minimized;
	if (hwnd != last_hwnd_) {
		wchar_t cls[128] = {};
		if (hwnd)
			GetClassNameW(hwnd, cls, 128);
		game_elevated_ = hwnd && window_process_elevated(hwnd);
		blog(LOG_INFO, "[recorder] 게임 창 %s: %p (%s), 최소화 %d, 관리자 권한 %d", hwnd ? "찾음" : "없음", (void *)hwnd,
		     to_utf8w(cls).c_str(), hwnd ? (int)IsIconic(hwnd) : -1, (int)game_elevated_);
		last_hwnd_ = hwnd;
	}

	// 게임이 헬퍼보다 늦게 켜졌으면 exe 만으로 만든 창 지정을 실제 창의 "제목:클래스:exe" 로 한 번 채운다
	// (한 프로세스에 창이 여럿이면 exe 만으로는 엉뚱한 창을 고를 수 있음). 후킹 중에 바꾸면 다시 후킹하므로 처음 한 번만.
	if (hwnd && capture_window_str_ == window_by_exe(cfg_.game_exe) && capture_active_ != "monitor") {
		std::string exact = window_string(hwnd, cfg_.game_exe);
		obs_data_t *u = obs_data_create();
		obs_data_set_string(u, "window", exact.c_str());
		obs_source_update(capture_, u);
		obs_data_release(u);
		capture_window_str_ = exact;
		blog(LOG_INFO, "[recorder] 게임 창 찾음: %s", exact.c_str());
	}
	if (fg && !game_foreground_)
		fg_since_ = now; // 게임 창이 (다시) 앞에 옴 — 이때부터 시간을 잰다
	if (fg != game_foreground_ || hooked_ != last_logged_hooked_)
		blog(LOG_INFO, "[recorder] 상태: 게임 창 %s, 앞 %s, 후킹 %s, 밝기 %d", hwnd ? "있음" : "없음",
		     fg ? "예" : "아니오", hooked_ ? "됨" : "안 됨", probe_max_.load());
	last_logged_hooked_ = hooked_;
	game_foreground_ = fg;

	if (hooked_changed_.exchange(false))
		bright_since_ = now;
	int brightest = probe_max_.load();
	if (brightest > kBlackThreshold || !fg)
		bright_since_ = now; // 다른 창을 보고 있을 때는 검은 화면 판단을 미룬다
	black_ = brightest >= 0 && brightest <= kBlackThreshold;

	// 자동: 게임 캡처를 못 쓰는 이유(OBS 게임 캡처·관리자 권한 차이)가 생기면 창 캡처로 비키고, 없어지면 돌아온다.
	// 게임 창이 뒤에 있어도 한다 — OBS 는 그동안에도 후킹을 다시 시도한다
	if (cfg_.capture == "auto" && now - last_block_check_ >= std::chrono::seconds(2)) {
		last_block_check_ = now;
		std::string why;
		bool blocked = game_blocked(game_elevated_, why);
		if (why != last_block_why_) {
			blog(LOG_INFO, "[recorder] 게임 캡처 가능 여부: %s%s", blocked ? "못 씀 — " : "씀",
			     blocked ? why.c_str() : (why.empty() ? "" : (" (" + why + ")").c_str()));
			last_block_why_ = why;
		}
		if (capture_active_ == "game" && blocked) {
			if (set_capture(kAutoCaptureChain[yield_pos(cfg_)], "게임 캡처 양보 — " + why)) {
				chain_pos_ = yield_pos(cfg_);
				game_yielded_ = true;
			}
			return;
		}
		if (capture_active_ != "game" && game_yielded_ && !game_failed_ && !blocked) {
			if (set_capture(kAutoCaptureChain[0], "게임 캡처로 돌아옴 — " + (why.empty() ? std::string("OBS 꺼짐") : why))) {
				chain_pos_ = 0;
				game_yielded_ = false;
			}
			return;
		}
	}

	if (cfg_.capture != "auto" || !fg)
		return;
	if (chain_pos_ + 1 >= kAutoCaptureCount)
		return; // 마지막 방식 (모니터 캡처)

	std::string reason;
	auto secs = [&](std::chrono::steady_clock::time_point t) {
		return std::chrono::duration_cast<std::chrono::seconds>(now - t).count();
	};
	if (capture_active_ == "game" && !hooked_ && secs(fg_since_) >= cfg_.hook_timeout_sec)
		reason = "게임 캡처 후킹 실패 (" + std::to_string(cfg_.hook_timeout_sec) + "초)";
	else if ((capture_active_ != "game" || hooked_) && secs(bright_since_) >= cfg_.black_timeout_sec &&
		 secs(fg_since_) >= cfg_.black_timeout_sec)
		reason = capture_active_ + " 캡처가 검은 화면 (" + std::to_string(cfg_.black_timeout_sec) + "초)";
	if (reason.empty())
		return;

	if (capture_active_ == "game")
		game_failed_ = true; // 후킹 실패·검은 화면으로 떠난 게임 캡처에는 돌아오지 않는다
	while (chain_pos_ + 1 < kAutoCaptureCount) {
		chain_pos_++;
		if (cfg_.skip_window && strcmp(kAutoCaptureChain[chain_pos_], "window") == 0)
			continue;
		if (set_capture(kAutoCaptureChain[chain_pos_], reason))
			return;
	}
}

// 검은 화면 판단용: 출력 영상을 64x36 으로 줄여 1초에 한 번 가장 밝은 화소를 잰다
static const uint32_t kProbeW = 64, kProbeH = 36;

void Recorder::start_black_probe()
{
	if (probe_on_)
		return;
	video_scale_info conv = {};
	conv.format = VIDEO_FORMAT_BGRA;
	conv.width = kProbeW;
	conv.height = kProbeH;
	conv.range = VIDEO_RANGE_FULL;
	conv.colorspace = VIDEO_CS_DEFAULT;
	obs_add_raw_video_callback2(&conv, std::max<uint32_t>(1, cfg_.fps), black_probe_cb, this);
	probe_on_ = true;
}

void Recorder::stop_black_probe()
{
	if (!probe_on_)
		return;
	obs_remove_raw_video_callback(black_probe_cb, this);
	probe_on_ = false;
	probe_max_ = -1;
}

void Recorder::black_probe_cb(void *param, struct video_data *frame)
{
	Recorder *self = static_cast<Recorder *>(param);
	int brightest = 0;
	for (uint32_t y = 0; y < kProbeH; y++) {
		const uint8_t *row = frame->data[0] + (size_t)y * frame->linesize[0];
		for (uint32_t x = 0; x < kProbeW; x++) {
			const uint8_t *px = row + x * 4;
			int v = std::max(px[0], std::max(px[1], px[2]));
			if (v > brightest)
				brightest = v;
		}
	}
	self->probe_max_ = brightest;
}
