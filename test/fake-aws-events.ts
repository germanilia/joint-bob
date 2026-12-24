// What instant events need of AWS, for the stand-in (fake-aws.ts): queues, rules, trails and buckets. It has only what was made
// in it, and says so in the words of the real services when something is not there.
export class FakeRefusal extends Error { constructor(readonly code: string, message: string, readonly status = 400) { super(message); } }

export interface FakeTrail { name: string; region: string; /** Every region's events. */ everywhere: boolean; organization?: boolean; logging: boolean; selectors: object }
interface Queue { attributes: Record<string, string>; messages: Array<{ id: string; body: string; hiddenUntil: number }> }
interface Rule { pattern: any; state: string; targets: string[] }

const ALL = { EventSelectors: [{ ReadWriteType: "All", IncludeManagementEvents: true }] };
const BUCKET = /^\/([^/?]+)(?:\?([\w-]+))?/;

export function fakeEvents(accountId: () => string) {
  /** Queues and rules by region and name ("eu-central-1/joint-bob-events-…"), and the names of the files in each bucket. */
  const queues = new Map<string, Queue>(), rules = new Map<string, Rule>(), buckets = new Map<string, string[]>(), trails: FakeTrail[] = [], waiting = new Set<() => void>();
  /** Where no trail records yet, a region or a service of one ("eu-central-1 sns.amazonaws.com"), and the files that S3 does not delete. */
  const late = new Set<string>(), kept = new Set<string>();
  let count = 0;

  const queueAt = (region: string, { QueueUrl }: { QueueUrl: string }): Queue => {
    const queue = queues.get(`${region}/${QueueUrl.split("/").at(-1)}`);
    if (!queue) throw new FakeRefusal("com.amazonaws.sqs#QueueDoesNotExist", "The specified queue does not exist.");
    return queue;
  };
  const ruleAt = (region: string, name: string): Rule => {
    const rule = rules.get(`${region}/${name}`);
    if (!rule) throw new FakeRefusal("ResourceNotFoundException", `Rule ${name} does not exist on EventBus default.`);
    return rule;
  };
  const trailCalled = (name: string): FakeTrail => {
    const trail = trails.find((item) => name === item.name || name.endsWith(`:trail/${item.name}`));
    if (!trail) throw new FakeRefusal("TrailNotFoundException", `Unknown trail: ${name}`);
    return trail;
  };

  /** Brings a message to every queue of a region that a rule sends to, if a trail records there. GuardDuty needs no trail. */
  function deliver(region: string, type: string, detail: { eventSource?: string }): void {
    if (type !== "GuardDuty Finding" && (late.has(region) || late.has(`${region} ${detail.eventSource}`) || !trails.some((trail) => trail.logging && (trail.everywhere || trail.region === region)))) return;
    for (const [key, { targets }] of rules) if (key.startsWith(`${region}/`)) for (const target of targets) {
      count += 1;
      queues.get(`${region}/${target.split(":").at(-1)}`)?.messages.push({ id: `message-${count}`, body: JSON.stringify({ "detail-type": type, region, detail }), hiddenUntil: 0 });
    }
    for (const wake of waiting) wake();
  }

  async function receive(region: string, body: { QueueUrl: string; MaxNumberOfMessages: number; WaitTimeSeconds: number }): Promise<object> {
    const until = Date.now() + body.WaitTimeSeconds * 1000;
    for (;;) {
      const now = Date.now(), queue = queueAt(region, body), found = queue.messages.filter((message) => message.hiddenUntil <= now).slice(0, body.MaxNumberOfMessages);
      for (const message of found) message.hiddenUntil = now + Number(queue.attributes.VisibilityTimeout) * 1000;
      if (found.length) return { Messages: found.map(({ id, body: Body }) => ({ MessageId: id, ReceiptHandle: id, Body })) };
      if (now >= until) return {};
      await new Promise<void>((resolve) => {
        const wake = (): void => { clearTimeout(timer); waiting.delete(wake); resolve(); }, timer = setTimeout(wake, until - now);
        waiting.add(wake);
      });
    }
  }

  const json = new Map(Object.entries<(region: string, body: any) => object | Promise<object>>({
    "sqs:CreateQueue": (region, { QueueName, Attributes }) => { queues.set(`${region}/${QueueName}`, { attributes: Attributes, messages: queues.get(`${region}/${QueueName}`)?.messages ?? [] }); return {}; },
    "sqs:TagQueue": (region, body) => { queueAt(region, body); return {}; },
    "sqs:DeleteQueue": (region, body) => { queueAt(region, body); queues.delete(`${region}/${body.QueueUrl.split("/").at(-1)}`); return {}; },
    "sqs:ReceiveMessage": receive,
    "sqs:DeleteMessageBatch": (region, body) => {
      const queue = queueAt(region, body), done = body.Entries.map((entry: { ReceiptHandle: string }) => entry.ReceiptHandle);
      queue.messages = queue.messages.filter((message) => !done.includes(message.id));
      return { Successful: body.Entries.map(({ Id }: { Id: string }) => ({ Id })), Failed: [] };
    },
    "events:PutRule": (region, { Name, EventPattern, State }) => { rules.set(`${region}/${Name}`, { pattern: JSON.parse(EventPattern), state: State, targets: rules.get(`${region}/${Name}`)?.targets ?? [] }); return {}; },
    "events:PutTargets": (region, { Rule: name, Targets }) => { ruleAt(region, name).targets = Targets.map((target: { Arn: string }) => target.Arn); return { FailedEntryCount: 0, FailedEntries: [] }; },
    "events:RemoveTargets": (region, { Rule: name }) => { ruleAt(region, name).targets = []; return { FailedEntryCount: 0, FailedEntries: [] }; },
    "events:DeleteRule": (region, { Name }) => { rules.delete(`${region}/${Name}`); return {}; },
    "cloudtrail:DescribeTrails": (_region, { trailNameList }) => ({ trailList: trails.filter((trail) => !trailNameList || trailNameList.includes(trail.name)).map(({ name, region, everywhere, organization = false }) => ({ Name: name, TrailARN: `arn:aws:cloudtrail:${region}:${accountId()}:trail/${name}`, HomeRegion: region, IsMultiRegionTrail: everywhere, IsOrganizationTrail: organization })) }),
    "cloudtrail:GetTrailStatus": (_region, { Name }) => ({ IsLogging: trailCalled(Name).logging }),
    "cloudtrail:GetEventSelectors": (_region, { TrailName }) => trailCalled(TrailName).selectors,
    "cloudtrail:CreateTrail": (region, { Name, S3BucketName, IsMultiRegionTrail }) => {
      if (!buckets.has(S3BucketName)) throw new FakeRefusal("S3BucketDoesNotExistException", `S3 bucket ${S3BucketName} does not exist!`);
      trails.push({ name: Name, region, everywhere: IsMultiRegionTrail, logging: false, selectors: ALL });
      return {};
    },
    // The bucket gets its first file with the first events.
    "cloudtrail:StartLogging": (_region, { Name }) => { trailCalled(Name).logging = true; for (const [bucket, files] of buckets) if (bucket.startsWith(Name) && !files.length) files.push(`AWSLogs/${accountId()}/CloudTrail/a&b.json.gz`); return {}; },
    "cloudtrail:DeleteTrail": (_region, { Name }) => { trails.splice(trails.indexOf(trailCalled(Name)), 1); return {}; },
  }));

  /** A bucket, by its path. */
  function s3(method: string, path: string, body: string): string {
    const [, bucket, what] = BUCKET.exec(path)!, files = buckets.get(bucket);
    if (method === "PUT" && !what) { buckets.set(bucket, files ?? []); return ""; }
    if (!files) throw new FakeRefusal("NoSuchBucket", "The specified bucket does not exist", 404);
    if (method === "GET") return `<ListBucketResult>${files.map((name) => `<Contents><Key>${name.replace(/&/g, "&amp;")}</Key></Contents>`).join("")}</ListBucketResult>`;
    if (method === "POST") {
      buckets.set(bucket, files.filter((name) => kept.has(name) || !body.includes(`<Key>${name.replace(/&/g, "&amp;")}</Key>`)));
      return `<?xml version="1.0" encoding="UTF-8"?>\n<DeleteResult>${[...kept].map((name) => `<Error><Key>${name}</Key><Code>AccessDenied</Code><Message>Access Denied</Message></Error>`).join("")}</DeleteResult>`;
    }
    if (method === "DELETE") {
      if (files.length) throw new FakeRefusal("BucketNotEmpty", "The bucket you tried to delete is not empty", 409);
      buckets.delete(bucket);
    }
    return "";
  }

  return { queues, rules, trails, buckets, late, kept, deliver, json, s3, /** Whether nothing of it is left in the account. */ empty: () => !queues.size && !rules.size && !trails.length && !buckets.size };
}
export type FakeEvents = ReturnType<typeof fakeEvents>;
