// AWS on this machine, for the tests of the AWS costs: every service a check reads, and the metadata service of an EC2
// instance. The code under test finds it through AWS_ENDPOINT_URL and AWS_EC2_METADATA_SERVICE_ENDPOINT. It answers in
// the form the real services do, from an account the test describes and may change between checks.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { fakeEvents, FakeRefusal, type FakeEvents } from "./fake-aws-events.js";
import { fakeIam, type FakeUsers } from "./fake-iam.js";

export interface BillLine { service: string; /** The usage type as billed, with its region code. */ usage: string; region: string; usd: number; quantity: number; unit?: string; account?: string; tags?: Record<string, string>; credit?: boolean }
export interface FakeEvent { id: string; at: number; name: string; source: string; region: string; user?: string; role?: string; /** Root or AWSService, for what no user or role did; "" for what AWS names nobody for. */ identity?: string; from?: string; resources?: string[]; request?: object; response?: object; extra?: object; error?: string; /** What AWS said when it refused it. */ refusal?: string }

export interface FakeAccount extends FakeUsers {
  id: string;
  arn: string;
  /** The access keys AWS accepts, each with its session token when it is a temporary one, and whose it is if not that of `arn`. */
  keys: Record<string, { token?: string; arn?: string; /** AWS only says that too much is asked with it. */ busy?: boolean }>;
  /** The role of the instance the code runs on; null for an instance without one. */
  role: { name: string; accessKeyId: string; token: string } | null;
  regions: string[];
  accountNames: Record<string, string>;
  instances: Array<{ region: string; id: string; type: string; name?: string; state?: string; spot?: boolean; launched?: string; cpus?: number; tags?: Record<string, string> }>;
  /** The Auto Scaling groups. A machine is in one by its tag; what a group wants is what it has, unless it says otherwise. `refusal`: why AWS starts no machine for it. */
  groups: Array<{ region: string; name: string; min: number; max: number; desired?: number; tags?: Record<string, string>; refusal?: string }>;
  volumes: Array<{ region: string; id: string; type: string; size: number; name?: string; instance?: string; iops?: number; throughput?: number }>;
  addresses: Array<{ region: string; ip: string; instance?: string; allocation?: string }>;
  natGateways: Array<{ region: string; id: string; name?: string }>;
  databases: Array<{ region: string; name: string; type: string; engine: string; storage: number; twoZones?: boolean; status?: string; cluster?: string; storageType?: string }>;
  searchDomains: Array<{ region: string; name: string; type: string; count: number; warm?: { type: string; count: number } }>;
  endpoints: Array<{ region: string; name: string; type: string; count: number; status?: string }>;
  loadBalancers: Array<{ region: string; name: string; type: string }>;
  /** The clusters of EKS with the groups of their nodes, and what AWS says is wrong with each. */
  kubernetes: Array<{ region: string; name: string; version: string; support?: "STANDARD" | "EXTENDED"; issues?: string[]; nodes?: Array<{ name: string; status?: string; issues?: string[] }> }>;
  /** What AWS supports of Kubernetes, and until which day at no extra price. */
  kubernetesVersions: Array<{ version: string; status: string; standardUntil: string; extendedUntil: string }>;
  /** `wants`: how many tasks a service should have, when that is not what it has; `events`: what ECS says about it, the newest first; `failure`: why its deployment failed. */
  fargate: Array<{ region: string; cluster: string; service: string; tasks: number; /** How many of them are on spot capacity. */ spot?: number; cpu: number; memory: number; /** Between how many it scales by itself. */ scales?: { min: number; max: number }; wants?: number; events?: string[]; failure?: string }>;
  lightsail: Array<{ region: string; name: string; bundle: string; memory: number; state?: string; created?: string }>;
  /** How many vCPUs were in use in an hour, as AWS counts them for a quota ("EC2 G/OnDemand"). */
  cpusInUse(region: string, quota: string, hour: number): number;
  bill(day: string): BillLine[];
  /** What AWS expects a day to cost; null while it has too little history. */
  forecast: ((day: string) => number) | null;
  anomalies: object[];
  events: FakeEvent[];
  /** What a metric ("AWS/Bedrock|InputTokenCount") counts in an hour. */
  metrics(metric: string, region: string, hour: number): number;
  /** How many resources a search for a metric finds; they share what it counts. */
  series: number;
  /** What a metric that is looked at by itself has from a time on, such as the "AWS/RDS|DatabaseConnections" of orders; nothing where it has no value. Of several dimensions the values are joined with "|". */
  databaseUse: Array<{ region: string; name: string; metric: string; at(time: number): number | undefined }>;
  /** What GuardDuty found, by the regions it is switched on in. */
  guardDuty: Record<string, Array<{ id: string; updatedAt: string }>>;
  /** Public prices, by usage type as billed. */
  prices: Record<string, number>;
  /** The ARNs that carry the tag the project follows. */
  tagged: string[];
  /** Roles that others may take, each with the temporary key they get, which is one of `keys`. */
  roles: Array<{ arn: string; accessKeyId: string; token: string; externalId?: string }>;
  /** Which models Bedrock's tokens went to, each with its part of what `metrics` counts. */
  models: Record<string, number>;
  /** What the price lists of Bedrock have. */
  tokenPrices: Array<{ list: "AmazonBedrock" | "AmazonBedrockFoundationModels"; region: string; model: string; type: string; usage: string; usd: number; unit: string }>;
}

export const emptyAccount = (): FakeAccount => ({
  id: "111122223333", arn: "arn:aws:iam::111122223333:user/costs", keys: { AKIATEST: {} }, role: null, regions: ["us-east-1", "eu-central-1"], accountNames: {}, instances: [], groups: [], volumes: [], addresses: [], natGateways: [], databases: [], searchDomains: [], endpoints: [],
  loadBalancers: [], kubernetes: [], kubernetesVersions: [], fargate: [], lightsail: [], cpusInUse: () => 0, bill: () => [], forecast: null, anomalies: [], events: [], metrics: () => 0, series: 1, databaseUse: [], guardDuty: {}, prices: {}, tagged: [], roles: [], models: { "anthropic.claude-sonnet-5-6": 1 }, tokenPrices: [], users: [], looseDevices: [], lateLists: 0,
});

export interface FakeRequest { service: string; region: string; action: string; key: string; body: any }
export interface FakeAws {
  url: string; account: FakeAccount; /** More accounts, each found by its own keys. */ others: FakeAccount[]; requests: FakeRequest[];
  /** What the credentials may not do: "cloudtrail:LookupEvents", one of its lookups "cloudtrail:LookupEvents of ConsoleLogin", a whole service "ce:*", or any of these in one region: "rds:* in us-west-2". */
  refused: Set<string>;
  /** Regions the company's organization keeps closed with a service control policy, as AWS Control Tower does. */
  closed: Set<string>;
  /** What was made in `account` for instant events. */
  made: FakeEvents;
  /** Something is done, in `account` or in another one: its event history has it, and so has every queue there that waits for it. */
  happen(event: FakeEvent, owner?: FakeAccount): void;
  close(): Promise<void>;
}
/** What such a policy leaves out, since it is not about one region. */
const EVERYWHERE = /^(sts|ce|pricing):|^ec2:DescribeRegions$|^cloudtrail:LookupEvents$/;

type Xml = string;
const escape = (value: unknown): string => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;");
const tag = (name: string, value: unknown): Xml => value === undefined ? "" : `<${name}>${escape(value)}</${name}>`;
const box = (name: string, ...content: Xml[]): Xml => `<${name}>${content.join("")}</${name}>`;
const items = (name: string, list: Xml[], entry = "item"): Xml => box(name, ...list.map((item) => box(entry, item)));
const tagged = (tags: Record<string, string>): Xml => Object.keys(tags).length ? items("tagSet", Object.entries(tags).map(([key, value]) => tag("key", key) + tag("value", value))) : "";
const named = (name: string | undefined, tags: Record<string, string> = {}): Xml => tagged({ ...(name ? { Name: name } : {}), ...tags });
export const GROUP_TAG = "aws:autoscaling:groupName";

/** What the services that answer in XML say, by "service:Action". */
const XML = new Map(Object.entries<(account: FakeAccount, region: string, form: URLSearchParams) => Xml>({
  "sts:GetCallerIdentity": ({ id, arn }) => box("GetCallerIdentityResult", tag("Arn", arn), tag("UserId", "AIDATEST"), tag("Account", id)),
  "ec2:DescribeRegions": ({ regions }) => items("regionInfo", regions.map((region) => tag("regionName", region))),
  "ec2:DescribeInstances": ({ instances }, region) => items("reservationSet", instances.filter((item) => item.region === region).map((item) => items("instancesSet", [
    tag("instanceId", item.id) + tag("instanceType", item.type) + box("instanceState", tag("name", item.state ?? "running")) + tag("launchTime", item.launched ?? "2026-01-01T00:00:00Z") + box("placement", tag("tenancy", "default"))
      + tag("platformDetails", "Linux/UNIX") + tag("usageOperation", "RunInstances") + (item.spot ? tag("instanceLifecycle", "spot") : "") + box("cpuOptions", tag("coreCount", (item.cpus ?? 2) / 2), tag("threadsPerCore", 2)) + named(item.name, item.tags)]))),
  "ec2:DescribeVolumes": ({ volumes }, region) => items("volumeSet", volumes.filter((item) => item.region === region).map((item) =>
    tag("volumeId", item.id) + tag("size", item.size) + tag("volumeType", item.type) + tag("status", item.instance ? "in-use" : "available") + tag("iops", item.iops ?? 3000) + tag("throughput", item.throughput ?? 125) + tag("createTime", "2026-01-01T00:00:00Z")
      + items("attachmentSet", item.instance ? [tag("instanceId", item.instance)] : []) + named(item.name))),
  "ec2:DescribeNetworkInterfaces": ({ addresses, instances }, region) => items("networkInterfaceSet", addresses.filter((item) => item.region === region && item.instance).map((item) =>
    tag("networkInterfaceId", `eni-${item.ip}`) + box("attachment", tag("instanceId", item.instance), tag("attachTime", instances.find(({ id }) => id === item.instance)?.launched)) + items("privateIpAddressesSet", [box("association", tag("publicIp", item.ip))]))),
  "ec2:DescribeAddresses": ({ addresses }, region) => items("addressesSet", addresses.filter((item) => item.region === region && !item.instance).map((item) => tag("publicIp", item.ip) + tag("allocationId", item.allocation ?? "eipalloc-1"))),
  "ec2:DescribeNatGateways": ({ natGateways }, region) => items("natGatewaySet", natGateways.filter((item) => item.region === region).map((item) => tag("natGatewayId", item.id) + tag("state", "available") + tag("createTime", "2026-01-01T00:00:00Z") + named(item.name))),
  "ec2:DescribeVpcEndpoints": () => items("vpcEndpointSet", []),
  "ec2:DescribeSpotPriceHistory": () => items("spotPriceHistorySet", [tag("spotPrice", "0.030000"), tag("spotPrice", "0.040000")]),
  "elasticloadbalancing:DescribeLoadBalancers": ({ loadBalancers }, region, form) => box("DescribeLoadBalancersResult", form.get("Version") === "2015-12-01" ? items("LoadBalancers", loadBalancers.filter((item) => item.region === region).map((item) =>
    tag("LoadBalancerArn", `arn:aws:elasticloadbalancing:${region}:111122223333:loadbalancer/app/${item.name}/50dc6c495c0c9188`) + tag("LoadBalancerName", item.name) + tag("Type", item.type) + tag("CreatedTime", "2026-01-01T00:00:00Z")), "member") : items("LoadBalancerDescriptions", [])),
  "rds:DescribeDBInstances": ({ databases }, region) => box("DescribeDBInstancesResult", items("DBInstances", databases.filter((item) => item.region === region).map((item) =>
    tag("DBInstanceIdentifier", item.name) + tag("DBInstanceClass", item.type) + tag("Engine", item.engine) + tag("DBInstanceStatus", item.status ?? "available") + tag("MultiAZ", item.twoZones ?? false) + tag("StorageType", item.storageType ?? "gp3") + tag("DBClusterIdentifier", item.cluster) + tag("AllocatedStorage", item.storage)
      + tag("InstanceCreateTime", "2026-01-01T00:00:00Z")), "DBInstance")),
  "autoscaling:DescribeAutoScalingGroups": ({ groups, instances }, region) => box("DescribeAutoScalingGroupsResult", items("AutoScalingGroups", groups.filter((item) => item.region === region).map(({ name, min, max, desired, tags = {} }) => {
    const machines = instances.filter((item) => item.region === region && item.tags?.[GROUP_TAG] === name);
    return tag("AutoScalingGroupName", name) + tag("MinSize", min) + tag("MaxSize", max) + tag("DesiredCapacity", desired ?? machines.length) + items("Instances", machines.map(({ id, state = "running" }) => tag("InstanceId", id) + tag("LifecycleState", state === "running" ? "InService" : "Pending") + tag("HealthStatus", "Healthy")), "member") + items("Tags", Object.entries(tags).map(([key, value]) => tag("Key", key) + tag("Value", value)), "member");
  }), "member")),
  "autoscaling:DescribeScalingActivities": ({ groups }, region, form) => box("DescribeScalingActivitiesResult", items("Activities", groups.filter((item) => item.region === region && item.name === form.get("AutoScalingGroupName")).flatMap(({ refusal }) => refusal ? [tag("StatusCode", "Failed") + tag("StatusMessage", refusal)] : [tag("StatusCode", "Successful")]), "member")),
  "elasticache:DescribeCacheClusters": () => box("DescribeCacheClustersResult", items("CacheClusters", [])),
  "redshift:DescribeClusters": () => box("DescribeClustersResult", items("Clusters", [])),
}));

const DAY = 86_400_000;
const daysOf = ({ Start, End }: { Start: string; End: string }): string[] => {
  const days: string[] = [];
  for (let at = Date.parse(Start); at < Date.parse(End); at += DAY) days.push(new Date(at).toISOString().slice(0, 10));
  return days;
};

/** Whether a line of the bill passes a Cost Explorer filter. */
function passes(filter: any, line: BillLine, account: FakeAccount): boolean {
  if (!filter) return true;
  if (filter.And) return filter.And.every((part: any) => passes(part, line, account));
  if (filter.Not) return !passes(filter.Not, line, account);
  if (filter.Tags) return filter.Tags.Values.includes(line.tags?.[filter.Tags.Key] ?? "");
  if (filter.Dimensions.Key === "LINKED_ACCOUNT") return filter.Dimensions.Values.includes(line.account ?? account.id);
  return filter.Dimensions.Key === "RECORD_TYPE" && filter.Dimensions.Values.includes(line.credit ? "Credit" : "Usage");
}

function costAndUsage(account: FakeAccount, { TimePeriod, GroupBy, Filter }: any): object {
  const keyOf = (group: { Type: string; Key: string }, line: BillLine): string => group.Type === "TAG" ? `${group.Key}$${line.tags?.[group.Key] ?? ""}`
    : { SERVICE: line.service, USAGE_TYPE: line.usage, REGION: line.region, LINKED_ACCOUNT: line.account ?? account.id }[group.Key]!;
  const accounts = new Set<string>();
  const ResultsByTime = daysOf(TimePeriod).map((day) => {
    const groups = new Map<string, { Keys: string[]; usd: number; quantity: number; unit: string }>();
    for (const line of account.bill(day)) {
      if (!passes(Filter, line, account)) continue;
      const Keys = GroupBy.map((group: { Type: string; Key: string }) => keyOf(group, line)), known = groups.get(Keys.join("\n")) ?? { Keys, usd: 0, quantity: 0, unit: line.unit ?? "Hrs" };
      known.usd += line.usd;
      known.quantity += line.quantity;
      groups.set(Keys.join("\n"), known);
      accounts.add(line.account ?? account.id);
    }
    const money = (Amount: number, Unit = "USD") => ({ Amount: String(Amount), Unit });
    return { TimePeriod: { Start: day }, Estimated: true, Groups: [...groups.values()].map(({ Keys, usd, quantity, unit }) => ({ Keys, Metrics: { UnblendedCost: money(usd), AmortizedCost: money(usd), UsageQuantity: money(quantity, unit) } })) };
  });
  return { ResultsByTime, DimensionValueAttributes: GroupBy[0].Key === "LINKED_ACCOUNT" ? [...accounts].map((Value) => ({ Value, Attributes: { description: account.accountNames[Value] ?? "" } })) : [] };
}

/** Adds up each period hour by hour, as CloudWatch does: use is not the same at noon and at night. */
function metricData(account: FakeAccount, region: string, { StartTime, EndTime, MetricDataQueries }: any): object {
  return { MetricDataResults: MetricDataQueries.flatMap((query: any) => {
    if (query.MetricStat?.Metric.Namespace === "AWS/Usage") {
      const { Service, Class } = Object.fromEntries(query.MetricStat.Metric.Dimensions.map(({ Name, Value }: { Name: string; Value: string }) => [Name, Value])), Timestamps = Array.from({ length: Math.ceil((EndTime - StartTime) / 3600) }, (_, index) => StartTime + index * 3600);
      return { Id: query.Id, Timestamps, Values: Timestamps.map((at) => account.cpusInUse(region, `${Service} ${Class}`, at * 1000)) };
    }
    const [, namespace, name, seconds] = query.Expression ? /\{"?([^,"}]+)"?[^}]*\} MetricName="([^"]+)"', '\w+', (\d+)\)/.exec(query.Expression)! : [, query.MetricStat.Metric.Namespace, query.MetricStat.Metric.MetricName, query.MetricStat.Period];
    const period = Number(seconds), step = Math.min(period, 3600), values: number[] = [];
    for (let from = StartTime; from < EndTime; from += period) {
      let used = 0;
      for (let at = from; at < from + period; at += step) used += account.metrics(`${namespace}|${name}`, region, at * 1000) * step / 3600;
      values.push(used);
    }
    const Timestamps = values.map((_, index) => StartTime + index * period), series = (Label: string | undefined, Values: number[]) => ({ Id: query.Id, Label, Timestamps, Values });
    // A minute in which nobody asks a model has no value, and a model that nobody asks at all is not found.
    if (query.Expression && namespace === "AWS/Bedrock") {
      const used = Timestamps.flatMap((at, index) => values[index] > 0 ? [{ at, tokens: values[index] }] : []);
      return used.length ? Object.entries(account.models).map(([Label, part]) => ({ Id: query.Id, Label, Timestamps: used.map(({ at }) => at), Values: used.map(({ tokens }) => tokens * part) })) : [];
    }
    // One that is asked for by its dimensions is answered in any case, and those that are searched for only when they are there.
    if (query.Label) {
      const found = account.databaseUse.filter((item) => item.region === region && item.metric === `${namespace}|${name}` && (query.Expression || item.name === query.Label)), points = ({ at }: FakeAccount["databaseUse"][number]) => Timestamps.map((time) => ({ time, value: at(time * 1000) })).filter(({ value }) => value !== undefined);
      return found.length || query.Expression ? found.map((item) => ({ Id: query.Id, Label: item.name, Timestamps: points(item).map(({ time }) => time), Values: points(item).map(({ value }) => value) })) : [{ Id: query.Id, Label: query.Label, Timestamps: [], Values: [] }];
    }
    return Array.from({ length: query.Expression ? account.series : 1 }, () => series(undefined, values.map((value) => query.Expression ? value / account.series : value)));
  }) };
}

/** The one thing CloudTrail can be asked for at a time. */
const ASKED = new Map(Object.entries<(event: FakeEvent) => string | undefined>({
  ReadOnly: ({ name }) => String(/^(Get|List|Describe|Lookup)/.test(name)), EventName: ({ name }) => name, EventSource: ({ source }) => `${source}.amazonaws.com`, Username: ({ user }) => user,
}));

/** An event as CloudTrail records it. */
export const recorded = (account: FakeAccount, event: FakeEvent): object => ({
  eventID: event.id, eventName: event.name, eventTime: new Date(event.at).toISOString().replace(/\.\d+Z$/, "Z"), eventSource: `${event.source}.amazonaws.com`, awsRegion: event.region, errorCode: event.error, errorMessage: event.refusal, sourceIPAddress: event.from ?? "198.51.100.7",
  requestParameters: event.request ?? null, responseElements: event.response ?? null, additionalEventData: event.extra,
  userIdentity: event.role ? { type: "AssumedRole", arn: `arn:aws:sts::${account.id}:assumed-role/${event.role}/${event.user}`, sessionContext: { sessionIssuer: { userName: event.role } } } : event.identity === "" ? { accountId: account.id, invokedBy: event.user } : { type: event.identity ?? "IAMUser", userName: event.user },
});

function lookupEvents(account: FakeAccount, region: string, { LookupAttributes: [{ AttributeKey, AttributeValue }], StartTime, EndTime, MaxResults, NextToken }: any): object {
  const found = account.events.filter((event) => event.region === region && ASKED.get(AttributeKey)!(event) === AttributeValue && event.at >= StartTime * 1000 && event.at <= EndTime * 1000).sort((left, right) => right.at - left.at), first = Number(NextToken ?? 0);
  return { ...(found.length > first + MaxResults ? { NextToken: String(first + MaxResults) } : {}), Events: found.slice(first, first + MaxResults).map((event) => ({
    EventId: event.id, EventName: event.name, EventTime: event.at / 1000, EventSource: `${event.source}.amazonaws.com`, Username: event.user, Resources: (event.resources ?? []).map((ResourceName) => ({ ResourceName })),
    CloudTrailEvent: JSON.stringify(recorded(account, event)) })) };
}

/** What the services that speak JSON say, by "service:Action". */
const JSONS = new Map(Object.entries<(account: FakeAccount, region: string, body: any) => object>({
  "ce:GetCostAndUsage": (account, _region, body) => costAndUsage(account, body),
  "ce:GetCostForecast": ({ forecast }, _region, { TimePeriod }) => ({ ForecastResultsByTime: daysOf(TimePeriod).map((day) => ({ TimePeriod: { Start: day }, MeanValue: String(forecast!(day)), PredictionIntervalLowerBound: String(forecast!(day) * 0.8), PredictionIntervalUpperBound: String(forecast!(day) * 1.25) })) }),
  "ce:GetAnomalies": ({ anomalies }) => ({ Anomalies: anomalies }),
  "monitoring:GetMetricData": metricData,
  "cloudtrail:LookupEvents": lookupEvents,
  "pricing:GetProducts": ({ prices, tokenPrices }, _region, { ServiceCode, Filters }) => {
    const asked = Object.fromEntries(Filters.map(({ Field, Value }: { Field: string; Value: string }) => [Field, Value])), usd = prices[asked.usagetype];
    const product = (attributes: object, price: number, unit: string): string => JSON.stringify({ product: { attributes }, terms: { OnDemand: { a: { priceDimensions: { b: { beginRange: "0", unit, pricePerUnit: { USD: String(price) } } } } } } });
    if (asked.feature) return { PriceList: tokenPrices.filter((item) => item.list === ServiceCode && item.region === asked.regionCode).map(({ model, type, usage, unit, ...item }) => product({ model, inferenceType: type, usagetype: usage }, item.usd, unit)) };
    return { PriceList: usd === undefined ? [] : [product({ usagetype: asked.usagetype }, usd, "Hrs")] };
  },
  "tagging:GetResources": ({ tagged }, region) => ({ PaginationToken: "", ResourceTagMappingList: tagged.filter((arn) => arn.split(":")[3] === region).map((ResourceARN) => ({ ResourceARN })) }),
  "application-autoscaling:DescribeScalableTargets": ({ fargate }, region) => ({ ScalableTargets: fargate.flatMap((item) => item.region === region && item.scales ? [{ ResourceId: `service/${item.cluster}/${item.service}`, MinCapacity: item.scales.min, MaxCapacity: item.scales.max }] : []) }),
  "ecs:ListClusters": ({ fargate }, region) => ({ clusterArns: [...new Set(fargate.filter((item) => item.region === region).map((item) => `arn:aws:ecs:${region}:111122223333:cluster/${item.cluster}`))] }),
  "ecs:ListTasks": ({ fargate }, region, { cluster }) => ({ taskArns: fargate.filter((item) => item.region === region && cluster.endsWith(`/${item.cluster}`)).flatMap((item) => Array.from({ length: item.tasks }, (_, index) => `${item.service}#${index}`)) }),
  "ecs:ListServices": ({ fargate }, region, { cluster }) => ({ serviceArns: fargate.filter((item) => item.region === region && cluster.endsWith(`/${item.cluster}`)).map((item) => `arn:aws:ecs:${region}:111122223333:service/${item.cluster}/${item.service}`) }),
  "ecs:DescribeServices": ({ fargate }, _region, { cluster, services }) => ({ services: services.map((serviceArn: string) => {
    const { service, tasks, wants = tasks, events = [], failure } = fargate.find((item) => serviceArn.endsWith(`/${item.cluster}/${item.service}`))!;
    return { serviceArn, serviceName: service, clusterArn: cluster, status: "ACTIVE", desiredCount: wants, runningCount: tasks, events: events.map((message) => ({ message })), deployments: [{ status: "PRIMARY", rolloutState: failure ? "FAILED" : "COMPLETED", rolloutStateReason: failure }] };
  }) }),
  "ecs:DescribeTasks": ({ fargate }, _region, { tasks }) => ({ tasks: tasks.map((taskArn: string) => {
    const [service, index] = taskArn.split("#"), item = fargate.find((entry) => entry.service === service)!;
    return { taskArn, capacityProviderName: Number(index) < (item.spot ?? 0) ? "FARGATE_SPOT" : "FARGATE", group: `service:${item.service}`, cpu: String(item.cpu * 1024), memory: String(item.memory * 1024), startedAt: 1_767_225_600 };
  }) }),
  "lightsail:GetInstances": ({ lightsail }, region) => ({ instances: lightsail.filter((item) => item.region === region).map(({ name, bundle, memory, state = "running", created = "2026-01-01T00:00:00Z" }) => ({
    name, arn: `arn:aws:lightsail:${region}:111122223333:Instance/${name}`, bundleId: bundle, createdAt: Date.parse(created) / 1000, state: { name: state }, hardware: { ramSizeInGb: memory } })) }),
  "sagemaker:ListEndpoints": ({ endpoints }, region, { StatusEquals }) => ({ Endpoints: endpoints.filter((item) => item.region === region && (!StatusEquals || StatusEquals === (item.status ?? "InService"))).map((item) => ({ EndpointName: item.name, EndpointStatus: item.status ?? "InService", CreationTime: 1_767_225_600 })) }),
  "sagemaker:DescribeEndpoint": ({ endpoints }, _region, { EndpointName }) => ({ EndpointConfigName: EndpointName, ProductionVariants: [{ VariantName: "main", CurrentInstanceCount: endpoints.find((item) => item.name === EndpointName)!.count }] }),
  "sagemaker:DescribeEndpointConfig": ({ endpoints }, _region, { EndpointConfigName }) => ({ ProductionVariants: [{ VariantName: "main", InstanceType: endpoints.find((item) => item.name === EndpointConfigName)!.type }] }),
  "sagemaker:ListNotebookInstances": () => ({ NotebookInstances: [] }),
}));

/** The services with a REST address, by path. */
function rest(account: FakeAccount, service: string, region: string, path: string, body: any): object {
  if (service === "guardduty") {
    const found = account.guardDuty[region];
    if (path === "/detector") return { detectorIds: found ? ["detector-1"] : [] };
    if (path.endsWith("/get")) return { findings: found.filter(({ id }) => body.findingIds.includes(id)) };
    return { findingIds: found.filter(({ updatedAt }) => Date.parse(updatedAt) >= body.findingCriteria.criterion.updatedAt.greaterThanOrEqual).map(({ id }) => id) };
  }
  if (service === "es") {
    const domains = account.searchDomains.filter((item) => item.region === region);
    return path.endsWith("/domain") ? { DomainNames: domains.map((item) => ({ DomainName: item.name })) } : { DomainStatusList: domains.map(({ name, type, count, warm }) => ({ DomainName: name, ClusterConfig: { InstanceType: type, InstanceCount: count, WarmEnabled: Boolean(warm), WarmType: warm?.type, WarmCount: warm?.count } })) };
  }
  if (path.startsWith("/cluster-versions")) return { clusterVersions: account.kubernetesVersions.map(({ version, status, standardUntil, extendedUntil }) => ({ clusterVersion: version, versionStatus: status, endOfStandardSupportDate: Date.parse(standardUntil) / 1000, endOfExtendedSupportDate: Date.parse(extendedUntil) / 1000 })) };
  const [, , name, list, group] = path.split("/"), clusters = account.kubernetes.filter((item) => item.region === region), health = (issues: string[] = []) => ({ issues: issues.map((message) => ({ code: "Other", message })) });
  if (!name) return { clusters: clusters.map((item) => item.name) };
  const { version, support = "EXTENDED", issues, nodes = [] } = clusters.find((item) => item.name === name)!;
  if (!list) return { cluster: { name, version, status: "ACTIVE", createdAt: 1_767_225_600, upgradePolicy: { supportType: support }, health: health(issues) } };
  if (!group) return { nodegroups: nodes.map((item) => item.name) };
  const { status = "ACTIVE", issues: its } = nodes.find((item) => item.name === group)!;
  return { nodegroup: { nodegroupName: group, status, health: health(its) } };
}

function metadata(account: FakeAccount, request: IncomingMessage, response: ServerResponse): void {
  const folder = "/latest/meta-data/iam/security-credentials/";
  if (request.url === "/latest/api/token") { response.writeHead(request.method === "PUT" ? 200 : 405).end("metadata-token"); return; }
  if (request.headers["x-aws-ec2-metadata-token"] !== "metadata-token") { response.writeHead(401).end(); return; }
  if (!account.role) { response.writeHead(404).end(); return; }
  if (request.url === folder) { response.end(account.role.name); return; }
  response.end(JSON.stringify({ Code: "Success", AccessKeyId: account.role.accessKeyId, SecretAccessKey: "secret", Token: account.role.token, Expiration: new Date(Date.now() + 6 * 3_600_000).toISOString() }));
}

/** Some of AWS's own addresses, in the form of the list it publishes. */
const AWS_ADDRESSES = { prefixes: [{ ip_prefix: "3.120.0.0/14" }, { ip_prefix: "18.184.0.0/15" }], ipv6_prefixes: [{ ipv6_prefix: "2a05:d014::/36" }] };
/** What is recorded of the requests that change something: field names begin small. */
const small = (body: object): object => Object.fromEntries(Object.entries(body).map(([name, value]) => [name[0].toLowerCase() + name.slice(1), name === "Tags" ? value : typeof value === "object" && value !== null && !Array.isArray(value) ? small(value) : value]));

function refuse(response: ServerResponse, inXml: boolean, code: string, message: string, status = inXml ? 403 : 400): void {
  if (inXml) response.writeHead(status, { "Content-Type": "text/xml" }).end(box("ErrorResponse", box("Error", tag("Type", "Sender"), tag("Code", code), tag("Message", message))));
  else response.writeHead(status, { "Content-Type": "application/x-amz-json-1.1" }).end(JSON.stringify({ __type: code, Message: message }));
}

/** The temporary key somebody gets for a role, whichever account it is in. */
function takenRole(accounts: FakeAccount[], arn: string, form: URLSearchParams): Xml {
  const RoleArn = form.get("RoleArn"), role = accounts.flatMap(({ roles }) => roles).find((item) => item.arn === RoleArn && (item.externalId ?? null) === form.get("ExternalId"));
  if (!role) throw new FakeRefusal("AccessDenied", `User: ${arn} is not authorized to perform: sts:AssumeRole on resource: ${RoleArn}`, 403);
  return box("AssumeRoleResult", box("Credentials", tag("AccessKeyId", role.accessKeyId), tag("SecretAccessKey", "secret"), tag("SessionToken", role.token), tag("Expiration", new Date(Date.now() + Number(form.get("DurationSeconds")) * 1000).toISOString())));
}

export async function startFakeAws(account: FakeAccount, ...others: FakeAccount[]): Promise<FakeAws> {
  const requests: FakeRequest[] = [], refused = new Set<string>(), closed = new Set<string>();
  let done = 0;
  const made = fakeEvents(() => fake.account.id), madeElsewhere = new Map<FakeAccount, FakeEvents>();
  const madeIn = (owner: FakeAccount): FakeEvents => {
    if (owner === fake.account) return made;
    if (!madeElsewhere.has(owner)) madeElsewhere.set(owner, fakeEvents(() => owner.id));
    return madeElsewhere.get(owner)!;
  };
  const happen = (event: FakeEvent, owner = fake.account): void => { owner.events.push(event); madeIn(owner).deliver(event.region, event.name === "ConsoleLogin" ? "AWS Console Sign In via CloudTrail" : "AWS API Call via CloudTrail", recorded(owner, event)); };
  /** What the credentials changed is an event itself, by the user they belong to. */
  const byItself = (owner: FakeAccount, source: string, name: string, region: string, more: Partial<FakeEvent>): void => { done += 1; happen({ id: `own-${done}`, at: Date.now(), name, source, region, user: owner.arn.split("/").at(-1), ...more }, owner); };
  const fake: FakeAws = { url: "", account, others, requests, refused, closed, made, happen, close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }) };
  const server = createServer(async (request, response) => {
    if (request.url!.startsWith("/latest/")) { metadata(fake.account, request, response); return; }
    if (request.url === "/ip-ranges.json") { response.end(JSON.stringify(AWS_ADDRESSES)); return; }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString(), [, key, region, service] = /Credential=(\w+)\/\d{8}\/([\w-]+)\/([\w-]+)\/aws4_request/.exec(request.headers.authorization ?? "")!;
    const target = request.headers["x-amz-target"] as string | undefined, inS3 = service === "s3", inXml = inS3 || Boolean(request.headers["content-type"]?.includes("form-urlencoded")), form = new URLSearchParams(text);
    const action = target?.split(".").at(-1) ?? (inXml && !inS3 ? form.get("Action")! : request.url!), body = inS3 ? text : inXml ? Object.fromEntries(form) : text ? JSON.parse(text) : null, name = `${service}:${action}`;
    requests.push({ service, region, action, key, body });
    const everyone = [fake.account, ...fake.others], owner = everyone.find((item) => item.keys[key]) ?? fake.account, known = owner.keys[key], arn = known?.arn ?? owner.arn;
    if (!known || (known.token ?? "") !== (request.headers["x-amz-security-token"] ?? "")) { refuse(response, inXml, inXml ? "InvalidClientTokenId" : "UnrecognizedClientException", "The security token included in the request is invalid."); return; }
    if (known.busy) { refuse(response, inXml, inXml ? "Throttling" : "ThrottlingException", "Rate exceeded", 400); return; }
    const byOrganization = closed.has(region) && !EVERYWHERE.test(name), lookup = `${name} of ${body?.LookupAttributes?.[0].AttributeValue}`;
    if (byOrganization || [name, lookup, `${service}:*`].some((what) => refused.has(what) || refused.has(`${what} in ${region}`))) {
      const refusal = `User: ${arn} is not authorized to perform: ${name}${byOrganization ? " with an explicit deny in a service control policy" : ""}${body?.UserName ? ` on resource: user ${body.UserName}` : ""}`;
      if (service === "iam") byItself(owner, service, action, region, { error: "AccessDenied", refusal });
      refuse(response, inXml, "AccessDeniedException", refusal);
      return;
    }
    if (name === "ce:GetCostForecast" && !owner.forecast) { refuse(response, false, "DataUnavailableException", "Insufficient amount of historical data to generate forecast."); return; }
    const xml = XML.get(name), json = JSONS.get(name), events = madeIn(owner), making = events.json.get(name);
    try {
      if (inS3) { response.end(events.s3(request.method!, request.url!, text)); return; }
      if (name === "sts:AssumeRole") { const taken = box("AssumeRoleResponse", takenRole(everyone, arn, form)); response.writeHead(200, { "Content-Type": "text/xml" }).end(taken); return; }
      if (typeof making === "function") {
        const answer = await making(region, body);
        if (!/^(Describe|Get|Receive|DeleteMessage)/.test(action)) byItself(owner, service, action, region, { request: small(body) });
        response.end(JSON.stringify(answer));
        return;
      }
      if (service === "iam") {
        const answer = box(`${action}Response`, fakeIam(owner, action, form));
        if (!action.startsWith("List")) byItself(owner, service, action, region, { request: small(body) });
        response.writeHead(200, { "Content-Type": "text/xml" }).end(answer);
        return;
      }
    } catch (error) {
      if (!(error instanceof FakeRefusal)) throw error;
      // The history has what was refused too, without what was asked for.
      if (service === "iam") byItself(owner, service, action, region, { error: `${error.code}Exception`, refusal: error.message });
      refuse(response, inXml, error.code, error.message, error.status);
      return;
    }
    if (typeof xml === "function") { response.writeHead(200, { "Content-Type": "text/xml" }).end(box(`${action}Response`, xml({ ...owner, arn }, region, form))); return; }
    if (typeof json === "function") { response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(json(owner, region, body))); return; }
    if (inXml || target) { refuse(response, inXml, "UnknownOperationException", `The stand-in for AWS has no answer to ${name}.`); return; }
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(rest(owner, service, region, request.url!, body)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return fake;
}
