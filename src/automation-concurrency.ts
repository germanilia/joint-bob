import type { DatabaseSync } from "node:sqlite";

/** Runs of one automation going at once, unless the automation says otherwise. */
export const DEFAULT_RUNS_AT_ONCE = 4;
/** Runs of one automation waiting in line, unless the automation says otherwise. */
export const DEFAULT_RUNS_WAITING = 15;
/** Runs of all automations going at once on a node, unless the node says otherwise. */
export const DEFAULT_NODE_RUNS_AT_ONCE = 15;
/** An automation stores 0 for "the default", so a changed default reaches every automation that never chose its own. */
export const runsAtOnce = (stored: number): number => stored || DEFAULT_RUNS_AT_ONCE;
export const runsWaiting = (stored: number): number => stored || DEFAULT_RUNS_WAITING;

/** A run came to an automation whose line was already full. */
export class AutomationQueueFull extends Error {
  constructor(readonly limit: number) { super(`Not started: ${limit} runs of this automation are already waiting for their turn.`); }
}

/** 0 means no limit on the node's total. */
export interface RunLimits {
  /** Runs of every automation on this node. */
  global: () => number;
  /** Runs of one automation going at once. */
  perAutomation: (automationId: string) => number;
  /** Runs of one automation waiting in line. */
  waiting: (automationId: string) => number;
}

interface Waiting { requestId: string; automationId: string; start: () => void }

/**
 * Decides which automation runs may start. A run holds a slot from the moment it starts until it ends; one that finds
 * no free slot waits in line and starts, in order, as slots free up. Slots live in memory: after a restart the runs
 * that were already going are followed by recovery (see `adopt`), the ones still in line come back from `QueueStore`.
 */
export class AutomationGate {
  private readonly held = new Map<string, string>();
  private readonly waiting: Waiting[] = [];
  private paused = false;

  constructor(private readonly limits: RunLimits) {}

  /** Paused runs take the normal durable waiting path even when slots are available. */
  setPaused(paused: boolean): void {
    this.paused = paused;
    if (!paused) this.pump();
  }

  runningRequests(): string[] {
    return [...this.held.keys()];
  }

  private mayStart(automationId: string): boolean {
    if (this.paused) return false;
    const global = this.limits.global();
    if (global > 0 && this.held.size >= global) return false;
    const own = this.limits.perAutomation(automationId);
    if (own > 0 && [...this.held.values()].filter(held => held === automationId).length >= own) return false;
    return true;
  }

  /** Starts the waiting runs that fit, oldest first. A run blocked by its own automation's limit does not hold up the others. */
  pump(): void {
    for (const entry of [...this.waiting]) {
      if (!this.mayStart(entry.automationId)) continue;
      this.waiting.splice(this.waiting.indexOf(entry), 1);
      this.held.set(entry.requestId, entry.automationId);
      entry.start();
    }
  }

  /**
   * Runs `work` once a slot is free and frees the slot when it ends. `onWait` is called when the run has to wait,
   * `onStart` when it gets its slot, before `work`.
   */
  async run<T>(entry: { requestId: string; automationId: string }, work: () => Promise<T>, hooks: { onWait?: () => void; onStart?: () => void } = {}): Promise<T> {
    await new Promise<void>((resolve, reject) => {
      const line: Waiting = { ...entry, start: resolve };
      this.waiting.push(line);
      this.pump();
      if (!this.waiting.includes(line)) return;
      if (this.waiting.filter(other => other.automationId === entry.automationId).length > this.limits.waiting(entry.automationId)) {
        this.waiting.splice(this.waiting.indexOf(line), 1);
        reject(new AutomationQueueFull(this.limits.waiting(entry.automationId)));
        return;
      }
      hooks.onWait?.();
    });
    hooks.onStart?.();
    try { return await work(); }
    finally { this.release(entry.requestId); }
  }

  /** True when a run of this automation would have to wait and its line is already at its limit. Such a run is refused. */
  lineIsFull(automationId: string): boolean {
    return !this.mayStart(automationId) && this.waiting.filter(entry => entry.automationId === automationId).length >= this.limits.waiting(automationId);
  }

  /** Counts a run that is already going, such as one picked up again after a restart, against the limits until it ends. */
  async adopt<T>(entry: { requestId: string; automationId: string }, running: Promise<T>): Promise<T> {
    this.held.set(entry.requestId, entry.automationId);
    try { return await running; }
    finally { this.release(entry.requestId); }
  }

  private release(requestId: string): void {
    this.held.delete(requestId);
    this.pump();
  }

  /** How many runs hold a slot and how many wait, for the settings page. */
  counts(): { running: number; waiting: number } {
    return { running: this.held.size, waiting: this.waiting.length };
  }
}

/** The runs still waiting for a slot, kept so a restart does not lose them. `payload` is what the run needs to start again. */
export class QueueStore {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS automation_wait_queue (
      request_id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('scheduled','webhook')), automation_id TEXT NOT NULL, payload TEXT, queued_at TEXT NOT NULL)`);
  }
  add(requestId: string, kind: "scheduled" | "webhook", automationId: string, payload: string | null): void {
    this.db.prepare("INSERT OR IGNORE INTO automation_wait_queue (request_id, kind, automation_id, payload, queued_at) VALUES (?, ?, ?, ?, ?)")
      .run(requestId, kind, automationId, payload, new Date().toISOString());
  }
  remove(requestId: string): void {
    this.db.prepare("DELETE FROM automation_wait_queue WHERE request_id = ?").run(requestId);
  }
  has(requestId: string): boolean {
    return Boolean(this.db.prepare("SELECT 1 FROM automation_wait_queue WHERE request_id = ?").get(requestId));
  }
  list(): Array<{ requestId: string; kind: "scheduled" | "webhook"; automationId: string; payload: string | null }> {
    return this.db.prepare("SELECT request_id AS requestId, kind, automation_id AS automationId, payload FROM automation_wait_queue ORDER BY queued_at, rowid")
      .all() as Array<{ requestId: string; kind: "scheduled" | "webhook"; automationId: string; payload: string | null }>;
  }
}
