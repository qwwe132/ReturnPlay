// 소리 크기 리미터(src/gain_limiter.h gain_limit) 시험 — OBS 없이.
//   빌드·실행: recorder/tests/run-limiter-test.ps1
// 작은 마이크를 300% 로 키워도 -1 dBFS 를 넘지 않는지(찢어지지 않음), 작은 소리는 그대로 3배가 되는지, 100% 는 손대지 않는지 본다.
#include "../src/gain_limiter.h"

#include <cstdio>
#include <utility>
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

// 입력 감도(게이트): 1kHz 사인을 구간별 크기(segs: {초, 크기})로 만들어 처리 → 각 구간 뒷 절반의 최대값
static std::vector<double> run_gate(const std::vector<std::pair<double, float>> &segs, float gain, float threshold)
{
	const uint32_t rate = 48000, block = 480;
	std::vector<float> l, r;
	std::vector<size_t> ends;
	for (auto &[sec, amp] : segs) {
		const size_t cnt = (size_t)(rate * sec), base = l.size();
		for (size_t i = 0; i < cnt; i++)
			l.push_back(amp * (float)std::sin(2 * 3.14159265358979 * 1000.0 * (base + i) / rate));
		ends.push_back(l.size());
	}
	r = l;
	GateState gs;
	LimiterState ls;
	for (size_t off = 0; off < l.size(); off += block) {
		float *ch[2] = {l.data() + off, r.data() + off};
		const uint32_t fr = (uint32_t)std::min<size_t>(block, l.size() - off);
		noise_gate(ch, 2, fr, gain, threshold, rate, gs);
		gain_limit(ch, 2, fr, gain, rate, ls);
	}
	std::vector<double> out;
	size_t start = 0;
	for (size_t e : ends) {
		double pk = 0;
		for (size_t i = start + (e - start) / 2; i < e; i++)
			pk = std::max(pk, (double)std::fabs(l[i]));
		out.push_back(pk);
		start = e;
	}
	return out;
}

static void gate_tests()
{
	const float th = 0.0316f; // -30 dBFS
	// 잡음(-50) → 말(-20) → 잡음(-50, 1초): 잡음은 끊기고 말은 그대로
	auto v = run_gate({{0.5, 0.00316f}, {0.5, 0.1f}, {1.0, 0.00316f}}, 1.0f, th);
	check(v[0] < 1e-6, "게이트: 기준보다 작은 잡음은 끊김", v[0]);
	check(std::fabs(v[1] - 0.1) < 1e-3, "게이트: 말소리는 그대로", v[1]);
	check(v[2] < 1e-6, "게이트: 말이 끝나면 다시 닫힘", v[2]);
	// 말 사이 0.15초 틈(유지 시간 0.25초보다 짧음)에는 닫히지 않는다 — 틈의 작은 소리가 남아 있어야 함
	v = run_gate({{0.3, 0.1f}, {0.15, 0.00316f}, {0.3, 0.1f}}, 1.0f, th);
	check(v[1] > 0.003, "게이트: 말 사이 짧은 틈에는 안 닫힘", v[1]);
	// 기준과 닫는 기준(-6dB) 사이 크기(-33)는 열려 있으면 유지, 닫혀 있으면 안 열림
	v = run_gate({{0.5, 0.0224f}, {0.3, 0.1f}, {1.0, 0.0224f}}, 1.0f, th);
	check(v[0] < 1e-6, "게이트: 기준 바로 아래 소리로는 안 열림", v[0]);
	check(std::fabs(v[2] - 0.0224) < 1e-3, "게이트: 열린 뒤에는 기준 -6dB 까지 유지", v[2]);
	// 크기는 키운 뒤 기준으로 잰다: -40 소리를 400% 로 키우면 -28 → 열림
	v = run_gate({{0.5, 0.01f}}, 4.0f, th);
	check(std::fabs(v[0] - 0.04) < 1e-3, "게이트: 키운 뒤 크기로 판단 (400%)", v[0]);
	// 끔(0)이면 손대지 않음
	v = run_gate({{0.5, 0.00316f}}, 1.0f, 0.0f);
	check(std::fabs(v[0] - 0.00316) < 1e-5, "게이트 끔: 그대로", v[0]);
}

int main()
{	double a, t, h;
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
	gate_tests();
	std::printf(fails ? "실패 %d\n" : "전부 통과\n", fails);
	return fails ? 1 : 0;
}
