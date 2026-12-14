// Google Gemini with the user's own API key: plans the transitions and mashups of a set. The key is kept
// encrypted in the main process (userData/ai.json) and never sent back to the page. Only what a DJ reads
// on screen is sent (titles, BPM, keys, structure, where the vocals are): never the audio.
import { readFile, writeFile } from 'node:fs/promises';

export const DEFAULT_MODEL = 'gemini-flash-latest';
const ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta/models';

export class AiClient {
  /**
   * @param {string} file settings file (JSON: {geminiKey, model})
   * @param {(url: string, init?: object) => Promise<Response>} fetch
   */
  constructor(file, fetch, crypt = null) {
    this.file = file;
    this.fetch = fetch;
    this.crypt = crypt; // {encrypt(text) -> base64 | null, decrypt(base64) -> text}: the key is stored encrypted
    this.cfg = null;
  }

  async load() {
    if (!this.cfg) {
      const disk = JSON.parse(await readFile(this.file, 'utf8').catch(() => '{}'));
      let key = disk.geminiKey;
      if (disk.geminiKeyEnc && this.crypt) { try { key = this.crypt.decrypt(disk.geminiKeyEnc); } catch { key = undefined; } }
      this.cfg = { geminiKey: key || undefined, model: disk.model };
    }
    return this.cfg;
  }

  async save() {
    const c = this.cfg;
    const enc = c.geminiKey && this.crypt ? this.crypt.encrypt(c.geminiKey) : null;
    await writeFile(this.file, JSON.stringify({ model: c.model, ...(enc ? { geminiKeyEnc: enc } : { geminiKey: c.geminiKey }) }));
  }

  /** What the page may know: is a key set, which model. */
  async status() {
    const c = await this.load();
    return { hasKey: !!c.geminiKey, model: c.model || DEFAULT_MODEL, keyHint: c.geminiKey ? `…${c.geminiKey.slice(-4)}` : '' };
  }

  async configure({ key, model } = {}) {
    const c = await this.load();
    if (key !== undefined) {
      const k = String(key).trim();
      if (k && !/^[A-Za-z0-9_-]{20,100}$/.test(k)) throw new Error('Cela ne ressemble pas à une clé API Gemini');
      c.geminiKey = k || undefined;
    }
    if (model !== undefined) {
      const m = String(model).trim();
      if (m && !/^[a-z0-9.-]{3,60}$/.test(m)) throw new Error('Nom de modèle invalide');
      c.model = m || undefined;
    }
    await this.save();
    return this.status();
  }

  /**
   * Send a prompt, return the model's text answer. A model that is overloaded (503) or out of quota
   * for a moment (429) is asked again twice, a few seconds apart, then the default model is tried.
   */
  async ask(prompt, { wait = (ms) => new Promise((r) => setTimeout(r, ms)), timeoutMs = 30000 } = {}) {
    const c = await this.load();
    if (!c.geminiKey) throw new Error('Pas de clé API Gemini (Réglages IA)');
    if (typeof prompt !== 'string' || prompt.length > 60000) throw new Error('prompt too long');
    // the chosen model, then the default one, then the light one (often free when the others are overloaded)
    const models = [...new Set([c.model || DEFAULT_MODEL, DEFAULT_MODEL, 'gemini-flash-lite-latest'])];
    let last;
    for (const model of models) {
      for (const pause of [0, 2000, 5000]) {
        if (pause) await wait(pause);
        let res;
        try {
          res = await this.fetch(`${ENDPOINT}/${encodeURIComponent(model)}:generateContent`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': c.geminiKey },
            body: JSON.stringify({
              contents: [{ role: 'user', parts: [{ text: prompt }] }],
              generationConfig: { responseMimeType: 'application/json', temperature: 0.6 },
            }),
            // an overloaded model sometimes never answers: 30 s at most, then the next try
            signal: AbortSignal.timeout(timeoutMs),
          });
        } catch (err) {
          if (err?.name !== 'TimeoutError' && err?.name !== 'AbortError') throw err;
          last = new Error(`Gemini: no answer within ${timeoutMs / 1000} s`);
          continue;
        }
        const data = await res.json().catch(() => ({}));
        if (res.ok) {
          const text = (data.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? '').join('');
          if (!text) throw new Error('Gemini gave no answer');
          return text;
        }
        last = new Error(data?.error?.message ? `Gemini: ${data.error.message}` : `Gemini: HTTP ${res.status}`);
        if (res.status !== 503 && res.status !== 429) throw last; // a real refusal (key, model name…): no retry
      }
    }
    throw last;
  }
}
