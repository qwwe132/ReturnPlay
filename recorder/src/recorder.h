// libobs 를 프런트엔드(OBS 창) 없이 직접 다루는 녹화기.
//
// 장면 1개 = 화면 캡처 → 하드웨어 인코더 → replay_buffer 출력.
// 화면 캡처 방식 (설정 capture):
//   auto    = kAutoCaptureChain(게임 → 창 → 모니터) 순서로 시작해, 후킹 실패·검은 화면이면 다음 방식으로 자동 전환.
//             OBS 가 이 게임을 게임 캡처하거나 게임만 관리자 권한이면 창 캡처로 비켜 있다가, 이유가 없어지면 게임 캡처로 돌아옴
//   game    = 게임 캡처(game_capture, OBS 공식 후킹 파일 그대로)만
//   window  = 창 캡처(window_capture, WGC)만
//   monitor = 모니터 캡처(monitor_capture)만
// 오디오 트랙(믹서):
//   1 전체 믹스 = 데스크톱 소리 + 마이크
//   2 게임      = 게임 프로세스 소리
//   3 마이크
//   4 디스코드  = Discord.exe 프로세스 소리
#pragma once

#include <obs.h>

#include <array>
#include <atomic>
#include <chrono>
#include <mutex>
#include <string>
#include <vector>

// 지금 꽂혀 있는 녹음 장치 (설정 화면 마이크 목록용). COM 이 초기화된 스레드에서 부를 것
struct MicDevice {
	std::string id; // WASAPI 장치 id (wasapi_input_capture 의 device_id)
	std::string name;
	bool is_default = false; // 윈도우 기본 장치(eConsole)
};
std::vector<MicDevice> list_mic_devices();

struct RecorderConfig {
	std::string game_exe = "EternalReturn.exe";
	// 기본 캡처 방식. auto 는 게임 → 창 → 모니터 (recorder.cpp 의 kAutoCaptureChain)
	std::string capture = "auto"; // auto | game | window | monitor
	// auto 에서 창 캡처를 건너뛴다 (게임 → 모니터). 윈도우 10 은 창 캡처(WGC) 때 게임 창에 노란 테두리가 생겨서, 사용자가 고르면 켠다
	bool skip_window = false;
	int hook_timeout_sec = 20;  // auto: 게임 창이 앞에 있는데 이 시간 동안 후킹이 안 되면 다음 방식으로
	int black_timeout_sec = 10; // auto: 게임 창이 앞에 있는데 이 시간 동안 화면이 검으면 다음 방식으로
	bool require_foreground = true; // 시험용: false 면 게임 창이 뒤에 있어도 판단
	std::string output_dir;       // 리플레이 저장 폴더
	std::string extension = "mp4";
	int buffer_sec = 30;
	int max_size_mb = 4096;
	uint32_t out_width = 1920; // 0 이면 캔버스(모니터) 크기 그대로
	uint32_t out_height = 1080;
	uint32_t fps = 60;
	// 인코더에서만 줄일 크기 (0 = 출력 크기 그대로). 캔버스는 그대로라 감지기용 화면은 선명하게 남는다
	uint32_t scale_width = 0;
	uint32_t scale_height = 0;
	std::string encoder = "auto"; // auto 또는 OBS 인코더 id
	int bitrate_kbps = 20000;
	int keyint_sec = 1; // 클립을 -c copy 로 자를 때 시작 위치가 정확하도록 짧게
	int audio_bitrate_kbps = 160;
	// 오디오 트랙: 1 = 켠 소리 합본(재생·공유용), 2 = 게임, 3 = 게임 외 소리, 4 = 마이크. 끈 소리는 아예 녹음하지 않는다
	bool game_audio = true;
	bool other_audio = true; // 게임 프로세스만 뺀 PC 전체 소리 (디스코드·음악 등)
	bool mic_audio = true;
	std::string mic_device = "default"; // "default" = 윈도우 기본 장치(따라감), 아니면 장치 id (없으면 기본 장치로 대신)
	bool mic_mono = false; // 마이크를 모노로 (인터페이스 한쪽 입력에만 꽂힌 마이크가 한쪽에서만 들리는 것 방지)
	// 소리 크기 (%, 100 = 그대로, 0~400). 100 을 넘기면 리미터가 넘치는 소리를 눌러 준다 (gain_limiter.cpp). 녹화 중에도 set_volumes 로 바뀜
	int game_volume = 100;
	int other_volume = 100;
	int mic_volume = 100;
	// 마이크 입력 감도 (dB, -59~-10): 키운 뒤 크기가 이보다 작은 소리는 녹음하지 않는다. -60 이하 = 끔. 녹화 중에도 set_volumes 로 바뀜
	int mic_gate_db = -60;

	void load(obs_data_t *d);    // 들어 있는 값만 덮어쓴다
	void save(obs_data_t *d) const;
};

class Recorder {
public:
	// exe_dir = returnplay-recorder.exe 가 있는 bin/64bit 폴더, config_dir = 플러그인 설정 저장 폴더
	bool startup(const std::string &exe_dir, const std::string &config_dir, std::string &err);
	void shutdown();

	bool configure(const RecorderConfig &cfg, std::string &err); // 버퍼가 꺼져 있을 때만
	bool start_buffer(std::string &err);
	void stop_buffer();
	// stop_buffer 는 정지를 시작만 한다 — 출력이 실제로 꺼질 때까지 기다린다 (그 전에는 configure 가 거부됨). 시간 안에 꺼지면 true
	bool wait_buffer_stopped(int timeout_ms);
	bool save(std::string &err); // 저장 요청 — 끝나면 on_saved 로 경로가 온다
	void set_volumes(int game, int other, int mic, int mic_gate_db); // 소리 크기 (%)·마이크 입력 감도 — 녹화 중에도 바로 반영

	bool buffer_active() const;
	const RecorderConfig &config() const { return cfg_; }
	// startup 전에 영상 해상도·fps 등 첫 설정을 넣는다
	void set_initial_config(const RecorderConfig &c) { cfg_ = c; }
	const std::string &encoder_id() const { return active_encoder_; }
	std::vector<std::string> available_video_encoders() const;
	void fill_status(obs_data_t *d) const;
	uint32_t base_width() const { return base_w_; }
	uint32_t base_height() const { return base_h_; }

	// 메인 스레드에서 0.5초쯤마다 부른다: 게임 창 확인, 후킹 실패·검은 화면이면 캡처 방식 자동 전환
	void tick();
	const std::string &capture_active() const { return capture_active_; }
	// 게임 창이 최소화돼 있음 (전체화면 게임을 알트탭하면 최소화된다). 이때 창·게임 캡처 화면은 마지막 장면에서 멈춰 있다
	bool game_minimized() const { return game_minimized_; }
	bool game_elevated() const { return game_elevated_; }

	// 0 ~ 1초마다 메인 스레드에서 부른다: 소스별 최대 음량(dB) 을 돌려주고 초기화
	void take_meters(obs_data_t *d);

	// 감지기용 프레임: 최신 프레임을 out 에 BGRA 로 복사 (없으면 false). 처음 부르면 프레임 받기를 켠다.
	bool latest_frame(uint32_t width, uint32_t height, std::vector<uint8_t> &out, uint32_t &stride);
	void stop_frames();

	// 콜백 (libobs 스레드에서 불림 — 받는 쪽이 메인 스레드로 넘길 것)
	void (*on_saved)(void *param, const std::string &path) = nullptr;
	void (*on_stopped)(void *param, int code, const std::string &error) = nullptr;
	void (*on_hooked)(void *param, bool hooked, const std::string &exe) = nullptr;
	// 메인 스레드에서 불림: 지금 쓰는 캡처 방식이 바뀜 (active = game|window|monitor)
	void (*on_capture_changed)(void *param, const std::string &active, const std::string &reason) = nullptr;
	void *cb_param = nullptr;

private:
	struct AudioSlot {
		const char *name; // game, other, mic
		obs_source_t *source = nullptr;
		obs_volmeter_t *meter = nullptr;
		obs_source_t *gain = nullptr; // 소리 크기 필터 (kGainLimiterId)
		float peak_db = -100.0f;
		bool got_audio = false;
		std::atomic<int> updates{0}; // 지난 보고 뒤 음량계 콜백 횟수 (0 이면 소리 데이터가 안 들어옴)
	};

	void release_pipeline();
	void apply_volume(AudioSlot &slot, int percent, int gate_db = -100);
	bool build_sources(std::string &err);
	bool create_encoders(const std::string &video_id, std::string &err);
	obs_data_t *video_encoder_settings(const std::string &id) const;
	std::vector<std::string> encoder_candidates() const;
	void add_audio(int slot, const char *id, obs_data_t *settings, uint32_t mixers, int channel);
	bool set_capture(const std::string &mode, const std::string &reason);
	bool game_blocked(bool game_elevated, std::string &why);
	obs_source_t *create_capture_source(const std::string &mode);
	void start_black_probe();
	void stop_black_probe();

	static void saved_cb(void *param, calldata_t *cd);
	static void stop_cb(void *param, calldata_t *cd);
	static void hooked_cb(void *param, calldata_t *cd);
	static void unhooked_cb(void *param, calldata_t *cd);
	static void meter_cb(void *param, const float magnitude[MAX_AUDIO_CHANNELS], const float peak[MAX_AUDIO_CHANNELS],
			     const float input_peak[MAX_AUDIO_CHANNELS]);
	static void raw_video_cb(void *param, struct video_data *frame);
	static void black_probe_cb(void *param, struct video_data *frame);

	RecorderConfig cfg_;
	bool started_ = false;
	uint32_t base_w_ = 0, base_h_ = 0, out_w_ = 0, out_h_ = 0;
	// 영상 합성·인코딩에 쓰는 그래픽카드 (DXGI EnumAdapters1 순번, 이름, PCI 제조사 id)
	uint32_t adapter_index_ = 0;
	std::string adapter_name_;
	uint32_t adapter_vendor_ = 0;
	std::string root_dir_;

	obs_scene_t *scene_ = nullptr;
	obs_source_t *capture_ = nullptr;
	obs_sceneitem_t *capture_item_ = nullptr;
	// 캡처를 바꿀 때 새 캡처가 첫 화면을 낼 때까지 옛 캡처를 밑에 남겨 둔다 (바꾸는 순간의 검은 화면 방지)
	obs_source_t *prev_capture_ = nullptr;
	obs_sceneitem_t *prev_item_ = nullptr;
	std::chrono::steady_clock::time_point prev_since_;  // 바꾼 때
	std::chrono::steady_clock::time_point ready_since_; // 새 캡처가 크기를 가진 때 (없으면 기본값)
	bool new_ready_ = false;
	void drop_prev_capture(const char *why);
	std::string capture_active_; // game | window | monitor
	std::string capture_reason_;
	std::string capture_window_str_; // 캡처 소스에 넣은 창 지정 문자열
	std::atomic<bool> hooked_changed_{false};
	bool last_logged_hooked_ = false;
	void *last_hwnd_ = nullptr;
	std::string mic_device_id_, mic_device_name_;
	std::chrono::steady_clock::time_point last_mic_check_;
	size_t chain_pos_ = 0;
	bool game_failed_ = false;   // auto: 게임 캡처가 후킹 실패·검은 화면으로 넘어감 (다시 안 씀)
	bool game_yielded_ = false;  // auto: 게임 캡처를 못 쓸 이유(OBS·권한)로 비켜 있음 (이유가 없어지면 돌아옴)
	bool self_elevated_ = false; // 헬퍼가 관리자 권한
	std::chrono::steady_clock::time_point last_block_check_;
	std::string last_block_why_;
	// 자동 전환 판단
	bool game_window_ = false;    // 게임 창이 있음
	bool game_foreground_ = false; // 게임 창이 맨 앞이고 최소화 안 됨
	bool game_minimized_ = false;  // 게임 창이 최소화됨 (감지기에 알려 얼어 있는 화면으로 판단하지 않게)
	bool game_elevated_ = false;   // 게임이 관리자 권한으로 실행 중 (헬퍼가 일반 권한이면 녹화가 안 될 수 있어 앱이 안내)
	std::chrono::steady_clock::time_point fg_since_;     // 게임 창이 앞에 온 뒤로 (이 캡처 방식에서)
	std::chrono::steady_clock::time_point bright_since_; // 마지막으로 화면이 안 검었던 때
	bool black_ = false;
	bool probe_on_ = false;
	std::atomic<int> probe_max_{-1}; // 최근 검사 프레임의 가장 밝은 화소 (0~255), -1 = 아직 없음
	std::chrono::steady_clock::time_point last_tick_;
	std::array<AudioSlot, 3> audio_ = {{{"game"}, {"other"}, {"mic"}}};

	obs_encoder_t *venc_ = nullptr;
	std::array<obs_encoder_t *, 4> aenc_ = {};
	obs_output_t *output_ = nullptr;
	std::string active_encoder_;
	std::atomic<bool> hooked_{false};
	std::string hooked_exe_;
	mutable std::mutex hooked_mutex_; // hooked_exe_: 그래픽 스레드(후킹 신호)가 쓰고 메인 스레드가 읽는다

	// 감지기용 프레임
	std::mutex frame_mutex_;
	bool frames_on_ = false;
	uint32_t frame_w_ = 0, frame_h_ = 0;
	std::vector<uint8_t> frame_;
	uint32_t frame_stride_ = 0;
	bool frame_ready_ = false;
};
