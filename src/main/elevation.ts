import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * 내장 녹화 프로그램을 관리자 권한으로 띄우기 — 작업 스케줄러 방식.
 *
 * 이터널 리턴처럼 관리자 권한으로 도는 게임은 관리자 권한 프로그램만 게임 캡처(후킹)를 할 수 있다.
 * 처음 한 번 "가장 높은 권한으로 실행" 작업을 등록하면(윈도우 확인 창 1번) 그 뒤로는
 * 일반 권한인 앱이 `schtasks /Run` 으로 확인 창 없이 관리자 권한 헬퍼를 띄울 수 있다.
 * 헬퍼 실행 파일 위치·인자가 바뀌면(업데이트로 설치 경로가 달라지는 등) 다시 등록한다.
 */

function safeUser(): string {
  return os.userInfo().username.replace(/[^A-Za-z0-9_.-]/g, '_');
}

/** 헬퍼와 통신할 파이프 이름 (작업 인자에 고정으로 들어가므로 실행마다 같아야 함) */
export function pipeName(): string {
  return `ReturnPlay-recorder-${safeUser()}`;
}

export function taskName(): string {
  return `\\ReturnPlay\\Recorder-${safeUser()}`;
}

export function helperArgs(serverExe: string): string[] {
  return ['--pipe', pipeName(), '--server-exe', serverExe];
}

interface TaskRecord {
  command: string;
  args: string[];
}

function run(file: string, args: string[]): Promise<{ code: number; out: string }> {
  return new Promise((resolve) => {
    execFile(file, args, { windowsHide: true, timeout: 120_000 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number' ? Number((err as { code?: number }).code) : 1) : 0;
      resolve({ code, out: `${stdout}${stderr}` });
    });
  });
}

const xmlEscape = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const quoteArg = (v: string) => (/[\s"]/.test(v) ? `"${v.replace(/"/g, '\\"')}"` : v);

function taskXml(command: string, args: string[]): string {
  const user = process.env.USERDOMAIN ? `${process.env.USERDOMAIN}\\${os.userInfo().username}` : os.userInfo().username;
  return `<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo>
    <Description>ReturnPlay 녹화 프로그램을 관리자 권한으로 실행합니다 (관리자 권한으로 실행되는 게임을 캡처하기 위해). ReturnPlay 앱이 필요할 때만 실행합니다.</Description>
  </RegistrationInfo>
  <Principals>
    <Principal id="Author">
      <UserId>${xmlEscape(user)}</UserId>
      <LogonType>InteractiveToken</LogonType>
      <RunLevel>HighestAvailable</RunLevel>
    </Principal>
  </Principals>
  <Settings>
    <MultipleInstancesPolicy>Parallel</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <AllowHardTerminate>true</AllowHardTerminate>
    <StartWhenAvailable>false</StartWhenAvailable>
    <AllowStartOnDemand>true</AllowStartOnDemand>
    <Enabled>true</Enabled>
    <Hidden>false</Hidden>
    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>
    <Priority>4</Priority>
    <IdleSettings>
      <StopOnIdleEnd>false</StopOnIdleEnd>
      <RestartOnIdle>false</RestartOnIdle>
    </IdleSettings>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>${xmlEscape(command)}</Command>
      <Arguments>${xmlEscape(args.map(quoteArg).join(' '))}</Arguments>
      <WorkingDirectory>${xmlEscape(path.dirname(command))}</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
`;
}

export class TaskElevation {
  constructor(private readonly recordFile: string) {}

  private readRecord(): TaskRecord | null {
    try {
      return JSON.parse(fs.readFileSync(this.recordFile, 'utf8')) as TaskRecord;
    } catch {
      return null;
    }
  }

  /** 같은 실행 파일·인자로 등록돼 있는지 (작업이 실제로 있는지도 확인) */
  async isRegistered(command: string, args: string[]): Promise<boolean> {
    const r = this.readRecord();
    if (!r || r.command.toLowerCase() !== command.toLowerCase() || JSON.stringify(r.args) !== JSON.stringify(args)) return false;
    return (await run('schtasks.exe', ['/Query', '/TN', taskName()])).code === 0;
  }

  /** 작업 등록 — 윈도우 관리자 확인 창이 뜬다. 사용자가 거절하면 예외 */
  async register(command: string, args: string[]): Promise<void> {
    const xmlFile = path.join(os.tmpdir(), `returnplay-recorder-task-${process.pid}.xml`);
    // schtasks 는 UTF-16 XML 을 받는다 (경로에 한글이 있어도 안전)
    fs.writeFileSync(xmlFile, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(taskXml(command, args), 'utf16le')]));
    const ps = (v: string) => `'${v.replace(/'/g, "''")}'`;
    const script =
      `try { $p = Start-Process -FilePath schtasks.exe -ArgumentList @('/Create','/TN',${ps(`"${taskName()}"`)},'/XML',${ps(`"${xmlFile}"`)},'/F') ` +
      `-Verb RunAs -WindowStyle Hidden -Wait -PassThru; exit $p.ExitCode } catch { exit 1223 }`;
    try {
      const r = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script]);
      if (r.code === 1223) throw new Error('관리자 권한 확인 창에서 취소했습니다');
      if (r.code !== 0) throw new Error(`작업 등록 실패 (코드 ${r.code}) ${r.out.trim()}`);
    } finally {
      fs.rmSync(xmlFile, { force: true });
    }
    fs.mkdirSync(path.dirname(this.recordFile), { recursive: true });
    fs.writeFileSync(this.recordFile, JSON.stringify({ command, args } satisfies TaskRecord, null, 2));
  }

  /** 등록된 작업 실행 (확인 창 없음) */
  async run(): Promise<void> {
    const r = await run('schtasks.exe', ['/Run', '/TN', taskName()]);
    if (r.code !== 0) throw new Error(`작업 실행 실패 (코드 ${r.code}) ${r.out.trim()}`);
  }

  /** 이 앱이 작업을 등록한 적이 있는지 (등록 기록 파일) */
  hasRecord(): boolean {
    return fs.existsSync(this.recordFile);
  }

  /**
   * 작업 삭제 — 설정에서 관리자 실행을 끌 때와 앱을 제거할 때. 지워졌으면(또는 이미 없으면) true.
   * 확인 창 없이 먼저 해 보고, 권한이 없다고 하면 관리자 확인 창을 띄운다. 사용자가 거절하면 기록을 남겨 다음에 다시 지울 수 있게 한다
   */
  async unregister(): Promise<boolean> {
    const exists = async () => (await run('schtasks.exe', ['/Query', '/TN', taskName()])).code === 0;
    if (await exists()) {
      await run('schtasks.exe', ['/Delete', '/TN', taskName(), '/F']);
      if (await exists()) {
        const script = `try { $p = Start-Process -FilePath schtasks.exe -ArgumentList @('/Delete','/TN','"${taskName()}"','/F') -Verb RunAs -WindowStyle Hidden -Wait -PassThru; exit $p.ExitCode } catch { exit 1223 }`;
        await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]);
        if (await exists()) return false;
      }
    }
    fs.rmSync(this.recordFile, { force: true });
    return true;
  }
}
