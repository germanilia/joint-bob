// GPU machines: what costs most when it is started by mistake, and what whoever steals credentials starts first. The first
// one that runs is told as soon as somebody starts it, or tries to, before any list or bill has it.
import { fieldOf, textOf } from "./deeds.js";
import { machineMeter, type Meter } from "./inventory.js";
import type { PricedResource } from "./live.js";
import type { TrailRecord } from "./trail.js";

/** Machines with GPUs or other AI chips, as EC2 and SageMaker call them: g4dn.xlarge, p6-b200.48xlarge, ml.trn1.2xlarge. */
const GPU_TYPE = /(?<![\w.-])(?:ml\.)?(?:gr?[2-7]|p[2-6]|trn\d|inf\d|dl\d|vt\d)[\w-]*\.\w+/;
/** The first type of a GPU machine that a text names. */
export const gpuIn = (text: string): string | null => GPU_TYPE.exec(text)?.[0] ?? null;

/** What starts machines and names their type. The endpoint of a model is only known by the list. */
const STARTS = /^(ec2:(RunInstances|StartInstances)|sagemaker:Create(TrainingJob|HyperParameterTuningJob|ProcessingJob|TransformJob|NotebookInstance|App|Cluster))$/;
/** Somebody only asked whether they may. */
const ONLY_ASKED = "Client.DryRunOperation";

export interface GpuStart { type: string; count: number; /** What the list calls them, once they run. */ ids: string[] }

/** The GPU machines an event starts, or was to start. */
export function gpuStart({ event: { source, name }, error, request, response }: TrailRecord, listed: PricedResource[]): GpuStart | null {
  if (!STARTS.test(`${source}:${name}`) || error === ONLY_ASKED) return null;
  const said = JSON.stringify([request, response]), notebook = textOf(request, "notebookInstanceName");
  const ids = notebook ? [`notebook-instance/${notebook.toLowerCase()}`] : [...new Set([...said.matchAll(/"(i-[0-9a-f]{8,})"/g)].map(([, id]) => id))];
  // Who starts a stopped machine again does not say what it is.
  const type = gpuIn(said) ?? gpuIn(listed.find((resource) => ids.includes(resource.id))?.detail ?? "");
  return type ? { type, ids, count: ids.length || Number(fieldOf(request, "instanceCount") ?? fieldOf(request, "maxCount") ?? 1) } : null;
}

/** Whether another GPU machine ran before a time. */
export const gpuRanBefore = (listed: PricedResource[], ids: string[], at: number): boolean =>
  listed.some((resource) => resource.running && gpuIn(resource.detail) !== null && !ids.includes(resource.id) && !(resource.startedAt && Date.parse(resource.startedAt) >= at));

/** What an hour of such a machine is on the price list. SageMaker has nearly the same price for whatever it is used for. */
export const gpuMeter = (type: string): Meter => type.startsWith("ml.") ? { usage: `Host:${type}`, offer: "AmazonSageMaker", quantity: 1, per: "hour" } : machineMeter(type);

/** From this much an hour on it is serious. */
const SERIOUS_USD = 5;
export const gpuSeverity = (hourly: number | null): "medium" | "high" => (hourly ?? 0) >= SERIOUS_USD ? "high" : "medium";
