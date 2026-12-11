// "게임 외 소리" 오디오 소스: 게임 프로세스(트리)만 빼고 PC 의 모든 소리를 녹음한다.
//
// OBS 의 wasapi_process_output_capture 는 "이 프로그램 소리만" (include) 모드만 지원해서,
// 윈도우 프로세스 루프백의 exclude 모드(PROCESS_LOOPBACK_MODE_EXCLUDE_TARGET_PROCESS_TREE)를 직접 쓴다.
// Windows 10 2004(19041) 이상. 게임이 안 켜져 있으면 이 헬퍼 자신을 빼므로 = 데스크톱 소리 전체.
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

constexpr uint32_t kRate = 48000;
constexpr uint32_t kChannels = 2;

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
	PROCESSENTRY32W pe = {sizeof(pe)};
	DWORD pid = 0;
	for (BOOL ok = Process32FirstW(snap, &pe); ok; ok = Process32NextW(snap, &pe)) {
		if (iequals(pe.szExeFile, exe)) {
			pid = pe.th32ProcessID;
			break;
		}
	}
	CloseHandle(snap);
	return pid;
}

struct ExcludeCapture {
	obs_source_t *source = nullptr;
	std::wstring exe;
	std::thread thread;
	HANDLE stop = nullptr;
	DWORD target_pid = 0;    // 지금 빼고 있는 프로세스 (게임이 없으면 이 헬퍼)
	bool warned = false;     // 활성화 실패 로그는 한 번만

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
	}

	bool open_stream(DWORD pid)
	{
		close_stream();
		RpActivationParams params = {};
		params.ActivationType = RP_ACTIVATION_TYPE_PROCESS_LOOPBACK;
		params.ProcessLoopbackParams.TargetProcessId = pid;
		params.ProcessLoopbackParams.ProcessLoopbackMode = RP_LOOPBACK_EXCLUDE_TREE;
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
				blog(LOG_WARNING, "[recorder] 게임 외 소리: 프로세스 루프백 활성화 실패 0x%08lX (Windows 10 2004 이상 필요)", hr);
			warned = true;
			return false;
		}
		client = handler->client_;

		WAVEFORMATEX fmt = {};
		fmt.wFormatTag = WAVE_FORMAT_IEEE_FLOAT;
		fmt.nChannels = kChannels;
		fmt.nSamplesPerSec = kRate;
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
				blog(LOG_WARNING, "[recorder] 게임 외 소리: 오디오 스트림 시작 실패 0x%08lX", hr);
			warned = true;
			close_stream();
			return false;
		}
		warned = false;
		target_pid = pid;
		blog(LOG_INFO, "[recorder] 게임 외 소리: PID %lu 의 소리를 빼고 녹음%s", pid,
		     pid == GetCurrentProcessId() ? " (게임 없음 — 데스크톱 소리 전체)" : "");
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
			a.samples_per_sec = kRate;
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
		ULONGLONG last_check = 0;
		for (;;) {
			ULONGLONG now = GetTickCount64();
			if (now - last_check >= 2000 || !client) {
				last_check = now;
				DWORD game = find_pid(exe);
				DWORD want = game ? game : GetCurrentProcessId();
				// 게임이 켜지거나 꺼지면(또는 다시 켜지면) 뺄 대상을 바꿔 다시 연다
				if (want != target_pid || !client)
					open_stream(want);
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

void *create(obs_data_t *settings, obs_source_t *source)
{
	auto *c = new ExcludeCapture();
	c->source = source;
	c->exe = widen(obs_data_get_string(settings, "exclude_exe"));
	c->stop = CreateEventW(nullptr, TRUE, FALSE, nullptr);
	c->thread = std::thread([c] { c->run(); });
	return c;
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
}
