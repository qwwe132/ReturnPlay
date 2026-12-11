// e2e 용 실행 파일 껍데기 (csc 로 컴파일해 임시 폴더에 둔다. scripts/e2e-app.mjs fakeRecorder).
// 앱은 녹화 프로그램을 exe 로만 띄우므로, 이것이 받은 인자를 그대로 붙여 cmd.txt 의 명령(node fake-recorder.mjs ...)을 실행하고
// 끝날 때까지 기다린다. 실행 때마다 PID·작업 폴더·인자를 launch.txt 에 남긴다.
using System;
using System.Diagnostics;
using System.IO;
using System.Linq;

class FakeLauncher
{
    static int Main(string[] args)
    {
        string dir = AppDomain.CurrentDomain.BaseDirectory;
        File.AppendAllText(Path.Combine(dir, "launch.txt"),
            Process.GetCurrentProcess().Id + "|" + Environment.CurrentDirectory + "|" + string.Join(" ", args) + Environment.NewLine);
        string[] cfg = File.ReadAllLines(Path.Combine(dir, "cmd.txt"));
        string passed = string.Join(" ", args.Select(a => "\"" + a.Replace("\"", "\\\"") + "\""));
        var psi = new ProcessStartInfo(cfg[0], cfg[1] + " " + passed) { UseShellExecute = false, CreateNoWindow = true };
        Process p = Process.Start(psi);
        p.WaitForExit();
        return p.ExitCode;
    }
}
