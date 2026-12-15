// 소리 크기 필터: 배율(gain)을 곱한 뒤, -1 dBFS 를 넘는 소리는 바로 눌렀다가 천천히(150ms) 풀어 준다 (피크 리미터).
//
// OBS 의 소스 음량(obs_source_set_volume)은 필터 뒤에 곱해져서 리미터를 걸 수 없고, OBS 리미터 필터(obs-filters 플러그인)는
// 헬퍼에 넣지 않았으므로 직접 만든다. 작은 마이크를 300% 로 키워도 큰 소리가 찢어지지 않게 하는 것이 목적.
// 배율은 녹화 중에도 obs_source_update 로 바로 바뀐다 (헬퍼 재시작 없음).

#include "gain_limiter.h"

#include <obs.h>

#include <algorithm>
#include <atomic>
#include <cmath>

namespace {

struct GainLimiter {
	obs_source_t *source = nullptr;
	std::atomic<float> gain{1.0f};
	std::atomic<float> gate{0.0f}; // 입력 감도 기준 (0~1 크기, 0 = 끔)
	LimiterState state;
	GateState gate_state;
};

const char *get_name(void *)
{
	return "ReturnPlay 소리 크기";
}

void update(void *data, obs_data_t *settings)
{
	auto *f = static_cast<GainLimiter *>(data);
	double g = obs_data_get_double(settings, "gain");
	f->gain = (float)std::clamp(std::isfinite(g) ? g : 1.0, 0.0, 4.0);
	double t = obs_data_get_double(settings, "gate");
	f->gate = (float)std::clamp(std::isfinite(t) ? t : 0.0, 0.0, 1.0);
}

void *create(obs_data_t *settings, obs_source_t *source)
{
	auto *f = new GainLimiter();
	f->source = source;
	update(f, settings);
	return f;
}

void destroy(void *data)
{
	delete static_cast<GainLimiter *>(data);
}

struct obs_audio_data *filter_audio(void *data, struct obs_audio_data *audio)
{
	auto *f = static_cast<GainLimiter *>(data);
	const size_t channels = audio_output_get_channels(obs_get_audio());
	float *ch[MAX_AV_PLANES] = {};
	size_t n = 0;
	for (size_t c = 0; c < channels && c < MAX_AV_PLANES; c++)
		if (audio->data[c])
			ch[n++] = reinterpret_cast<float *>(audio->data[c]);
	const uint32_t rate = audio_output_get_sample_rate(obs_get_audio());
	const float gain = f->gain.load();
	noise_gate(ch, n, audio->frames, gain, f->gate.load(), rate, f->gate_state);
	gain_limit(ch, n, audio->frames, gain, rate, f->state);
	return audio;
}

} // namespace

void register_gain_limiter_filter()
{
	obs_source_info info = {};
	info.id = kGainLimiterId;
	info.type = OBS_SOURCE_TYPE_FILTER;
	info.output_flags = OBS_SOURCE_AUDIO;
	info.get_name = get_name;
	info.create = create;
	info.destroy = destroy;
	info.update = update;
	info.filter_audio = filter_audio;
	obs_register_source(&info);
}
