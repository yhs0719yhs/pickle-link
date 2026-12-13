import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import path from 'node:path';
import { InputError, type KeyboardRequest, type MouseButton, type MouseRequest } from './types.js';
import { parseKeySequence, MAX_TEXT_LENGTH } from './keys.js';
import type { ResolvedPoint } from './geometry.js';

/**
 * Windows 원격 입력.
 *
 * 외부 프로그램을 설치하지 않고, Windows 에 기본으로 있는 Windows PowerShell 과
 * user32.dll 의 SendInput/SetCursorPos 만 씁니다. PowerShell 을 요청마다 새로 띄우면
 * Add-Type 컴파일 때문에 첫 동작이 1초 넘게 걸리므로, 한 번 띄운 프로세스를 두고
 * stdin/stdout 으로 JSON 한 줄씩 주고받습니다(상주 셸 워커와 같은 방식).
 */

export type PrimOp =
  | { op: 'move'; x: number; y: number; ms: number }
  | { op: 'button'; button: MouseButton; down: boolean }
  | { op: 'wheel'; amount: number; horizontal: boolean }
  | { op: 'key'; vk: number; down: boolean }
  | { op: 'text'; b64: string; intervalMs: number }
  | { op: 'paste'; b64: string }
  | { op: 'sleep'; ms: number };

const CLICK_PAUSE_MS = 45;
const CHORD_GAP_MS = 35;

function buttonOffset(button: MouseButton): number {
  return button === 'right' ? 1 : button === 'middle' ? 2 : 0;
}

function clampMs(value: unknown, fallback: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(Math.max(Math.round(value), 0), max);
}

function pressRelease(button: MouseButton): PrimOp[] {
  return [
    { op: 'button', button, down: true },
    { op: 'sleep', ms: CLICK_PAUSE_MS },
    { op: 'button', button, down: false },
  ];
}

/**
 * 마우스 요청 → PowerShell 이 순서대로 실행할 원시 동작 목록.
 * 좌표는 이미 물리 화면 픽셀로 환산된 값입니다.
 */
export function translateMouse(
  request: MouseRequest,
  points: { at?: ResolvedPoint; from?: ResolvedPoint; to?: ResolvedPoint } = {},
): PrimOp[] {
  const button = request.button ?? 'left';
  if (!['left', 'right', 'middle'].includes(button)) {
    throw new InputError('bad_request', `지원하지 않는 버튼입니다: ${String(button)}`);
  }
  const at = points.at;
  const moveTo = (point: ResolvedPoint | undefined, ms = 0): PrimOp[] => (point ? [{ op: 'move', x: point.x, y: point.y, ms }] : []);

  switch (request.action) {
    case 'move': {
      if (!at) throw new InputError('bad_request', 'move 에는 x·y 가 필요합니다.');
      return moveTo(at, clampMs(request.durationMs, 0, 5_000));
    }
    case 'click': {
      if (!at) throw new InputError('bad_request', 'click 에는 x·y 가 필요합니다.');
      return [...moveTo(at, clampMs(request.durationMs, 0, 2_000)), ...pressRelease(button)];
    }
    case 'doubleClick': {
      if (!at) throw new InputError('bad_request', 'doubleClick 에는 x·y 가 필요합니다.');
      return [
        ...moveTo(at, clampMs(request.durationMs, 0, 2_000)),
        ...pressRelease(button),
        { op: 'sleep', ms: 70 },
        ...pressRelease(button),
      ];
    }
    case 'down': {
      return [...moveTo(at), { op: 'button', button, down: true }];
    }
    case 'up': {
      return [...moveTo(at), { op: 'button', button, down: false }];
    }
    case 'drag': {
      const from = points.from;
      const to = points.to;
      if (!from || !to) throw new InputError('bad_request', 'drag 에는 from·to 좌표가 필요합니다.');
      return [
        ...moveTo(from),
        { op: 'sleep', ms: 40 },
        { op: 'button', button, down: true },
        { op: 'sleep', ms: 40 },
        ...moveTo(to, clampMs(request.durationMs, 320, 5_000)),
        { op: 'sleep', ms: 60 },
        { op: 'button', button, down: false },
      ];
    }
    case 'scroll': {
      const amount = request.amount;
      if (typeof amount !== 'number' || !Number.isFinite(amount) || amount === 0) {
        throw new InputError('bad_request', 'scroll 에는 0이 아닌 amount(휠 칸 수)가 필요합니다.');
      }
      if (Math.abs(amount) > 50) throw new InputError('bad_request', '한 번에 스크롤할 수 있는 양은 50칸까지입니다.');
      return [
        ...moveTo(at),
        { op: 'wheel', amount: Math.round(amount), horizontal: request.horizontal === true },
      ];
    }
    default: {
      throw new InputError('bad_request', `지원하지 않는 마우스 동작입니다: ${String((request as { action: string }).action)}`);
    }
  }
}

/** 키보드 요청 → 원시 동작 목록 */
export function translateKeyboard(request: KeyboardRequest): PrimOp[] {
  switch (request.action) {
    case 'type': {
      const text = String(request.text ?? '');
      if (!text) throw new InputError('bad_request', 'type 에는 text 가 필요합니다.');
      if (text.length > MAX_TEXT_LENGTH) {
        throw new InputError('bad_request', `한 번에 입력할 수 있는 글자는 ${MAX_TEXT_LENGTH}자까지입니다.`);
      }
      const b64 = Buffer.from(text, 'utf8').toString('base64');
      const mode = request.mode ?? 'auto';
      const nonAscii = /[^\x09\x0a\x0d\x20-\x7e]/.test(text);
      const interval = clampMs(request.intervalMs, 8, 200);
      // 한글·이모지는 SendInput 유니코드 주입이 먹지 않는 앱이 있어 클립보드 붙여넣기를 기본으로 씁니다.
      if (mode === 'clipboard' || (mode === 'auto' && nonAscii)) {
        return [{ op: 'paste', b64 }];
      }
      // 줄바꿈은 유니코드 문자보다 Enter 키로 확실하게 넣습니다.
      const ops: PrimOp[] = [];
      const lines = text.split(/\r?\n/);
      lines.forEach((line, index) => {
        if (index > 0) {
          ops.push({ op: 'key', vk: 0x0d, down: true }, { op: 'sleep', ms: 12 }, { op: 'key', vk: 0x0d, down: false });
        }
        if (line.length > 0) {
          ops.push({ op: 'text', b64: Buffer.from(line, 'utf8').toString('base64'), intervalMs: interval });
        }
      });
      return ops;
    }
    case 'press':
    case 'hotkey': {
      const chords = parseKeySequence(request.keys);
      const ops: PrimOp[] = [];
      for (const chord of chords) {
        const main = chord[chord.length - 1];
        if (main === undefined) continue;
        const modifiers = chord.slice(0, -1);
        for (const mod of modifiers) ops.push({ op: 'key', vk: mod, down: true });
        if (modifiers.length > 0) ops.push({ op: 'sleep', ms: 20 });
        ops.push({ op: 'key', vk: main, down: true });
        ops.push({ op: 'sleep', ms: 24 });
        ops.push({ op: 'key', vk: main, down: false });
        for (const mod of [...modifiers].reverse()) {
          ops.push({ op: 'sleep', ms: 16 });
          ops.push({ op: 'key', vk: mod, down: false });
        }
        ops.push({ op: 'sleep', ms: CHORD_GAP_MS });
      }
      return ops;
    }
    default: {
      throw new InputError('bad_request', `지원하지 않는 키보드 동작입니다: ${String((request as { action: string }).action)}`);
    }
  }
}

export function estimatedDurationMs(ops: PrimOp[]): number {
  let total = 400;
  for (const op of ops) {
    if (op.op === 'sleep') total += op.ms;
    else if (op.op === 'move') total += op.ms > 0 ? op.ms : 5;
    else if (op.op === 'text') {
      const length = Buffer.from(op.b64, 'base64').byteLength;
      total += 100 + length * (op.intervalMs + 6);
    } else if (op.op === 'paste') total += 600;
    else total += 25;
  }
  return total;
}

/** C# P/Invoke 헬퍼. Windows PowerShell 5.1 에서도 그대로 컴파일됩니다. */
export const CS_HELPER = `
using System;
using System.Runtime.InteropServices;

public static class PLI {
  public const uint KEYEVENTF_KEYUP = 0x0002;
  public const uint KEYEVENTF_UNICODE = 0x0004;

  [StructLayout(LayoutKind.Sequential)]
  public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Sequential)]
  public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }
  [StructLayout(LayoutKind.Explicit)]
  public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }
  [StructLayout(LayoutKind.Sequential)]
  public struct INPUT { public uint type; public INPUTUNION u; }
  [StructLayout(LayoutKind.Sequential)]
  public struct POINT { public int x; public int y; }

  [DllImport("user32.dll", SetLastError = true)]
  static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll", SetLastError = true)]
  public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll", EntryPoint = "SetProcessDpiAwarenessContext")]
  static extern bool SetProcessDpiAwarenessContextNative(IntPtr ctx);
  [DllImport("user32.dll", SetLastError = true)]
  static extern bool SetProcessDPIAware();

  /** 모니터별 DPI 인식으로 바꿔 커서 좌표가 실제 물리 픽셀과 일치하게 합니다. */
  public static void BecomeDpiAware() {
    try { SetProcessDpiAwarenessContextNative(new IntPtr(-4)); }
    catch { try { SetProcessDPIAware(); } catch {} }
  }

  public static int LastError() { return Marshal.GetLastWin32Error(); }

  static void Send(params INPUT[] inputs) {
    SendInput((uint)inputs.Length, inputs, Marshal.SizeOf(typeof(INPUT)));
  }

  public static void Mouse(uint flags, int data) {
    INPUT input = new INPUT();
    input.type = 0;
    input.u.mi.dwFlags = flags;
    input.u.mi.mouseData = (uint)data;
    Send(input);
  }

  public static void Key(ushort vk, bool up) {
    INPUT input = new INPUT();
    input.type = 1;
    input.u.ki.wVk = vk;
    input.u.ki.dwFlags = up ? KEYEVENTF_KEYUP : 0u;
    Send(input);
  }

  public static void Unicode(ushort code, bool up) {
    INPUT input = new INPUT();
    input.type = 1;
    input.u.ki.wScan = code;
    input.u.ki.dwFlags = KEYEVENTF_UNICODE | (up ? KEYEVENTF_KEYUP : 0u);
    Send(input);
  }
}
`;

const PS_LOOP = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$utf8 = New-Object System.Text.UTF8Encoding $false
[Console]::OutputEncoding = $utf8
$cs = @'
__CS_HELPER__
'@
Add-Type -TypeDefinition $cs -Language CSharp -ErrorAction Stop
[PLI]::BecomeDpiAware() | Out-Null

$stdin = New-Object System.IO.StreamReader([Console]::OpenStandardInput(), $utf8)
$stdout = New-Object System.IO.StreamWriter([Console]::OpenStandardOutput(), $utf8)
$stdout.AutoFlush = $true
$stdout.WriteLine('{"ready":true}')

while ($true) {
  $line = $stdin.ReadLine()
  if ($null -eq $line) { break }
  $line = $line.Trim()
  if ($line.Length -eq 0) { continue }
  $id = ''
  try {
    $req = $line | ConvertFrom-Json
    $id = [string]$req.id
    $ops = @($req.ops)
    foreach ($o in $ops) {
      $kind = [string]$o.op
      switch ($kind) {
        'move' {
          $tx = [int]$o.x
          $ty = [int]$o.y
          $ms = 0
          if ($null -ne $o.ms) { $ms = [int]$o.ms }
          if ($ms -le 0) {
            [PLI]::SetCursorPos($tx, $ty) | Out-Null
          } else {
            $p = New-Object PLI+POINT
            [PLI]::GetCursorPos([ref]$p) | Out-Null
            $sx = $p.x
            $sy = $p.y
            $steps = [int][Math]::Min(60, [Math]::Max(4, [Math]::Floor($ms / 16)))
            $delay = [int][Math]::Max(1, [Math]::Floor($ms / $steps))
            for ($i = 1; $i -le $steps; $i++) {
              $nx = [int]($sx + ($tx - $sx) * $i / $steps)
              $ny = [int]($sy + ($ty - $sy) * $i / $steps)
              [PLI]::SetCursorPos($nx, $ny) | Out-Null
              Start-Sleep -Milliseconds $delay
            }
            [PLI]::SetCursorPos($tx, $ty) | Out-Null
          }
        }
        'button' {
          $b = [string]$o.button
          $down = [bool]$o.down
          $flags = 0
          if ($b -eq 'left') { if ($down) { $flags = 0x0002 } else { $flags = 0x0004 } }
          elseif ($b -eq 'right') { if ($down) { $flags = 0x0008 } else { $flags = 0x0010 } }
          elseif ($b -eq 'middle') { if ($down) { $flags = 0x0020 } else { $flags = 0x0040 } }
          else { throw "unknown button: $b" }
          [PLI]::Mouse([uint32]$flags, 0)
          Start-Sleep -Milliseconds 10
        }
        'wheel' {
          $flags = 0x0800
          if ([bool]$o.horizontal) { $flags = 0x01000 }
          [PLI]::Mouse([uint32]$flags, [int]([int]$o.amount * 120))
          Start-Sleep -Milliseconds 20
        }
        'key' {
          [PLI]::Key([uint16]$o.vk, [bool]$o.down)
          Start-Sleep -Milliseconds 10
        }
        'text' {
          $text = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String([string]$o.b64))
          $iv = 8
          if ($null -ne $o.intervalMs) { $iv = [int]$o.intervalMs }
          foreach ($ch in $text.ToCharArray()) {
            [PLI]::Unicode([uint16][int][char]$ch, $false)
            [PLI]::Unicode([uint16][int][char]$ch, $true)
            if ($iv -gt 0) { Start-Sleep -Milliseconds $iv }
          }
        }
        'paste' {
          $text = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String([string]$o.b64))
          $prev = $null
          try { $prev = Get-Clipboard -Raw -Format Text } catch { $prev = $null }
          if ($prev -is [array]) { $prev = ($prev -join ([string][char]13 + [string][char]10)) }
          Set-Clipboard -Value $text
          Start-Sleep -Milliseconds 90
          [PLI]::Key([uint16]0x11, $false)
          [PLI]::Key([uint16]0x56, $false)
          Start-Sleep -Milliseconds 40
          [PLI]::Key([uint16]0x56, $true)
          [PLI]::Key([uint16]0x11, $true)
          Start-Sleep -Milliseconds 200
          if ($null -ne $prev) { try { Set-Clipboard -Value $prev } catch {} }
        }
        'sleep' {
          Start-Sleep -Milliseconds ([int]$o.ms)
        }
        default { throw "unknown op: $kind" }
      }
    }
    $resp = @{ id = $id; ok = $true; count = $ops.Count }
  } catch {
    $resp = @{ id = $id; ok = $false; error = $_.Exception.Message }
  }
  $stdout.WriteLine(($resp | ConvertTo-Json -Compress))
}
`;

/** PowerShell -EncodedCommand 로 넘길 전체 스크립트 */
export function buildBootstrapScript(csHelper: string = CS_HELPER): string {
  return PS_LOOP.replace('__CS_HELPER__', csHelper.trim())
    .split('\n')
    .map((line) => line.replace(/\r$/, ''))
    .join('\r\n');
}

export function encodePowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

export function defaultPowerShellPath(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.SystemRoot ?? env.windir ?? 'C:\\Windows';
  return path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

export interface InputHost {
  run(ops: PrimOp[], timeoutMs?: number): Promise<void>;
  dispose(): void;
}

export interface PowerShellHostOptions {
  powershellPath?: string;
  env?: NodeJS.ProcessEnv;
  spawnImpl?: typeof spawn;
  /** Add-Type 컴파일까지 기다리는 시간 */
  readyTimeoutMs?: number;
  logger?: (line: string) => void;
}

interface Pending {
  resolve: () => void;
  reject: (error: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * 상주 PowerShell 입력 호스트.
 * 프로세스가 죽으면 다음 요청에서 새로 띄웁니다(상주 셸 워커와 같은 복구 정책).
 */
export class PowerShellInputHost implements InputHost {
  private readonly options: PowerShellHostOptions;
  private proc: ChildProcessWithoutNullStreams | null = null;
  private ready = false;
  private starting: Promise<void> | null = null;
  private buffer = '';
  private stderrTail = '';
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();

  constructor(options: PowerShellHostOptions = {}) {
    this.options = options;
  }

  get isReady(): boolean {
    return this.ready && this.proc !== null && !this.proc.killed;
  }

  async run(ops: PrimOp[], timeoutMs = 15_000): Promise<void> {
    await this.ensureStarted();
    const proc = this.proc;
    if (!proc) throw new InputError('input_unavailable', 'PowerShell 입력 도우미를 시작하지 못했습니다.');
    const id = this.nextId++;
    const payload = JSON.stringify({ id, ops });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        // 응답이 없으면 입력 상태를 믿을 수 없으므로 프로세스를 버립니다.
        this.kill(new Error('입력 요청 시간이 초과되었습니다.'));
        reject(new InputError('input_timeout', '입력 요청 시간이 초과되었습니다.'));
      }, Math.max(2_000, timeoutMs));
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      proc.stdin.write(`${payload}\n`, 'utf8', (error) => {
        if (error) {
          this.pending.delete(id);
          clearTimeout(timer);
          this.kill(error);
          reject(new InputError('input_unavailable', `입력 도우미에 쓰지 못했습니다: ${error.message}`));
        }
      });
    });
  }

  /** 프로세스를 내리기만 합니다. 다음 요청이 오면 다시 띄웁니다(토글을 껐다 켜도 동작). */
  dispose(): void {
    this.kill(new Error('입력 도우미를 종료했습니다.'));
  }

  private kill(error: Error): void {
    const proc = this.proc;
    this.proc = null;
    this.ready = false;
    this.starting = null;
    this.buffer = '';
    for (const [, pending] of this.pending) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.pending.clear();
    if (proc && !proc.killed) {
      try {
        proc.kill();
      } catch {
        /* already gone */
      }
    }
  }

  private ensureStarted(): Promise<void> {
    if (this.isReady) return Promise.resolve();
    if (this.starting) return this.starting;
    this.starting = this.start();
    return this.starting;
  }

  private start(): Promise<void> {
    const spawnImpl = this.options.spawnImpl ?? spawn;
    const script = buildBootstrapScript();
    const exe = this.options.powershellPath ?? defaultPowerShellPath(this.options.env);
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.starting = null;
        reject(error);
      };
      const timer = setTimeout(() => {
        fail(new InputError('input_unavailable', 'PowerShell 입력 도우미가 제때 준비되지 않았습니다.'));
        this.kill(new Error('startup timeout'));
      }, this.options.readyTimeoutMs ?? 20_000);
      timer.unref?.();

      let proc: ChildProcessWithoutNullStreams;
      try {
        proc = spawnImpl(exe, ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encodePowerShell(script)], {
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        }) as ChildProcessWithoutNullStreams;
      } catch (error) {
        fail(new InputError('input_unavailable', error instanceof Error ? error.message : String(error)));
        return;
      }

      this.proc = proc;
      this.ready = false;
      this.buffer = '';
      this.stderrTail = '';

      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk: string) => {
        this.buffer += chunk;
        let index = this.buffer.indexOf('\n');
        while (index >= 0) {
          const line = this.buffer.slice(0, index).trim();
          this.buffer = this.buffer.slice(index + 1);
          index = this.buffer.indexOf('\n');
          if (line) this.handleLine(line, () => {
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              this.ready = true;
              this.starting = null;
              resolve();
            }
          });
        }
      });

      proc.stderr.setEncoding('utf8');
      proc.stderr.on('data', (chunk: string) => {
        this.stderrTail = `${this.stderrTail}${chunk}`.slice(-4_000);
        this.options.logger?.(`[input] ${String(chunk).trim()}`);
      });

      proc.on('error', (error) => {
        fail(new InputError('input_unavailable', `PowerShell 을 실행하지 못했습니다: ${error.message}`));
      });

      proc.on('exit', (code) => {
        const detail = this.stderrTail.trim();
        this.kill(new InputError('input_unavailable', `입력 도우미가 종료되었습니다 (code ${code ?? '?'})${detail ? `: ${detail.slice(-400)}` : ''}`));
        fail(new InputError('input_unavailable', `입력 도우미가 시작 중 종료되었습니다 (code ${code ?? '?'})`));
      });
    });
  }

  private handleLine(line: string, markReady: () => void): void {
    if (!line.startsWith('{')) return;
    let message: { ready?: boolean; id?: number | string; ok?: boolean; error?: string; count?: number };
    try {
      message = JSON.parse(line) as typeof message;
    } catch {
      return;
    }
    if (message.ready === true) {
      markReady();
      return;
    }
    const id = typeof message.id === 'number' ? message.id : Number.parseInt(String(message.id ?? ''), 10);
    if (!Number.isFinite(id)) return;
    const pending = this.pending.get(id);
    if (!pending) return;
    this.pending.delete(id);
    clearTimeout(pending.timer);
    if (message.ok === false) {
      pending.reject(new InputError('input_failed', message.error ?? '입력 동작이 실패했습니다.'));
      return;
    }
    pending.resolve();
  }
}
