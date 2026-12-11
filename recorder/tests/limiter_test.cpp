// 소리 크기 리미터(src/gain_limiter.h gain_limit) 시험 — OBS 없이.
//   빌드·실행: recorder/tests/run-limiter-test.ps1
// 작은 마이크를 300% 로 키워도 -1 dBFS 를 넘지 않는지(찢어지지 않음), 작은 소리는 그대로 3배가 되는지, 100% 는 손대지 않는지 본다.
#include "../src/gain_limiter.h"

#include <cstdio>
#include <vector>

static int fails = 0;
static void check(bool ok, const char *what, double v)
{
	std::printf("%s %s (%.4f)\n", ok ? "ok  " : "FAIL", what, v);
	if (!ok)
		fails++;
}

// 1kHz 사인, amp 크기, sec 초 → 채널 2개에 처리 후 최대값 / 마지막 0.5초 최대값
static void run(float amp, float gain, double sec, double &peak_all, double &peak_tail, double &peak_in_head)
{
	const uint32_t rate = 48000, block = 480;
	const size_t total = (size_t)(rate * sec);
	std::vector<float> l(total), r(total);
	for (size_t i = 0; i < total; i++)
		l[i] = r[i] = amp * (float)std::sin(2 * 3.14159265358979 * 1000.0 * i / rate);
	LimiterState st;
	for (size_t off = 0; off < total; off += block) {
		float *ch[2] = {l.data() + off, r.data() + off};
		gain_limit(ch, 2, (uint32_t)std::min<size_t>(block, total - off), gain, rate, st);
	}
	peak_all = peak_tail = peak_in_head = 0;
	for (size_t i = 0; i < total; i++) {
		peak_all = std::max(peak_all, (double)std::fabs(l[i]));
		if (i >= total - rate / 2)
			peak_tail = std::max(peak_tail, (double)std::fabs(l[i]));
		if (i < rate / 100)
			peak_in_head = std::max(peak_in_head, (double)std::fabs(l[i]));
	}
}

int main()
{
	double a, t, h;
	// 큰 소리(-3 dBFS) 300% = +6.5 dBFS 가 될 소리 → -1 dBFS(0.891) 아래로
	run(0.708f, 3.0f, 2.0, a, t, h);
	check(a <= kLimiterThreshold + 1e-4, "큰 소리 300%: 최대가 -1 dBFS 이하", a);
	check(t > 0.85, "큰 소리 300%: 눌린 뒤에도 거의 -1 dBFS 크기 유지 (작아지지 않음)", t);
	// 400% 상한
	run(0.9f, 4.0f, 1.0, a, t, h);
	check(a <= kLimiterThreshold + 1e-4, "아주 큰 소리 400%: 최대가 -1 dBFS 이하", a);
	// 작은 소리(-30 dBFS) 300% → 그대로 3배 (리미터 안 걸림)
	run(0.0316f, 3.0f, 1.0, a, t, h);
	check(std::fabs(a - 0.0949) < 0.002, "작은 소리 300%: 정확히 3배", a);
	// 100% 는 손대지 않음
	run(0.5f, 1.0f, 0.5, a, t, h);
	check(std::fabs(a - 0.5) < 1e-6, "100%: 그대로", a);
	// 50% 는 절반
	run(0.5f, 0.5f, 0.5, a, t, h);
	check(std::fabs(a - 0.25) < 1e-4, "50%: 절반", a);
	std::printf(fails ? "실패 %d\n" : "전부 통과\n", fails);
	return fails ? 1 : 0;
}
