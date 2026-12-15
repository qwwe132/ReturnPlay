#pragma once

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>

// 소리 크기 필터 id — 설정 gain(배율, 1.0 = 그대로)만큼 키우거나 줄이고, 키워서 넘치는 소리는 리미터로 눌러 찢어지지 않게 한다 (gain_limiter.cpp)
// 설정 gate(0~1 크기, 0 = 끔)가 있으면 그보다 작은 소리는 끊는다 (마이크 입력 감도)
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

// ---- 입력 감도 (노이즈 게이트): 키운 뒤 크기가 기준을 넘으면 열고, 기준의 절반(-6dB) 아래로 0.25초 머물면 닫는다 ----

constexpr float kGateCloseRatio = 0.5f;   // 닫는 기준 = 여는 기준 - 6dB (경계에서 떨리지 않게)
constexpr float kGateAttackSec = 0.005f;  // 여는 데 걸리는 시간 (말 첫머리가 덜 잘리게 짧게)
constexpr float kGateHoldSec = 0.25f;     // 작아진 뒤에도 열어 두는 시간 (말 사이 짧은 틈·말끝)
constexpr float kGateReleaseSec = 0.15f;  // 닫는 데 걸리는 시간
constexpr float kGateLevelDecaySec = 0.02f;

struct GateState {
	float level = 0.0f; // 최근 크기 (바로 오르고 천천히 내려감)
	float atten = 0.0f; // 지금 곱하는 값 (0 = 닫힘, 1 = 열림)
	float held = 0.0f;  // 닫는 기준 아래로 머문 시간 (초)
	bool open = false;
	bool active = false; // 직전 호출에서 게이트가 켜져 있었는지
};

// 게이트. threshold(0~1, 키운 뒤 크기 기준) <= 0 이면 끔. gain 은 크기를 재는 데만 쓴다 (곱하지 않음 — 곱하는 것은 gain_limit)
inline void noise_gate(float *const *ch, size_t n, uint32_t frames, float gain, float threshold, uint32_t rate, GateState &st)
{
	if (threshold <= 0.0f) {
		st.active = false;
		return;
	}
	if (!st.active) {
		// 방금 켰다 — 닫힌 상태에서 시작
		st = GateState();
		st.active = true;
	}
	const float r = (float)std::max<uint32_t>(rate, 1);
	const float dt = 1.0f / r;
	const float decay = std::exp(-1.0f / (kGateLevelDecaySec * r));
	const float up = 1.0f / (kGateAttackSec * r);
	const float down = 1.0f / (kGateReleaseSec * r);
	const float close_at = threshold * kGateCloseRatio;
	for (uint32_t i = 0; i < frames; i++) {
		float cur = 0.0f;
		for (size_t c = 0; c < n; c++)
			cur = std::max(cur, std::fabs(ch[c][i] * gain));
		st.level = std::max(cur, st.level * decay);
		if (st.level >= threshold) {
			st.open = true;
			st.held = 0.0f;
		} else if (st.open && st.level < close_at) {
			st.held += dt;
			if (st.held >= kGateHoldSec)
				st.open = false;
		} else {
			st.held = 0.0f;
		}
		st.atten = st.open ? std::min(1.0f, st.atten + up) : std::max(0.0f, st.atten - down);
		if (st.atten < 1.0f)
			for (size_t c = 0; c < n; c++)
				ch[c][i] *= st.atten;
	}
}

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
