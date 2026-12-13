/**
 * Splits a streaming LLM reply into speakable chunks so TTS can start on sentence 1
 * while the model is still writing sentence 2.
 *
 * - boundaries: . ! ? । … or newline, followed by whitespace (so "7.15" never splits)
 * - short fragments are merged forward ("Hey!" + "Kaisi ho?") — tiny TTS calls cost
 *   a full round trip each and sound choppy
 * - the first chunk uses a lower minimum to cut time-to-first-audio
 * - long unterminated runs are cut at a clause boundary
 */
export class SentenceSplitter {
  constructor({ minFirst = 12, min = 28, max = 200 } = {}) {
    this.minFirst = minFirst; this.min = min; this.max = max;
    this.buf = ''; this.emitted = 0;
  }

  _need() { return this.emitted === 0 ? this.minFirst : this.min; }

  push(delta) {
    this.buf += delta;
    const out = [];
    for (;;) {
      const chunk = this._take(false);
      if (chunk === null) break;
      out.push(chunk); this.emitted += 1;
    }
    return out;
  }

  flush() {
    const out = [];
    for (;;) {
      const chunk = this._take(true);
      if (chunk === null) break;
      out.push(chunk); this.emitted += 1;
    }
    return out;
  }

  _take(final) {
    const text = this.buf;
    if (!text.trim()) { if (final) this.buf = ''; return null; }

    const re = /[.!?।…]+["')\]]*\s+|\n+/g;
    let m; let cut = -1;
    while ((m = re.exec(text)) !== null) {
      const end = m.index + m[0].length;
      if (text.slice(0, end).trim().length >= this._need()) { cut = end; break; }
    }

    if (cut === -1 && final) cut = text.length;
    if (cut === -1 && text.length >= this.max) {
      const head = text.slice(0, this.max);
      const clause = Math.max(head.lastIndexOf(', '), head.lastIndexOf('; '), head.lastIndexOf(' — '), head.lastIndexOf(': '));
      cut = clause > this._need() ? clause + 2 : (head.lastIndexOf(' ') > 0 ? head.lastIndexOf(' ') + 1 : this.max);
    }
    // A terminator at the very end of the buffer has no trailing whitespace yet; wait for more.
    if (cut === -1) return null;

    const chunk = text.slice(0, cut).trim();
    this.buf = text.slice(cut);
    return chunk || null;
  }
}