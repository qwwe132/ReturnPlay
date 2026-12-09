// e2e-auto.mjs 용 가짜 OBS 실행 파일 (csc 로 컴파일해 임시 폴더에 fake-obs64.exe 로 둔다).
// 앱이 넘긴 실행 옵션·작업 폴더·PID 를 launch.txt 에 남기고,
// cmd.txt 의 명령(node fake-obs.mjs ...)에 --startreplaybuffer 를 그대로 붙여 실행한 뒤 끝날 때까지 기다린다.
using System;
using System.Diagnostics;
using System.IO;

class FakeObsLauncher
{
    static int Main(string[] args)
    {
        string dir = AppDomain.CurrentDomain.BaseDirectory;
        File.AppendAllText(Path.Combine(dir, "launch.txt"),
            Process.GetCurrentProcess().Id + "|" + Environment.CurrentDirectory + "|" + string.Join(" ", args) + Environment.NewLine);
        string[] cfg = File.ReadAllLines(Path.Combine(dir, "cmd.txt"));
        string extra = Array.IndexOf(args, "--startreplaybuffer") >= 0 ? " --startreplaybuffer 1" : "";
        var psi = new ProcessStartInfo(cfg[0], cfg[1] + extra) { UseShellExecute = false, CreateNoWindow = true };
        Process p = Process.Start(psi);
        p.WaitForExit();
        return p.ExitCode;
    }
}
