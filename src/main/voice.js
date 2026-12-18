// The DJ's voice: Windows' own speech voices (System.Speech, offline, free; French first), in one
// PowerShell process kept open. Each line becomes a WAV file the page plays under the music.
// (Electron gives the page no speech voices on Windows.)
import { spawn } from 'node:child_process';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const SCRIPT = String.raw`[Console]::InputEncoding = [Text.Encoding]::UTF8
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Speech
$s = New-Object System.Speech.Synthesis.SpeechSynthesizer
$fr = $s.GetInstalledVoices() | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -like 'fr*' } | Select-Object -First 1
if ($fr) { $s.SelectVoice($fr.VoiceInfo.Name) }
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $m = $null
  try {
    $m = $line | ConvertFrom-Json
    if ($m.list) {
      $names = @($s.GetInstalledVoices() | Where-Object { $_.Enabled } | ForEach-Object { $_.VoiceInfo.Name + '|' + $_.VoiceInfo.Culture.Name })
      [Console]::Out.WriteLine((@{ id = $m.id; voices = $names } | ConvertTo-Json -Compress))
      continue
    }
    if ($m.voice) { try { $s.SelectVoice([string]$m.voice) } catch {} } elseif ($fr) { $s.SelectVoice($fr.VoiceInfo.Name) }
    $s.Rate = [int]$m.rate
    $s.SetOutputToWaveFile([string]$m.file)
    $s.Speak([string]$m.text)
    $s.SetOutputToNull()
    [Console]::Out.WriteLine((@{ id = $m.id; ok = $true } | ConvertTo-Json -Compress))
  } catch {
    try { $s.SetOutputToNull() } catch {}
    [Console]::Out.WriteLine((@{ id = $(if ($m) { $m.id } else { 0 }); error = $_.Exception.Message } | ConvertTo-Json -Compress))
  }
}
`;

export class Voice {
  /** @param {string} dir a folder of our own (the script and the WAV files go there) */
  constructor(dir) { this.dir = dir; this.proc = null; this.seq = 0; this.waiting = new Map(); this.buf = ''; }

  async start() {
    if (this.proc) return;
    if (process.platform !== 'win32') throw new Error('Windows voices only');
    const file = join(this.dir, 'voice.ps1');
    await writeFile(file, `\ufeff${SCRIPT}`, 'utf8');
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] });
    this.proc = p;
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => {
      this.buf += d; let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i).trim(); this.buf = this.buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        const w = this.waiting.get(m.id); if (!w) continue;
        this.waiting.delete(m.id); clearTimeout(w.timer);
        if (m.error) w.reject(new Error(m.error)); else w.resolve(m);
      }
    });
    p.on('exit', () => { this.proc = null; for (const w of this.waiting.values()) w.reject(new Error('voice stopped')); this.waiting.clear(); });
    p.on('error', () => { this.proc = null; });
  }

  async ask(msg, ms = 15000) {
    await this.start();
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiting.delete(id); reject(new Error('voice timeout')); }, ms);
      this.waiting.set(id, { resolve, reject, timer });
      this.proc.stdin.write(`${JSON.stringify({ id, ...msg })}\n`);
    });
  }

  /** [{name, lang}], French first. */
  async list() {
    const r = await this.ask({ list: true });
    const v = (r.voices ?? []).map((x) => { const [name, lang] = String(x).split('|'); return { name, lang }; });
    return v.sort((a, b) => Number(/^fr/i.test(b.lang)) - Number(/^fr/i.test(a.lang)));
  }

  /** WAV bytes of a line said by `voice` (or the first French voice). */
  async say(text, voice = null, rate = 1) {
    const id = this.seq + 1;
    const file = join(this.dir, `voice-${process.pid}-${id}.wav`);
    try {
      await this.ask({ text: String(text).slice(0, 400), voice: voice ? String(voice).slice(0, 120) : null, rate: Math.max(-3, Math.min(4, Math.round(rate))), file });
      return await readFile(file);
    } finally { rm(file, { force: true }).catch(() => {}); }
  }

  stop() { try { this.proc?.stdin.end(); this.proc?.kill(); } catch { /* gone */ } this.proc = null; }
}
