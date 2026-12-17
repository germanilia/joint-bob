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
    if (result === undefined) throw new Error("The model did not return a complete action.");
    return result;
  }
}
