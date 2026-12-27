// Requests to OpenAI about a whole organization, with one of its admin keys: what it costs, what it uses, which keys it has,
// and to revoke those. An admin key calls no models, and the keys that do are refused here.
import { setTimeout as wait } from "node:timers/promises";

/** A refusal by OpenAI; `status` is 0 when it did not answer. */
export class OpenAiError extends Error {
  constructor(message: string, readonly status: number) { super(message); this.name = "OpenAiError"; }
}

/** A list among them is sent as the same name several times. */
export type Asked = Record<string, string | number | boolean | string[]>;

export interface OpenAiClient {
  get<T>(path: string, asked?: Asked): Promise<T>;
  /** Everything in a list, page after page. */
  list<T extends { id: string }>(path: string, asked?: Asked): Promise<T[]>;
  /** What some days, hours or minutes had, page after page. `at` is when each of them began. */
  buckets<T>(path: string, asked: Asked): Promise<Array<{ at: number; results: T[] }>>;
  remove(path: string): Promise<void>;
}

const REQUEST_TIMEOUT_MS = 30_000, ATTEMPTS = 5;
const LIST_PAGE = 100;

/** Another address is only for tests, which have a stand-in for OpenAI. */
const addressOf = (path: string): URL => new URL(`/v1/organization${path}`, process.env.JOINT_BOB_OPENAI_API ?? "https://api.openai.com");

/** One request, its answer read. */
async function exchange(method: "GET" | "DELETE", url: URL, key: string): Promise<unknown> {
  let response: Response, text: string;
  try {
    response = await fetch(url, { method, headers: { authorization: `Bearer ${key}` }, redirect: "error", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    text = await response.text();
  } catch (error) {
    const { cause, name } = error as { cause?: { code?: string }; name: string };
    throw new OpenAiError(`${url.host} did not answer (${cause?.code ?? name})`, 0);
  }
  let answer: { error?: { message?: string } };
  try { answer = JSON.parse(text) as typeof answer; } catch { throw new OpenAiError(`${url.host} answered ${response.status} with something that is not JSON`, response.status); }
  if (!response.ok) throw new OpenAiError(answer.error?.message ?? `${url.host} answered ${response.status}`, response.status);
  return answer;
}

const worthRetrying = ({ status }: OpenAiError): boolean => status === 429 || status >= 500 || status === 0;

/** A client that asks with the key valid at that moment. When OpenAI is busy or wants fewer requests it is asked again, waiting longer each time. */
export function openAiClient(key: () => string): OpenAiClient {
  async function send(method: "GET" | "DELETE", path: string, asked: Asked = {}): Promise<unknown> {
    const url = addressOf(path);
    for (const [name, value] of Object.entries(asked)) for (const one of [value].flat()) url.searchParams.append(name, String(one));
    for (let attempt = 1; ; attempt += 1) {
      try { return await exchange(method, url, key()); }
      catch (error) { if (attempt === ATTEMPTS || !(error instanceof OpenAiError) || !worthRetrying(error)) throw error; }
      await wait(250 * 2 ** attempt * (0.75 + Math.random() / 2));
    }
  }
  const get = async <T>(path: string, asked?: Asked): Promise<T> => await send("GET", path, asked) as T;
  return {
    get,
    async list<T extends { id: string }>(path: string, asked: Asked = {}) {
      const found: T[] = [];
      let more: boolean;
      do {
        const page = await get<{ data: T[]; has_more: boolean }>(path, { ...asked, limit: LIST_PAGE, ...(found.length ? { after: found[found.length - 1].id } : {}) });
        found.push(...page.data);
        more = page.has_more;
      } while (more);
      return found;
    },
    async buckets<T>(path: string, asked: Asked) {
      const found: Array<{ at: number; results: T[] }> = [];
      let next: string | null = null;
      do {
        const page: { data: Array<{ start_time: number; results: T[] }>; next_page: string | null } = await get(path, { ...asked, ...(next ? { page: next } : {}) });
        found.push(...page.data.map(({ start_time: start, results }) => ({ at: start * 1000, results })));
        next = page.next_page;
      } while (next);
      return found;
    },
    remove: async (path) => { await send("DELETE", path); },
  };
}
