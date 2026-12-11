#pragma once

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>

// 소리 크기 필터 id — 설정 gain(배율, 1.0 = 그대로)만큼 키우거나 줄이고, 키워서 넘치는 소리는 리미터로 눌러 찢어지지 않게 한다 (gain_limiter.cpp)
constexpr const char *kGainLimiterId = "rp_gain_limiter";

// obs_startup 뒤 한 번 부른다
void register_gain_limiter_filter();

// ---- 계산 부분 (OBS 없이 시험할 수 있게 여기 둠: recorder/tests/limiter_test.cpp) ----

constexpr float kLimiterThreshold = 0.891f; // -1 dBFS
constexpr float kLimiterReleaseSec = 0.15f;

struct LimiterState {
	float reduction = 1.0f; // 지금 리미터가 곱하는 값 (1 = 안 누름)
	float release = 0.0f;   // 한 샘플마다 목표 쪽으로 돌아가는 비율
	uint32_t rate = 0;
};

// ch[0..n) 채널(평면 float)의 frames 샘플에 gain 을 곱하고, -1 dBFS 를 넘으면 바로 눌렀다가 150ms 에 걸쳐 푼다 (채널 묶어서)
inline void gain_limit(float *const *ch, size_t n, uint32_t frames, float gain, uint32_t rate, LimiterState &st)
{
	if (rate != st.rate) {
		st.rate = rate;
		st.release = 1.0f - std::exp(-1.0f / (kLimiterReleaseSec * (float)std::max<uint32_t>(rate, 1)));
	}
	// 그대로(100%)이고 누르는 중도 아니면 손대지 않는다
	if (gain == 1.0f && st.reduction >= 1.0f)
		return;
	for (uint32_t i = 0; i < frames; i++) {
		float peak = 0.0f;
		for (size_t c = 0; c < n; c++)
			peak = std::max(peak, std::fabs(ch[c][i] * gain));
		const float target = peak > kLimiterThreshold ? kLimiterThreshold / peak : 1.0f;
		if (target < st.reduction)
			st.reduction = target; // 넘치면 바로 누른다
		else
			st.reduction += (target - st.reduction) * st.release;
		const float m = gain * st.reduction;
		for (size_t c = 0; c < n; c++)
			ch[c][i] *= m;
	}
	if (st.reduction > 0.9999f)
		st.reduction = 1.0f;
}
