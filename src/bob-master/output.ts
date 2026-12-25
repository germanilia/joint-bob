import type { EventEmitter } from "node:events";

// One JPEG in base64, or several.
export type Pictures = string | string[];
export const pictures = (image?: Pictures) => image === undefined ? [] : [image].flat();

// The model gave no whole answer: its connection dropped or went silent, or what came was cut short. Nothing was done
// with it, so Bob may ask once more.
export class Unanswered extends Error {}

// A model can be at a limit that clears by itself. Whoever waits for its answer hears how long it is until Bob asks again.
const waits = new Set<(ms: number) => void>();
export const tellWait = (ms: number) => { for (const told of waits) told(ms); };
export function onWait(told: (ms: number) => void) {
  waits.add(told);
  return () => { waits.delete(told); };
}

// Asks a second time, on a new connection, when the first gave no whole answer. The first is given up once it has been
// silent for this long: the slowest answers measured took under eight seconds in all. The second gets the time that is left.
export async function askTwice<Answer>(ask: (silence?: number) => Promise<Answer>, signal?: AbortSignal, silence = 8_000) {
  try { return await ask(silence); }
  catch (error) {
    if (!(error instanceof Unanswered) || signal?.aborted) throw error;
    return ask();
  }
}

// Calls `gone` once a connection brings nothing for that long: it can go dead without closing, and an answer on its way
// brings something all the time. Returns what ends the watch.
export function watchSilence(socket: EventEmitter, silence: number | undefined, gone: () => void) {
  if (silence === undefined) return () => {};
  const heard = () => { timer.refresh(); };
  const end = () => {
    clearTimeout(timer);
    socket.off("message", heard);
  };
  const timer = setTimeout(() => { end(); gone(); }, silence);
  socket.on("message", heard);
  return end;
}

// Providers send cumulative text. Only a complete, immutable record can trigger a step.
export class ModelOutput {
  private prefix = "";
  private readonly steps: unknown[] = [];

  constructor(private readonly onStep?: (step: unknown) => void) {}

  read(text: string): unknown {
    if (text.length > 1024 * 1024) throw new Error("The model response exceeded the size limit.");
    const content = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    if (!content.startsWith(this.prefix)) throw new Error("The model changed an issued step.");
    let rest = content.slice(this.prefix.length);
    while (rest.trim()) {
      const line = rest.trimStart().split("\n", 1)[0];
      let record;
      try {
        record = JSON.parse(line);
        if (typeof record === "string") record = JSON.parse(record);
        if (!record || typeof record !== "object") return;
      }
      catch {
        // A single legacy reply can be pretty-printed across several lines.
        if (!this.steps.length && content.endsWith("}")) {
          try { return JSON.parse(content); } catch { return; }
        }
        return;
      }
      if (!this.onStep || !("step" in record || "done" in record)) {
        if (this.steps.length || line !== content) throw new Error("The model mixed incompatible plan formats.");
        return record;
      }
      rest = rest.trimStart().slice(line.length);
      if (record.done === true && this.steps.length && !rest.trim() &&
          Object.keys(record).every(key => key === "done" || key === "reply")) {
        return { steps: this.steps, ...(record.reply === undefined ? {} : { reply: record.reply }) };
      }
      if (!("step" in record) || Object.keys(record).length !== 1 || this.steps.length >= 16) {
        throw new Error("The model returned an invalid plan record.");
      }
      this.onStep(record.step);
      this.steps.push(record.step);
      this.prefix = content.slice(0, content.length - rest.length);
    }
  }

  finish(text: string): unknown {
    const result = this.read(text);
    if (result === undefined) throw new Unanswered("The model did not return a complete action.");
    return result;
  }
}

// An answer in lines, each a JSON object of its own. A line counts as soon as it is complete, and one that is broken is left out.
export class LineOutput extends ModelOutput {
  count = 0;
  private taken = 0;

  constructor(private readonly onLine: (line: unknown) => void) { super(); }

  override read(text: string): undefined {
    for (let end; (end = text.indexOf("\n", this.taken)) >= 0; this.taken = end + 1) this.take(text.slice(this.taken, end));
  }

  override finish(text: string) {
    this.read(text);
    this.take(text.slice(this.taken));
    this.taken = text.length;
    if (!this.count) throw new Unanswered("The model did not return a complete line.");
    return this.count;
  }

  private take(text: string) {
    let line: unknown;
    try { line = JSON.parse(text.trim().replace(/,$/, "")); } catch { return; }
    if (typeof line !== "object" || line === null) return;
    this.count += 1;
    this.onLine(line);
  }
}
