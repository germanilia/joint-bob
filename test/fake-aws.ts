// AWS on this machine, for the tests of the AWS costs: every service a check reads, and the metadata service of an EC2
// instance. The code under test finds it through AWS_ENDPOINT_URL and AWS_EC2_METADATA_SERVICE_ENDPOINT. It answers in
// the form the real services do, from an account the test describes and may change between checks.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { fakeEvents, FakeRefusal, type FakeEvents } from "./fake-aws-events.js";

export interface BillLine { service: string; /** The usage type as billed, with its region code. */ usage: string; region: string; usd: number; quantity: number; unit?: string; account?: string; tags?: Record<string, string>; credit?: boolean }
export interface FakeEvent { id: string; at: number; name: string; source: string; region: string; user?: string; role?: string; /** Root or AWSService, for what no user or role did; "" for what AWS names nobody for. */ identity?: string; from?: string; resources?: string[]; request?: object; response?: object; extra?: object; error?: string }

export interface FakeAccount {
  id: string;
  arn: string;
  /** The access keys AWS accepts, each with its session token when it is a temporary one. */
  keys: Record<string, { token?: string }>;
  /** The role of the instance the code runs on; null for an instance without one. */
  role: { name: string; accessKeyId: string; token: string } | null;
  regions: string[];
  accountNames: Record<string, string>;
  instances: Array<{ region: string; id: string; type: string; name?: string; state?: string; spot?: boolean; launched?: string }>;
  volumes: Array<{ region: string; id: string; type: string; size: number; name?: string; instance?: string; iops?: number; throughput?: number }>;
  addresses: Array<{ region: string; ip: string; instance?: string; allocation?: string }>;
  natGateways: Array<{ region: string; id: string; name?: string }>;
  databases: Array<{ region: string; name: string; type: string; engine: string; storage: number; twoZones?: boolean; status?: string; cluster?: string; storageType?: string }>;
  searchDomains: Array<{ region: string; name: string; type: string; count: number; warm?: { type: string; count: number } }>;
  endpoints: Array<{ region: string; name: string; type: string; count: number; status?: string }>;
  loadBalancers: Array<{ region: string; name: string; type: string }>;
  kubernetes: Array<{ region: string; name: string; version: string }>;
  fargate: Array<{ region: string; cluster: string; service: string; tasks: number; /** How many of them are on spot capacity. */ spot?: number; cpu: number; memory: number }>;
  bill(day: string): BillLine[];
  /** What AWS expects a day to cost; null while it has too little history. */
  forecast: ((day: string) => number) | null;
  anomalies: object[];
  events: FakeEvent[];
  /** What a metric ("AWS/Bedrock|InputTokenCount") counts in an hour. */
  metrics(metric: string, region: string, hour: number): number;
  /** How many resources a search for a metric finds; they share what it counts. */
  series: number;
  /** How much each database is used in an hour, such as the "AWS/RDS|DatabaseConnections" of orders. */
  databaseUse: Array<{ region: string; name: string; metric: string; at(hour: number): number }>;
  /** What GuardDuty found, by the regions it is switched on in. */
  guardDuty: Record<string, Array<{ id: string; updatedAt: string }>>;
  /** Public prices, by usage type as billed. */
  prices: Record<string, number>;
  /** The ARNs that carry the tag the project follows. */
  tagged: string[];
}

export const emptyAccount = (): FakeAccount => ({
  id: "111122223333", arn: "arn:aws:iam::111122223333:user/costs", keys: { AKIATEST: {} }, role: null, regions: ["us-east-1", "eu-central-1"], accountNames: {}, instances: [], volumes: [], addresses: [], natGateways: [], databases: [], searchDomains: [], endpoints: [],
  loadBalancers: [], kubernetes: [], fargate: [], bill: () => [], forecast: null, anomalies: [], events: [], metrics: () => 0, series: 1, databaseUse: [], guardDuty: {}, prices: {}, tagged: [],
});

export interface FakeRequest { service: string; region: string; action: string; key: string; body: any }
export interface FakeAws {
  url: string; account: FakeAccount; requests: FakeRequest[];
  /** What the credentials may not do: "cloudtrail:LookupEvents", one of its lookups "cloudtrail:LookupEvents of ConsoleLogin", a whole service "ce:*", or any of these in one region: "rds:* in us-west-2". */
  refused: Set<string>;
  /** Regions the company's organization keeps closed with a service control policy, as AWS Control Tower does. */
  closed: Set<string>;
  /** What was made in the account for instant events. */
  made: FakeEvents;
  /** Something is done: the event history has it, and so has every queue that waits for it. */
  happen(event: FakeEvent): void;
  close(): Promise<void>;
}
/** What such a policy leaves out, since it is not about one region. */
const EVERYWHERE = /^(sts|ce|pricing):|^ec2:DescribeRegions$|^cloudtrail:LookupEvents$/;

type Xml = string;
const escape = (value: unknown): string => String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;");
const tag = (name: string, value: unknown): Xml => value === undefined ? "" : `<${name}>${escape(value)}</${name}>`;
const box = (name: string, ...content: Xml[]): Xml => `<${name}>${content.join("")}</${name}>`;
const items = (name: string, list: Xml[], entry = "item"): Xml => box(name, ...list.map((item) => box(entry, item)));
const named = (name: string | undefined): Xml => name ? items("tagSet", [tag("key", "Name") + tag("value", name)]) : "";

/** What the services that answer in XML say, by "service:Action". */
const XML = new Map(Object.entries<(account: FakeAccount, region: string, form: URLSearchParams) => Xml>({
  "sts:GetCallerIdentity": ({ id, arn }) => box("GetCallerIdentityResult", tag("Arn", arn), tag("UserId", "AIDATEST"), tag("Account", id)),
  "ec2:DescribeRegions": ({ regions }) => items("regionInfo", regions.map((region) => tag("regionName", region))),
  "ec2:DescribeInstances": ({ instances }, region) => items("reservationSet", instances.filter((item) => item.region === region).map((item) => items("instancesSet", [
    tag("instanceId", item.id) + tag("instanceType", item.type) + box("instanceState", tag("name", item.state ?? "running")) + tag("launchTime", item.launched ?? "2026-01-01T00:00:00Z") + box("placement", tag("tenancy", "default"))
      + tag("platformDetails", "Linux/UNIX") + tag("usageOperation", "RunInstances") + (item.spot ? tag("instanceLifecycle", "spot") : "") + named(item.name)]))),
  "ec2:DescribeVolumes": ({ volumes }, region) => items("volumeSet", volumes.filter((item) => item.region === region).map((item) =>
    tag("volumeId", item.id) + tag("size", item.size) + tag("volumeType", item.type) + tag("status", item.instance ? "in-use" : "available") + tag("iops", item.iops ?? 3000) + tag("throughput", item.throughput ?? 125) + tag("createTime", "2026-01-01T00:00:00Z")
      + items("attachmentSet", item.instance ? [tag("instanceId", item.instance)] : []) + named(item.name))),
  "ec2:DescribeNetworkInterfaces": ({ addresses }, region) => items("networkInterfaceSet", addresses.filter((item) => item.region === region && item.instance).map((item) =>
    tag("networkInterfaceId", `eni-${item.ip}`) + box("attachment", tag("instanceId", item.instance)) + items("privateIpAddressesSet", [box("association", tag("publicIp", item.ip))]))),
  "ec2:DescribeAddresses": ({ addresses }, region) => items("addressesSet", addresses.filter((item) => item.region === region && !item.instance).map((item) => tag("publicIp", item.ip) + tag("allocationId", item.allocation ?? "eipalloc-1"))),
  "ec2:DescribeNatGateways": ({ natGateways }, region) => items("natGatewaySet", natGateways.filter((item) => item.region === region).map((item) => tag("natGatewayId", item.id) + tag("state", "available") + tag("createTime", "2026-01-01T00:00:00Z") + named(item.name))),
  "ec2:DescribeVpcEndpoints": () => items("vpcEndpointSet", []),
  "ec2:DescribeSpotPriceHistory": () => items("spotPriceHistorySet", [tag("spotPrice", "0.030000"), tag("spotPrice", "0.040000")]),
  "elasticloadbalancing:DescribeLoadBalancers": ({ loadBalancers }, region, form) => box("DescribeLoadBalancersResult", form.get("Version") === "2015-12-01" ? items("LoadBalancers", loadBalancers.filter((item) => item.region === region).map((item) =>
    tag("LoadBalancerArn", `arn:aws:elasticloadbalancing:${region}:111122223333:loadbalancer/app/${item.name}/50dc6c495c0c9188`) + tag("LoadBalancerName", item.name) + tag("Type", item.type) + tag("CreatedTime", "2026-01-01T00:00:00Z")), "member") : items("LoadBalancerDescriptions", [])),
  "rds:DescribeDBInstances": ({ databases }, region) => box("DescribeDBInstancesResult", items("DBInstances", databases.filter((item) => item.region === region).map((item) =>
    tag("DBInstanceIdentifier", item.name) + tag("DBInstanceClass", item.type) + tag("Engine", item.engine) + tag("DBInstanceStatus", item.status ?? "available") + tag("MultiAZ", item.twoZones ?? false) + tag("StorageType", item.storageType ?? "gp3") + tag("DBClusterIdentifier", item.cluster) + tag("AllocatedStorage", item.storage)
      + tag("InstanceCreateTime", "2026-01-01T00:00:00Z")), "DBInstance")),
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
    const [, namespace, name, seconds] = query.Expression ? /\{([^,]+),[^}]*\} MetricName="(\w+)"', '\w+', (\d+)\)/.exec(query.Expression)! : [, query.MetricStat.Metric.Namespace, query.MetricStat.Metric.MetricName, query.MetricStat.Period];
    const period = Number(seconds), step = Math.min(period, 3600), values: number[] = [];
    for (let from = StartTime; from < EndTime; from += period) {
      let used = 0;
      for (let at = from; at < from + period; at += step) used += account.metrics(`${namespace}|${name}`, region, at * 1000) * step / 3600;
      values.push(used);
    }
    if (query.Label) return account.databaseUse.filter((item) => item.region === region && item.metric === `${namespace}|${name}`).map((item) => {
      const Timestamps = values.map((_, index) => StartTime + index * period);
      return { Id: query.Id, Label: item.name, Timestamps, Values: Timestamps.map((at) => item.at(at * 1000)) };
    });
    return Array.from({ length: query.Expression ? account.series : 1 }, () => ({ Id: query.Id, Values: values.map((value) => query.Expression ? value / account.series : value) }));
  }) };
}

/** The one thing CloudTrail can be asked for at a time. */
const ASKED = new Map(Object.entries<(event: FakeEvent) => string | undefined>({
  ReadOnly: ({ name }) => String(/^(Get|List|Describe|Lookup)/.test(name)), EventName: ({ name }) => name, EventSource: ({ source }) => `${source}.amazonaws.com`, Username: ({ user }) => user,
}));

/** An event as CloudTrail records it. */
const recorded = (account: FakeAccount, event: FakeEvent): object => ({
  eventID: event.id, eventName: event.name, eventTime: new Date(event.at).toISOString().replace(/\.\d+Z$/, "Z"), eventSource: `${event.source}.amazonaws.com`, awsRegion: event.region, errorCode: event.error, sourceIPAddress: event.from ?? "198.51.100.7",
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
  "pricing:GetProducts": ({ prices }, _region, { Filters }) => {
    const usd = prices[Filters.find((filter: any) => filter.Field === "usagetype").Value];
    return { PriceList: usd === undefined ? [] : [JSON.stringify({ terms: { OnDemand: { a: { priceDimensions: { b: { beginRange: "0", pricePerUnit: { USD: String(usd) } } } } } } })] };
  },
  "tagging:GetResources": ({ tagged }, region) => ({ PaginationToken: "", ResourceTagMappingList: tagged.filter((arn) => arn.split(":")[3] === region).map((ResourceARN) => ({ ResourceARN })) }),
  "ecs:ListClusters": ({ fargate }, region) => ({ clusterArns: [...new Set(fargate.filter((item) => item.region === region).map((item) => `arn:aws:ecs:${region}:111122223333:cluster/${item.cluster}`))] }),
  "ecs:ListTasks": ({ fargate }, region, { cluster }) => ({ taskArns: fargate.filter((item) => item.region === region && cluster.endsWith(`/${item.cluster}`)).flatMap((item) => Array.from({ length: item.tasks }, (_, index) => `${item.service}#${index}`)) }),
  "ecs:DescribeTasks": ({ fargate }, _region, { tasks }) => ({ tasks: tasks.map((taskArn: string) => {
    const [service, index] = taskArn.split("#"), item = fargate.find((entry) => entry.service === service)!;
    return { taskArn, capacityProviderName: Number(index) < (item.spot ?? 0) ? "FARGATE_SPOT" : "FARGATE", group: `service:${item.service}`, cpu: String(item.cpu * 1024), memory: String(item.memory * 1024), startedAt: 1_767_225_600 };
  }) }),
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
  const names = account.kubernetes.filter((item) => item.region === region), name = path.split("/")[2];
  return name ? { cluster: { name, version: names.find((item) => item.name === name)!.version, createdAt: 1_767_225_600 } } : { clusters: names.map((item) => item.name) };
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

export async function startFakeAws(account: FakeAccount): Promise<FakeAws> {
  const requests: FakeRequest[] = [], refused = new Set<string>(), closed = new Set<string>();
  let done = 0;
  const made = fakeEvents(() => fake.account.id);
  const happen = (event: FakeEvent): void => { fake.account.events.push(event); made.deliver(event.region, event.name === "ConsoleLogin" ? "AWS Console Sign In via CloudTrail" : "AWS API Call via CloudTrail", recorded(fake.account, event)); };
  /** What the credentials changed is an event itself, by the user they belong to. */
  const byItself = (source: string, name: string, region: string, request: object): void => { done += 1; happen({ id: `own-${done}`, at: Date.now(), name, source, region, user: fake.account.arn.split("/").at(-1), request }); };
  const fake: FakeAws = { url: "", account, requests, refused, closed, made, happen, close: () => new Promise((resolve) => { server.close(() => resolve()); server.closeAllConnections(); }) };
  const server = createServer(async (request, response) => {
    if (request.url!.startsWith("/latest/")) { metadata(fake.account, request, response); return; }
    if (request.url === "/ip-ranges.json") { response.end(JSON.stringify(AWS_ADDRESSES)); return; }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const text = Buffer.concat(chunks).toString(), [, key, region, service] = /Credential=(\w+)\/\d{8}\/([\w-]+)\/([\w-]+)\/aws4_request/.exec(request.headers.authorization ?? "")!;
    const target = request.headers["x-amz-target"] as string | undefined, inS3 = service === "s3", inXml = inS3 || Boolean(request.headers["content-type"]?.includes("form-urlencoded")), form = new URLSearchParams(text);
    const action = target?.split(".").at(-1) ?? (inXml && !inS3 ? form.get("Action")! : request.url!), body = inS3 ? text : inXml ? Object.fromEntries(form) : text ? JSON.parse(text) : null, name = `${service}:${action}`;
    requests.push({ service, region, action, key, body });
    const known = fake.account.keys[key];
    if (!known || (known.token ?? "") !== (request.headers["x-amz-security-token"] ?? "")) { refuse(response, inXml, inXml ? "InvalidClientTokenId" : "UnrecognizedClientException", "The security token included in the request is invalid."); return; }
    const byOrganization = closed.has(region) && !EVERYWHERE.test(name), lookup = `${name} of ${body?.LookupAttributes?.[0].AttributeValue}`;
    if (byOrganization || [name, lookup, `${service}:*`].some((what) => refused.has(what) || refused.has(`${what} in ${region}`))) {
      refuse(response, inXml, "AccessDeniedException", `User: ${fake.account.arn} is not authorized to perform: ${name}${byOrganization ? " with an explicit deny in a service control policy" : ""}`);
      return;
    }
    if (name === "ce:GetCostForecast" && !fake.account.forecast) { refuse(response, false, "DataUnavailableException", "Insufficient amount of historical data to generate forecast."); return; }
    const xml = XML.get(name), json = JSONS.get(name), making = made.json.get(name);
    try {
      if (inS3) { response.end(made.s3(request.method!, request.url!, text)); return; }
      if (typeof making === "function") {
        const answer = await making(region, body);
        if (!/^(Describe|Get|Receive|DeleteMessage)/.test(action)) byItself(service, action, region, small(body));
        response.end(JSON.stringify(answer));
        return;
      }
    } catch (error) {
      if (!(error instanceof FakeRefusal)) throw error;
      refuse(response, inXml, error.code, error.message, error.status);
      return;
    }
    if (typeof xml === "function") { response.writeHead(200, { "Content-Type": "text/xml" }).end(box(`${action}Response`, xml(fake.account, region, form))); return; }
    if (typeof json === "function") { response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(json(fake.account, region, body))); return; }
    if (inXml || target) { refuse(response, inXml, "UnknownOperationException", `The stand-in for AWS has no answer to ${name}.`); return; }
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(rest(fake.account, service, region, request.url!, body)));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  fake.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return fake;
}
