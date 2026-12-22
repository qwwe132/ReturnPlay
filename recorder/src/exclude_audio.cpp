// 프로세스 소리 오디오 소스 둘: 윈도우 프로세스 루프백을 직접 쓴다. Windows 10 2004(19041) 이상.
//  - "게임 소리": 게임 프로세스(트리)의 소리만 (PROCESS_LOOPBACK_MODE_INCLUDE_TARGET_PROCESS_TREE)
//  - "게임 외 소리": 게임 프로세스(트리)만 빼고 PC 의 모든 소리 (..._EXCLUDE_TARGET_PROCESS_TREE).
//    게임이 안 켜져 있으면 이 헬퍼 자신을 빼므로 = 데스크톱 소리 전체.
//
// 샘플레이트는 기본 출력 장치의 값 그대로 받고 48000Hz 변환은 libobs 에 맡긴다. 장치(예: 44100Hz)와 다른 값으로
// 받으면 윈도우가 바꿔 주는데, 받기 시작하고 21~22분쯤에 몇 초 동안 10ms 패킷마다 샘플이 빠지거나 겹쳐 지직거린다
// (2026-12-22 사인 시험음으로 확인: 48000 요청은 7초, 장치 값 요청은 0.02초. 끊겼다는 플래그는 오지 않는다).
// OBS 의 wasapi_process_output_capture 는 48000 고정이라 게임 소리도 여기서 받는다.
//
// SDK 19041 에는 audioclientactivationparams.h 가 없어 필요한 구조체를 여기서 정의한다 (값은 SDK 20348 과 같음).

#include "exclude_audio.h"

#include <obs.h>
#include <util/platform.h>

#include <windows.h>
#include <audioclient.h>
#include <mmdeviceapi.h>
#include <tlhelp32.h>
#include <wrl/implements.h>

#include <atomic>
#include <cwctype>
#include <mutex>
#include <string>
#include <thread>
#include <utility>
#include <vector>

using Microsoft::WRL::ComPtr;

namespace {

enum RpActivationType { RP_ACTIVATION_TYPE_DEFAULT = 0, RP_ACTIVATION_TYPE_PROCESS_LOOPBACK = 1 };
enum RpLoopbackMode { RP_LOOPBACK_INCLUDE_TREE = 0, RP_LOOPBACK_EXCLUDE_TREE = 1 };
struct RpProcessLoopbackParams {
	DWORD TargetProcessId;
	RpLoopbackMode ProcessLoopbackMode;
};
struct RpActivationParams {
	RpActivationType ActivationType;
	RpProcessLoopbackParams ProcessLoopbackParams;
};
const wchar_t *const kProcessLoopbackDevice = L"VAD\\Process_Loopback";

constexpr uint32_t kFallbackRate = 48000;
constexpr uint32_t kChannels = 2;

// 기본 출력 장치의 샘플레이트 (못 읽으면 0)
uint32_t default_render_rate()
{
	ComPtr<IMMDeviceEnumerator> en;
	if (FAILED(CoCreateInstance(__uuidof(MMDeviceEnumerator), nullptr, CLSCTX_ALL, IID_PPV_ARGS(&en))))
		return 0;
	ComPtr<IMMDevice> dev;
	if (FAILED(en->GetDefaultAudioEndpoint(eRender, eConsole, &dev)))
		return 0;
	ComPtr<IAudioClient> ac;
	if (FAILED(dev->Activate(__uuidof(IAudioClient), CLSCTX_ALL, nullptr, &ac)))
		return 0;
	WAVEFORMATEX *wf = nullptr;
	if (FAILED(ac->GetMixFormat(&wf)) || !wf)
		return 0;
	uint32_t rate = wf->nSamplesPerSec;
	CoTaskMemFree(wf);
	return rate >= 8000 && rate <= 384000 ? rate : 0;
}

// ActivateAudioInterfaceAsync 완료 콜백 (agile 이어야 해서 FtmBase)
class ActivateHandler : public Microsoft::WRL::RuntimeClass<Microsoft::WRL::RuntimeClassFlags<Microsoft::WRL::ClassicCom>,
							   Microsoft::WRL::FtmBase, IActivateAudioInterfaceCompletionHandler> {
public:
	ActivateHandler() { done_ = CreateEventW(nullptr, TRUE, FALSE, nullptr); }
	~ActivateHandler() { CloseHandle(done_); }

	STDMETHOD(ActivateCompleted)(IActivateAudioInterfaceAsyncOperation *op) override
	{
		HRESULT hr_act = E_FAIL;
		ComPtr<IUnknown> unk;
		hr_ = op->GetActivateResult(&hr_act, &unk);
		if (SUCCEEDED(hr_))
			hr_ = hr_act;
		if (SUCCEEDED(hr_))
			hr_ = unk.As(&client_);
		SetEvent(done_);
		return S_OK;
	}

	HANDLE done_;
	HRESULT hr_ = E_PENDING;
	ComPtr<IAudioClient> client_;
};

std::wstring widen(const std::string &s)
{
	if (s.empty())
		return {};
	int n = MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), nullptr, 0);
	std::wstring w(n, L'\0');
	MultiByteToWideChar(CP_UTF8, 0, s.c_str(), (int)s.size(), w.data(), n);
	return w;
}

bool iequals(const wchar_t *a, const std::wstring &b)
{
	size_t n = wcslen(a);
	if (n != b.size())
		return false;
	for (size_t i = 0; i < n; i++)
		if (towlower(a[i]) != towlower(b[i]))
			return false;
	return true;
}

DWORD find_pid(const std::wstring &exe)
{
	if (exe.empty())
		return 0;
	HANDLE snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
	if (snap == INVALID_HANDLE_VALUE)
		return 0;
	// 같은 이름이 여럿이면 부모가 같은 이름이 아닌 것(프로세스 트리의 뿌리)을 고른다 — 트리 단위로 받거나 빼므로
	PROCESSENTRY32W pe = {sizeof(pe)};
	std::vector<std::pair<DWORD, DWORD>> found; // pid, 부모 pid
	for (BOOL ok = Process32FirstW(snap, &pe); ok; ok = Process32NextW(snap, &pe)) {
		if (iequals(pe.szExeFile, exe))
			found.emplace_back(pe.th32ProcessID, pe.th32ParentProcessID);
	}
	CloseHandle(snap);
	for (auto &f : found) {
		bool child = false;
		for (auto &g : found)
			child = child || g.first == f.second;
		if (!child)
			return f.first;
	}
	return found.empty() ? 0 : found[0].first;
}

struct ExcludeCapture {
	obs_source_t *source = nullptr;
	std::wstring exe;
	std::thread thread;
	HANDLE stop = nullptr;
	bool include = false;    // true = 이 프로세스 소리만(게임 소리), false = 이 프로세스만 빼고(게임 외 소리)
	DWORD target_pid = 0;    // 지금 받거나 빼고 있는 프로세스 (게임 외 소리는 게임이 없으면 이 헬퍼)
	uint32_t rate = 0;       // 지금 스트림의 샘플레이트 (= 열 때의 기본 출력 장치 값)
	bool warned = false;     // 활성화 실패 로그는 한 번만

	const char *label() const { return include ? "게임 소리" : "게임 외 소리"; }

	ComPtr<IAudioClient> client;
	ComPtr<IAudioCaptureClient> capture;
	HANDLE packet_event = nullptr;

	void close_stream()
	{
		if (client)
			client->Stop();
		capture.Reset();
		client.Reset();
		if (packet_event) {
			CloseHandle(packet_event);
			packet_event = nullptr;
		}
		target_pid = 0;
	}

	bool open_stream(DWORD pid, uint32_t want_rate)
	{
		close_stream();
		RpActivationParams params = {};
		params.ActivationType = RP_ACTIVATION_TYPE_PROCESS_LOOPBACK;
		params.ProcessLoopbackParams.TargetProcessId = pid;
		params.ProcessLoopbackParams.ProcessLoopbackMode = include ? RP_LOOPBACK_INCLUDE_TREE : RP_LOOPBACK_EXCLUDE_TREE;
		PROPVARIANT pv = {};
		pv.vt = VT_BLOB;
		pv.blob.cbSize = sizeof(params);
		pv.blob.pBlobData = reinterpret_cast<BYTE *>(&params);

		auto handler = Microsoft::WRL::Make<ActivateHandler>();
		ComPtr<IActivateAudioInterfaceAsyncOperation> op;
		HRESULT hr = ActivateAudioInterfaceAsync(kProcessLoopbackDevice, __uuidof(IAudioClient), &pv, handler.Get(), &op);
		if (SUCCEEDED(hr) && WaitForSingleObject(handler->done_, 5000) != WAIT_OBJECT_0)
			hr = HRESULT_FROM_WIN32(WAIT_TIMEOUT);
		if (SUCCEEDED(hr))
			hr = handler->hr_;
		if (FAILED(hr)) {
			if (!warned)
				blog(LOG_WARNING, "[recorder] %s: 프로세스 루프백 활성화 실패 0x%08lX (Windows 10 2004 이상 필요)", label(), hr);
			warned = true;
			return false;
		}
		client = handler->client_;

		WAVEFORMATEX fmt = {};
		fmt.wFormatTag = WAVE_FORMAT_IEEE_FLOAT;
		fmt.nChannels = kChannels;
		fmt.nSamplesPerSec = want_rate;
		fmt.wBitsPerSample = 32;
		fmt.nBlockAlign = fmt.nChannels * fmt.wBitsPerSample / 8;
		fmt.nAvgBytesPerSec = fmt.nSamplesPerSec * fmt.nBlockAlign;
		hr = client->Initialize(AUDCLNT_SHAREMODE_SHARED,
					AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_EVENTCALLBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM,
					0, 0, &fmt, nullptr);
		if (SUCCEEDED(hr)) {
			packet_event = CreateEventW(nullptr, FALSE, FALSE, nullptr);
			hr = client->SetEventHandle(packet_event);
		}
		if (SUCCEEDED(hr))
			hr = client->GetService(IID_PPV_ARGS(&capture));
		if (SUCCEEDED(hr))
			hr = client->Start();
		if (FAILED(hr)) {
			if (!warned)
				blog(LOG_WARNING, "[recorder] %s: 오디오 스트림 시작 실패 0x%08lX (%u Hz)", label(), hr, want_rate);
			warned = true;
			close_stream();
			return false;
		}
		warned = false;
		target_pid = pid;
		rate = want_rate;
		if (include)
			blog(LOG_INFO, "[recorder] 게임 소리: PID %lu 의 소리를 녹음 (%u Hz)", pid, rate);
		else
			blog(LOG_INFO, "[recorder] 게임 외 소리: PID %lu 의 소리를 빼고 녹음%s (%u Hz)", pid,
			     pid == GetCurrentProcessId() ? " (게임 없음 — 데스크톱 소리 전체)" : "", rate);
		return true;
	}

	void drain()
	{
		UINT32 frames = 0;
		while (capture && SUCCEEDED(capture->GetNextPacketSize(&frames)) && frames) {
			BYTE *data = nullptr;
			DWORD flags = 0;
			UINT64 qpc = 0;
			if (FAILED(capture->GetBuffer(&data, &frames, &flags, nullptr, &qpc)))
				return;
			obs_source_audio a = {};
			a.data[0] = data;
			a.frames = frames;
			a.speakers = SPEAKERS_STEREO;
			a.format = AUDIO_FORMAT_FLOAT;
			a.samples_per_sec = rate;
			// qpc 는 100ns 단위 (os_gettime_ns 와 같은 QPC 기준) — 다른 WASAPI 소스와 시간이 맞는다
			a.timestamp = (flags & AUDCLNT_BUFFERFLAGS_TIMESTAMP_ERROR) || !qpc ? os_gettime_ns() : qpc * 100;
			if (flags & AUDCLNT_BUFFERFLAGS_SILENT) {
				// 무음 패킷은 버퍼 내용이 쓰레기일 수 있어 0 으로
				static thread_local std::string zeros;
				zeros.assign((size_t)frames * kChannels * sizeof(float), '\0');
				a.data[0] = reinterpret_cast<const uint8_t *>(zeros.data());
			}
			obs_source_output_audio(source, &a);
			capture->ReleaseBuffer(frames);
		}
	}

	void run()
	{
		CoInitializeEx(nullptr, COINIT_MULTITHREADED);
		ULONGLONG last_check = 0, last_rate_check = 0;
		uint32_t want_rate = 0;
		for (;;) {
			ULONGLONG now = GetTickCount64();
			if (now - last_check >= 2000) {
				last_check = now;
				// 기본 출력 장치나 그 샘플레이트가 바뀌면 따라간다 (10초마다 확인)
				if (!want_rate || now - last_rate_check >= 10000) {
					last_rate_check = now;
					uint32_t r = default_render_rate();
					want_rate = r ? r : (want_rate ? want_rate : kFallbackRate);
				}
				DWORD game = find_pid(exe);
				// 게임 소리는 게임이 없으면 받을 것이 없다. 게임 외 소리는 게임이 없으면 이 헬퍼를 뺀다
				DWORD want = game ? game : (include ? 0 : GetCurrentProcessId());
				// 게임이 켜지거나 꺼지면(또는 다시 켜지면) 대상을 바꿔 다시 연다
				if (!want) {
					if (client) {
						blog(LOG_INFO, "[recorder] %s: 프로세스가 없어 멈춤", label());
						close_stream();
					}
				} else if (want != target_pid || !client || want_rate != rate) {
					open_stream(want, want_rate);
				}
			}
			HANDLE waits[2] = {stop, packet_event};
			DWORD r = WaitForMultipleObjects(packet_event ? 2 : 1, waits, FALSE, packet_event ? 200 : 1000);
			if (r == WAIT_OBJECT_0)
				break;
			drain();
		}
		close_stream();
		CoUninitialize();
	}
};

const char *get_name(void *)
{
	return "ReturnPlay 게임 외 소리";
}

const char *get_name_game(void *)
{
	return "ReturnPlay 게임 소리";
}

void *create_with(obs_data_t *settings, obs_source_t *source, bool include)
{
	auto *c = new ExcludeCapture();
	c->source = source;
	c->include = include;
	c->exe = widen(obs_data_get_string(settings, include ? "include_exe" : "exclude_exe"));
	c->stop = CreateEventW(nullptr, TRUE, FALSE, nullptr);
	c->thread = std::thread([c] { c->run(); });
	return c;
}

void *create(obs_data_t *settings, obs_source_t *source)
{
	return create_with(settings, source, false);
}

void *create_game(obs_data_t *settings, obs_source_t *source)
{
	return create_with(settings, source, true);
}

void destroy(void *data)
{
	auto *c = static_cast<ExcludeCapture *>(data);
	SetEvent(c->stop);
	if (c->thread.joinable())
		c->thread.join();
	CloseHandle(c->stop);
	delete c;
}

} // namespace

void register_exclude_audio_source()
{
	obs_source_info info = {};
	info.id = kExcludeAudioSourceId;
	info.type = OBS_SOURCE_TYPE_INPUT;
	info.output_flags = OBS_SOURCE_AUDIO | OBS_SOURCE_DO_NOT_DUPLICATE;
	info.get_name = get_name;
	info.create = create;
	info.destroy = destroy;
	obs_register_source(&info);

	obs_source_info game = info;
	game.id = kGameAudioSourceId;
	game.get_name = get_name_game;
	game.create = create_game;
	obs_register_source(&game);
}
