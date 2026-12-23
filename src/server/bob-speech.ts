import { telegramSpoken } from "../webhook-telegram.js";

/** Bob's written words as he says them: no markdown, code, tables or addresses, and none of the app's own link tokens. */
export function bobSpokenText(markdown: string): string {
  return telegramSpoken(markdown.replace(/\[\[[^\]]*\]\]/g, "")).speech.replace(/[“”]/g, "").trim();
}
