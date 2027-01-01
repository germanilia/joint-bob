// What is running in the account right now. Reading it is free and immediate, so this is what makes the cost live:
// a started instance shows here within a minute, while the bill shows it a day later.
//
// Each collector lists one kind of resource and says, for each, which usage types AWS will bill it under and how much
// of them an hour or a month (its meters). prices.ts turns a meter into money. `covers` names the lines of the bill a
// collector accounts for ("service|usage type"), so live.ts can leave them out of what it takes from the bill.
import { mapWithConcurrency } from "../concurrency.js";
import { NO_SUCH_HOST, type AwsClient, type AwsError } from "./aws-client.js";
import { xmlList, xmlText, type XmlNode } from "./xml.js";

export interface Meter {
  /** The usage type on the bill, without its region code. */
  usage: string;
  /** Where the public price is: a service code of the AWS Price List, or "spot" for the spot market. */
  offer: string;
  /** Further attributes that single out one price of that usage type. */
  match?: Record<string, string>;
  quantity: number;
  per: "hour" | "month";
}

export interface Resource {
  /** What AWS calls it; the end of its ARN. */
  id: string;
  name: string;
  kind: string;
  /** The service's name on the bill. */
  service: string;
  region: string;
  detail: string;
  running: boolean;
  startedAt: string | null;
  /** Why it looks unused, when it does. */
  idle: string | null;
  /** What AWS says is wrong with it. */
  trouble?: string;
  meters: Meter[];
  /** The end of the ARN a tag hangs on, when that is not the id. */
  tagId?: string;
  /** The instance a volume or an address is attached to. */
  attachedTo?: string;
  /** How many vCPUs it has, by what AWS counts them as for its quotas (ended.ts). */
  cpus?: Record<string, number>;
  /** What adds and removes it by itself (scaling.ts). */
  group?: GroupName;
  /** How many tasks it stands for. */
  count?: number;
}

/** An Auto Scaling group, one of them that EKS manages as nodes of a cluster, a pool of nodes (of Karpenter, or of EKS Auto Mode), or a service of ECS. */
export type GroupKind = "machines" | "nodes" | "pool" | "service";
export interface GroupName { id: string; name: string; kind: GroupKind }

/** `changedBy`: the services, as CloudTrail calls them, in which something can be done that changes the list. */
export interface Collector { id: string; label: string; covers: RegExp; permissions: string[]; changedBy: string[]; list(aws: AwsClient, region: string): Promise<Resource[]> }

export const EC2 = "Amazon Elastic Compute Cloud - Compute";
export const ECS = "Amazon Elastic Container Service";
const EC2_OTHER = "EC2 - Other";
const VPC = "Amazon Virtual Private Cloud";
const RUNNING_INSTANCE = /^(pending|running)$/;

/** Every entry of an EC2 listing, page after page. */
async function ec2(aws: AwsClient, region: string, action: string, set: string, parameters: Record<string, string> = {}): Promise<XmlNode[]> {
  const found: XmlNode[] = [];
  let token = "";
  do {
    const answer = await aws.query("ec2", region, action, "2016-11-15", { ...parameters, ...(token ? { NextToken: token } : {}) });
    found.push(...xmlList(answer, set));
    token = xmlText(answer, "nextToken");
  } while (token);
  return found;
}

/** Every entry of a listing of the services that page with a marker (RDS, load balancers, ElastiCache, Redshift). */
async function marked(aws: AwsClient, service: string, region: string, action: string, version: string, set: string): Promise<XmlNode[]> {
  const found: XmlNode[] = [];
  let marker = "";
  do {
    const answer = await aws.query(service, region, action, version, marker ? { Marker: marker } : {});
    found.push(...xmlList(answer, `${action}Result`, set));
    marker = xmlText(answer, `${action}Result`, "Marker") || xmlText(answer, `${action}Result`, "NextMarker");
  } while (marker);
  return found;
}

/** Every item of a JSON listing that pages with a token. */
export async function paged<T>(ask: (token: string | undefined) => Promise<{ items: T[]; next?: string }>): Promise<T[]> {
  const found: T[] = [];
  let token: string | undefined;
  do {
    const page = await ask(token);
    found.push(...page.items);
    token = page.next;
  } while (token);
  return found;
}

const tagsOf = (node: XmlNode): Record<string, string> => Object.fromEntries(xmlList(node, "tagSet").map((tag) => [xmlText(tag, "key"), xmlText(tag, "value")]));
const nameTag = (node: XmlNode): string | undefined => tagsOf(node).Name || undefined;

/** The group that a machine belongs to by its tags. Only AWS itself can give it one that begins with "aws:". */
export function groupIn(tags: Record<string, string>): GroupName | undefined {
  const { "aws:autoscaling:groupName": group, "eks:nodegroup-name": nodes, "aws:eks:cluster-name": named = "" } = tags, cluster = tags["eks:cluster-name"] ?? tags["eks:eks-cluster-name"] ?? named, pool = tags["karpenter.sh/nodepool"] ?? tags["eks:kubernetes-node-pool-name"];
  if (group) return { id: `group/${group}`, name: nodes ? `${cluster} / ${nodes}` : group, kind: nodes ? "nodes" : "machines" };
  return pool ? { id: `pool/${cluster}/${pool}`, name: [cluster, pool].filter(Boolean).join(" / "), kind: "pool" } : undefined;
}
/** The JSON services give times as seconds since 1970. */
const fromSeconds = (seconds: number | undefined): string | null => seconds === undefined ? null : new Date(seconds * 1000).toISOString();

/** The machines AWS counts apart from the standard ones, by how their types begin. */
const APART: Record<string, RegExp> = { G: /^(g|vt)/, P: /^p/, Inf: /^inf/, Trn: /^trn/, DL: /^dl/, F: /^f/, X: /^x/, HighMem: /^u/, HPC: /^hpc/ };
export const COUNTED_CLASSES = ["Standard", ...Object.keys(APART)];
/** What AWS counts the vCPUs of a machine as. */
export const countedAs = (type: string, spot: boolean): string => `EC2 ${Object.keys(APART).find((name) => APART[name].test(type)) ?? "Standard"}/${spot ? "Spot" : "OnDemand"}`;

/** What an hour of a machine is billed as. `operation` and `product` are what it runs: a licence costs more. */
export const machineMeter = (type: string, operation = "RunInstances"): Meter => ({ usage: `BoxUsage:${type}`, offer: "AmazonEC2", match: { operation }, quantity: 1, per: "hour" });
export const spotMeter = (type: string, product = "Linux/UNIX"): Meter => ({ usage: `SpotUsage:${type}`, offer: "spot", match: { instanceType: type, product }, quantity: 1, per: "hour" });

function instanceMeters(type: string, node: XmlNode): Meter[] {
  const tenancy = xmlText(node, "placement", "tenancy"), meter = machineMeter(type, xmlText(node, "usageOperation"));
  if (xmlText(node, "instanceLifecycle") === "spot") return [spotMeter(type, xmlText(node, "platformDetails"))];
  // A dedicated host is billed as a whole; the instances on it are not.
  if (tenancy === "host") return [];
  return [tenancy === "dedicated" ? { ...meter, usage: `DedicatedUsage:${type}` } : meter];
}

const instances: Collector = {
  id: "instance", label: "EC2 instance", covers: /^Amazon Elastic Compute Cloud - Compute\|(BoxUsage|DedicatedUsage|SpotUsage):/, permissions: ["ec2:DescribeInstances", "ec2:DescribeSpotPriceHistory"], changedBy: ["ec2", "autoscaling"],
  async list(aws, region) {
    const reservations = await ec2(aws, region, "DescribeInstances", "reservationSet", { MaxResults: "1000" });
    return reservations.flatMap((reservation) => xmlList(reservation, "instancesSet")).flatMap((node) => {
      const id = xmlText(node, "instanceId"), type = xmlText(node, "instanceType"), state = xmlText(node, "instanceState", "name");
      if (state === "terminated" || state === "shutting-down") return [];
      const running = RUNNING_INSTANCE.test(state), lifecycle = xmlText(node, "instanceLifecycle"), group = groupIn(tagsOf(node));
      return [{ id, name: nameTag(node) ?? id, kind: "instance", service: EC2, region, detail: [type, xmlText(node, "platformDetails"), lifecycle, running ? "" : state].filter(Boolean).join(", "),
        running, startedAt: xmlText(node, "launchTime") || null, idle: null, meters: running ? instanceMeters(type, node) : [],
        cpus: { [countedAs(type, lifecycle === "spot")]: Number(xmlText(node, "cpuOptions", "coreCount")) * Number(xmlText(node, "cpuOptions", "threadsPerCore")) }, ...(group ? { group } : {}) }];
    });
  },
};

/** The bill's name for a volume type; the first 3,000 IOPS and 125 MB/s of a gp3 volume are free. */
function volumeMeters(node: XmlNode): Meter[] {
  const type = xmlText(node, "volumeType"), billed = type === "io1" ? "piops" : type, iops = Number(xmlText(node, "iops")), throughput = Number(xmlText(node, "throughput"));
  const month = (usage: string, quantity: number): Meter => ({ usage, offer: "AmazonEC2", quantity, per: "month" });
  return [
    month(type === "standard" ? "EBS:VolumeUsage" : `EBS:VolumeUsage.${billed}`, Number(xmlText(node, "size"))),
    ...(type === "io1" || type === "io2" ? [month(`EBS:VolumeP-IOPS.${billed}`, iops)] : []),
    ...(type === "gp3" && iops > 3000 ? [month("EBS:VolumeP-IOPS.gp3", iops - 3000)] : []),
    ...(type === "gp3" && throughput > 125 ? [month("EBS:VolumeP-Throughput.gp3", (throughput - 125) / 1024)] : []),
  ];
}

const volumes: Collector = {
  id: "volume", label: "EBS volume", covers: /^EC2 - Other\|EBS:Volume(Usage|P-IOPS|P-Throughput)/, permissions: ["ec2:DescribeVolumes"], changedBy: ["ec2", "autoscaling"],
  async list(aws, region) {
    return (await ec2(aws, region, "DescribeVolumes", "volumeSet", { MaxResults: "500" })).map((node) => {
      const id = xmlText(node, "volumeId"), attached = xmlList(node, "attachmentSet").map((item) => xmlText(item, "instanceId")).find(Boolean);
      return { id, name: nameTag(node) ?? id, kind: "volume", service: EC2_OTHER, region, detail: `${xmlText(node, "size")} GB ${xmlText(node, "volumeType")}`, running: true,
        startedAt: xmlText(node, "createTime") || null, idle: xmlText(node, "status") === "available" ? "Not attached to any instance" : null, meters: volumeMeters(node), attachedTo: attached };
    });
  },
};

const addresses: Collector = {
  id: "address", label: "Public IPv4 address", covers: /^Amazon Virtual Private Cloud\|PublicIPv4:(InUse|Idle)Address$/, permissions: ["ec2:DescribeNetworkInterfaces", "ec2:DescribeAddresses"], changedBy: ["ec2", "autoscaling", "elasticloadbalancing", "ecs"],
  async list(aws, region) {
    const meter = (usage: string): Meter[] => [{ usage, offer: "AmazonVPC", quantity: 1, per: "hour" }];
    const [interfaces, elastic] = await Promise.all([
      ec2(aws, region, "DescribeNetworkInterfaces", "networkInterfaceSet", { MaxResults: "1000", "Filter.1.Name": "association.public-ip", "Filter.1.Value.1": "*" }),
      ec2(aws, region, "DescribeAddresses", "addressesSet"),
    ]);
    const used = interfaces.flatMap((node) => xmlList(node, "privateIpAddressesSet").map((item) => xmlText(item, "association", "publicIp")).filter(Boolean).map((ip) => ({
      id: ip, name: ip, kind: "address", service: VPC, region, detail: xmlText(node, "attachment", "instanceId") || xmlText(node, "description") || xmlText(node, "networkInterfaceId"),
      running: true, startedAt: xmlText(node, "attachment", "attachTime") || null, idle: null, meters: meter("PublicIPv4:InUseAddress"), tagId: xmlText(node, "networkInterfaceId"), attachedTo: xmlText(node, "attachment", "instanceId") || undefined })));
    const spare = elastic.filter((node) => !xmlText(node, "associationId")).map((node) => ({
      id: xmlText(node, "publicIp"), name: nameTag(node) ?? xmlText(node, "publicIp"), kind: "address", service: VPC, region, detail: xmlText(node, "allocationId"),
      running: true, startedAt: null, idle: "Reserved but not used by anything", meters: meter("PublicIPv4:IdleAddress"), tagId: xmlText(node, "allocationId") }));
    return [...used, ...spare];
  },
};

const natGateways: Collector = {
  id: "nat-gateway", label: "NAT gateway", covers: /^EC2 - Other\|NatGateway-Hours$/, permissions: ["ec2:DescribeNatGateways"], changedBy: ["ec2"],
  async list(aws, region) {
    return (await ec2(aws, region, "DescribeNatGateways", "natGatewaySet")).filter((node) => /^(pending|available)$/.test(xmlText(node, "state"))).map((node) => {
      const id = xmlText(node, "natGatewayId");
      return { id, name: nameTag(node) ?? id, kind: "nat-gateway", service: EC2_OTHER, region, detail: "", running: true, startedAt: xmlText(node, "createTime") || null, idle: null,
        meters: [{ usage: "NatGateway-Hours", offer: "AmazonEC2", quantity: 1, per: "hour" }] };
    });
  },
};

const vpcEndpoints: Collector = {
  id: "vpc-endpoint", label: "VPC endpoint", covers: /^Amazon Virtual Private Cloud\|VpcEndpoint-Hours$/, permissions: ["ec2:DescribeVpcEndpoints"], changedBy: ["ec2"],
  async list(aws, region) {
    // A gateway endpoint (S3, DynamoDB) is free; an interface endpoint is billed in each zone it is in.
    return (await ec2(aws, region, "DescribeVpcEndpoints", "vpcEndpointSet")).filter((node) => xmlText(node, "vpcEndpointType") === "Interface" && xmlText(node, "state").toLowerCase() === "available").map((node) => {
      const id = xmlText(node, "vpcEndpointId"), zones = xmlList(node, "subnetIdSet").length;
      return { id, name: nameTag(node) ?? id, kind: "vpc-endpoint", service: VPC, region, detail: `${xmlText(node, "serviceName")}, ${zones} ${zones === 1 ? "zone" : "zones"}`, running: true,
        startedAt: xmlText(node, "creationTimestamp") || null, idle: null, meters: [{ usage: "VpcEndpoint-Hours", offer: "AmazonVPC", quantity: zones, per: "hour" }] };
    });
  },
};

const loadBalancers: Collector = {
  id: "load-balancer", label: "Load balancer", covers: /^Amazon Elastic Load Balancing\|LoadBalancerUsage$/, permissions: ["elasticloadbalancing:DescribeLoadBalancers"], changedBy: ["elasticloadbalancing"],
  async list(aws, region) {
    const make = (id: string, name: string, type: string, operation: string, startedAt: string): Resource => ({ id, name, kind: "load-balancer", service: "Amazon Elastic Load Balancing", region, detail: type,
      running: true, startedAt: startedAt || null, idle: null, meters: [{ usage: "LoadBalancerUsage", offer: "AWSELB", match: { operation }, quantity: 1, per: "hour" }] });
    const [current, classic] = await Promise.all([
      marked(aws, "elasticloadbalancing", region, "DescribeLoadBalancers", "2015-12-01", "LoadBalancers"),
      marked(aws, "elasticloadbalancing", region, "DescribeLoadBalancers", "2012-06-01", "LoadBalancerDescriptions"),
    ]);
    return [
      ...current.map((node) => {
        const type = xmlText(node, "Type");
        return make(xmlText(node, "LoadBalancerArn").split(":loadbalancer/").at(-1)!, xmlText(node, "LoadBalancerName"), type, `LoadBalancing:${type[0].toUpperCase()}${type.slice(1)}`, xmlText(node, "CreatedTime"));
      }),
      ...classic.map((node) => make(xmlText(node, "LoadBalancerName"), xmlText(node, "LoadBalancerName"), "classic", "LoadBalancing", xmlText(node, "CreatedTime"))),
    ];
  },
};

/** How the bill and the price list name each engine. An engine that is not here has several prices for one usage type (licences, editions), so it is priced from the bill alone. */
const ENGINES: Record<string, { service: string; offer: string; match?: Record<string, string> }> = {
  mysql: { service: "Amazon Relational Database Service", offer: "AmazonRDS", match: { databaseEngine: "MySQL" } },
  mariadb: { service: "Amazon Relational Database Service", offer: "AmazonRDS", match: { databaseEngine: "MariaDB" } },
  postgres: { service: "Amazon Relational Database Service", offer: "AmazonRDS", match: { databaseEngine: "PostgreSQL" } },
  "aurora-mysql": { service: "Amazon Relational Database Service", offer: "AmazonRDS", match: { databaseEngine: "Aurora MySQL" } },
  "aurora-postgresql": { service: "Amazon Relational Database Service", offer: "AmazonRDS", match: { databaseEngine: "Aurora PostgreSQL" } },
  docdb: { service: "Amazon DocumentDB (with MongoDB compatibility)", offer: "AmazonDocDB" },
  neptune: { service: "Amazon Neptune", offer: "AmazonNeptune" },
};
const STORAGE: Record<string, string> = { gp2: "GP2", gp3: "GP3", io1: "PIOPS" };

/** What an hour of a running database instance is billed as. */
function instanceHours(node: XmlNode, type: string): { usage: string; quantity: number } {
  // One price covers the three instances of a Multi-AZ cluster. Aurora, DocumentDB and Neptune bill every instance of theirs.
  if (xmlText(node, "DBClusterIdentifier") && /^(mysql|postgres)$/.test(xmlText(node, "Engine"))) return { usage: `Multi-AZClusterUsage:${type}`, quantity: 1 / 3 };
  if (xmlText(node, "MultiAZ") === "true") return { usage: `Multi-AZUsage:${type}`, quantity: 1 };
  // With I/O-Optimized storage ("aurora-iopt1", "iopt1") the instances have a price of their own.
  return { usage: `InstanceUsage${xmlText(node, "StorageType").endsWith("iopt1") ? "IOOptimized" : ""}:${type}`, quantity: 1 };
}

/** The states of a database that do not pass by themselves. */
const BAD_STATE = /^(failed|inaccessible-|incompatible-|insufficient-capacity|restore-error|storage-full|upgrade-failed)/;

const databases: Collector = {
  id: "database", label: "Database", permissions: ["rds:DescribeDBInstances"], changedBy: ["rds"],
  covers: /^Amazon (Relational Database Service|DocumentDB \(with MongoDB compatibility\)|Neptune)\|((InstanceUsage(IOOptimized)?|Multi-AZ(Cluster)?Usage):db\.(?!serverless)|RDS:(Multi-AZ-)?(GP2|GP3|PIOPS)-Storage$)/,
  async list(aws, region) {
    return (await marked(aws, "rds", region, "DescribeDBInstances", "2014-10-31", "DBInstances")).map((node) => {
      const name = xmlText(node, "DBInstanceIdentifier"), type = xmlText(node, "DBInstanceClass"), engine = xmlText(node, "Engine"), status = xmlText(node, "DBInstanceStatus");
      const twoZones = xmlText(node, "MultiAZ") === "true", running = !/^(stopped|stopping|deleting|failed)$/.test(status), storage = STORAGE[xmlText(node, "StorageType")];
      const known = ENGINES[engine], clustered = Boolean(xmlText(node, "DBClusterIdentifier"));
      const meters: Meter[] = [
        // A serverless instance is billed by the capacity it takes, which usage.ts reads.
        ...(running && type !== "db.serverless" ? [{ ...instanceHours(node, type), offer: known?.offer ?? "", match: known?.match, per: "hour" as const }] : []),
        // Storage of a cluster is shared by its instances and billed by use, so it comes from the bill.
        ...(!clustered && storage ? [{ usage: `RDS:${twoZones ? "Multi-AZ-" : ""}${storage}-Storage`, offer: "AmazonRDS", quantity: Number(xmlText(node, "AllocatedStorage")), per: "month" as const }] : []),
      ];
      return { id: name, name, kind: "database", service: known?.service ?? "Amazon Relational Database Service", region, detail: [engine, type, twoZones ? "two zones" : "", running ? "" : status].filter(Boolean).join(", "),
        running, startedAt: xmlText(node, "InstanceCreateTime") || null, idle: null, meters, ...(BAD_STATE.test(status) ? { trouble: `It is in the state “${status}”.` } : {}) };
    });
  },
};

const caches: Collector = {
  id: "cache", label: "ElastiCache cluster", covers: /^Amazon ElastiCache\|NodeUsage:cache\./, permissions: ["elasticache:DescribeCacheClusters"], changedBy: ["elasticache"],
  async list(aws, region) {
    return (await marked(aws, "elasticache", region, "DescribeCacheClusters", "2015-02-02", "CacheClusters")).map((node) => {
      const id = xmlText(node, "CacheClusterId"), type = xmlText(node, "CacheNodeType"), engine = xmlText(node, "Engine"), nodes = Number(xmlText(node, "NumCacheNodes"));
      return { id, name: id, kind: "cache", service: "Amazon ElastiCache", region, detail: `${engine}, ${nodes} × ${type}`, running: true, startedAt: xmlText(node, "CacheClusterCreateTime") || null, idle: null,
        meters: [{ usage: `NodeUsage:${type}`, offer: "AmazonElastiCache", match: { cacheEngine: engine[0].toUpperCase() + engine.slice(1) }, quantity: nodes, per: "hour" }] };
    });
  },
};

interface SearchNodes { Enabled?: boolean; Type?: string; Count?: number }
interface SearchCluster { InstanceType: string; InstanceCount: number; DedicatedMasterEnabled?: boolean; DedicatedMasterType?: string; DedicatedMasterCount?: number; WarmEnabled?: boolean; WarmType?: string; WarmCount?: number; NodeOptions?: Array<{ NodeConfig: SearchNodes }> }
interface SearchDomain { DomainName: string; Deleted?: boolean; ClusterConfig: SearchCluster; EBSOptions?: { EBSEnabled?: boolean; VolumeType?: string; VolumeSize?: number } }

/** The nodes of a domain besides those that hold its data, each kind with its own type. */
const otherNodes = (cluster: SearchCluster): SearchNodes[] => [
  { Enabled: cluster.DedicatedMasterEnabled, Type: cluster.DedicatedMasterType, Count: cluster.DedicatedMasterCount },
  { Enabled: cluster.WarmEnabled, Type: cluster.WarmType, Count: cluster.WarmCount },
  ...(cluster.NodeOptions ?? []).map((option) => option.NodeConfig),
].filter((nodes) => nodes.Enabled);

const searchDomains: Collector = {
  id: "search", label: "OpenSearch domain", covers: /^Amazon OpenSearch Service\|(ESInstance:|ES:(GP2|GP3|PIOPS)-Storage$)/, permissions: ["es:ListDomainNames", "es:DescribeDomains"], changedBy: ["es"],
  async list(aws, region) {
    const { DomainNames } = await aws.rest<{ DomainNames: Array<{ DomainName: string }> }>("es", region, "GET", "/2021-01-01/domain");
    const domains: SearchDomain[] = [];
    for (let at = 0; at < DomainNames.length; at += 5) {
      const names = DomainNames.slice(at, at + 5).map((item) => item.DomainName);
      domains.push(...(await aws.rest<{ DomainStatusList: SearchDomain[] }>("es", region, "POST", "/2021-01-01/opensearch/domain-info", { DomainNames: names })).DomainStatusList);
    }
    return domains.filter((domain) => !domain.Deleted).map(({ DomainName, ClusterConfig, EBSOptions }) => {
      const node = (type: string, quantity: number): Meter => ({ usage: `ESInstance:${type.replace(/\.(search|elasticsearch)$/, "")}`, offer: "AmazonES", quantity, per: "hour" });
      const storage = EBSOptions?.EBSEnabled ? STORAGE[EBSOptions.VolumeType ?? ""] : undefined;
      return { id: DomainName, name: DomainName, kind: "search", service: "Amazon OpenSearch Service", region, detail: `${ClusterConfig.InstanceCount} × ${ClusterConfig.InstanceType}`, running: true, startedAt: null, idle: null, meters: [
        node(ClusterConfig.InstanceType, ClusterConfig.InstanceCount),
        ...otherNodes(ClusterConfig).map((nodes) => node(nodes.Type!, nodes.Count!)),
        ...(storage ? [{ usage: `ES:${storage}-Storage`, offer: "AmazonES", quantity: EBSOptions!.VolumeSize! * ClusterConfig.InstanceCount, per: "month" as const }] : []),
      ] };
    });
  },
};

const warehouses: Collector = {
  id: "warehouse", label: "Redshift cluster", covers: /^Amazon Redshift\|Node:/, permissions: ["redshift:DescribeClusters"], changedBy: ["redshift"],
  async list(aws, region) {
    return (await marked(aws, "redshift", region, "DescribeClusters", "2012-12-01", "Clusters")).map((node) => {
      const id = xmlText(node, "ClusterIdentifier"), type = xmlText(node, "NodeType"), nodes = Number(xmlText(node, "NumberOfNodes")), running = xmlText(node, "ClusterStatus") !== "paused";
      return { id, name: id, kind: "warehouse", service: "Amazon Redshift", region, detail: `${nodes} × ${type}${running ? "" : ", paused"}`, running, startedAt: xmlText(node, "ClusterCreateTime") || null, idle: null,
        meters: running ? [{ usage: `Node:${type}`, offer: "AmazonRedshift", quantity: nodes, per: "hour" }] : [] };
    });
  },
};

/** Every name on a list of EKS. */
export const eksNames = (aws: AwsClient, region: string, path: string, list: string): Promise<string[]> => paged(async (token) => {
  const page = await aws.rest<Record<string, string[]> & { nextToken?: string }>("eks", region, "GET", `${path}${token ? `?nextToken=${encodeURIComponent(token)}` : ""}`);
  return { items: page[list], next: page.nextToken };
});
/** A cluster of EKS or a group of its nodes, as far as both tell how they are. */
export interface EksState { status?: string; health?: { issues?: Array<{ message: string }> } }
export const eksTrouble = ({ status = "", health }: EksState): string | undefined => health?.issues?.map(({ message }) => message).join(" ") || (/FAILED|DEGRADED/.test(status) ? `Its status is ${status}.` : undefined);

interface EksCluster extends EksState { name: string; createdAt?: number; version?: string; upgradePolicy?: { supportType?: string } }
const eksClusters = async (aws: AwsClient, region: string): Promise<EksCluster[]> =>
  Promise.all((await eksNames(aws, region, "/clusters", "clusters")).map(async (name) => (await aws.rest<{ cluster: EksCluster }>("eks", region, "GET", `/clusters/${encodeURIComponent(name)}`)).cluster));

/** A version of Kubernetes, and until when AWS supports it: at no extra price, and after that for one. */
export interface EksVersion { clusterVersion: string; versionStatus: string; endOfStandardSupportDate?: number; endOfExtendedSupportDate?: number }
export const eksVersions = (aws: AwsClient, region: string): Promise<EksVersion[]> => paged(async (token) => {
  const page = await aws.rest<{ clusterVersions: EksVersion[]; nextToken?: string }>("eks", region, "GET", `/cluster-versions?includeAll=true${token ? `&nextToken=${encodeURIComponent(token)}` : ""}`);
  return { items: page.clusterVersions, next: page.nextToken };
});

const EKS = "Amazon Elastic Container Service for Kubernetes";
const eksResource = (kind: string, usage: string, region: string, { name, version = "", createdAt }: EksCluster): Resource => ({ id: name, name, kind, service: EKS, region, detail: `Kubernetes ${version}`.trim(), running: true, startedAt: fromSeconds(createdAt), idle: null,
  meters: [{ usage: `AmazonEKS-Hours:${usage}`, offer: "AmazonEKS", quantity: 1, per: "hour" }] });

const kubernetes: Collector = {
  id: "kubernetes", label: "EKS cluster", covers: /^Amazon Elastic Container Service for Kubernetes\|AmazonEKS-Hours:perCluster$/, permissions: ["eks:ListClusters", "eks:DescribeCluster"], changedBy: ["eks"],
  list: async (aws, region) => (await eksClusters(aws, region)).map((cluster) => ({ ...eksResource("kubernetes", "perCluster", region, cluster), trouble: eksTrouble(cluster) })),
};

/** What a cluster costs besides, while its version of Kubernetes is only supported for an extra price. It is a list of its own, so that whoever may not read the versions still has the clusters. */
const kubernetesSupport: Collector = {
  id: "kubernetes-support", label: "EKS extended support", covers: /^Amazon Elastic Container Service for Kubernetes\|AmazonEKS-Hours:extendedSupport$/, permissions: ["eks:DescribeClusterVersions"], changedBy: ["eks"],
  async list(aws, region) {
    const clusters = await eksClusters(aws, region), extended = clusters.length ? (await eksVersions(aws, region)).filter(({ versionStatus }) => versionStatus === "EXTENDED_SUPPORT").map(({ clusterVersion }) => clusterVersion) : [];
    // One that is set to standard support is upgraded by AWS instead.
    return clusters.filter(({ version = "", upgradePolicy }) => extended.includes(version) && upgradePolicy?.supportType !== "STANDARD").map((cluster) => eksResource("kubernetes-support", "extendedSupport", region, cluster));
  },
};

interface FargateTask { taskArn: string; cpu: string; memory: string; group?: string; startedAt?: number; capacityProviderName?: string; platformFamily?: string; attributes?: Array<{ name: string; value?: string }> }

const onSpot = (task: FargateTask): boolean => task.capacityProviderName === "FARGATE_SPOT";
const totalOf = (tasks: FargateTask[], what: "cpu" | "memory"): number => tasks.reduce((total, task) => total + Number(task[what]) / 1024, 0);

/** How the bill's names for what a task takes begin. */
function fargateKind(task: FargateTask): string {
  const arm = task.attributes?.some((item) => item.name === "ecs.cpu-architecture" && item.value === "arm64");
  return `${onSpot(task) ? "SpotUsage-" : ""}Fargate-${/windows/i.test(task.platformFamily ?? "") ? "Windows-" : arm ? "ARM-" : ""}`;
}

/** What tasks are billed for. Those of one service can differ: a part of them on spot capacity, or on another processor. */
function fargateMeters(tasks: FargateTask[]): Meter[] {
  return [...new Set(tasks.map(fargateKind))].sort().flatMap((kind) => {
    const alike = tasks.filter((task) => fargateKind(task) === kind), cpus = totalOf(alike, "cpu"), hour = (usage: string, quantity: number): Meter => ({ usage: `${kind}${usage}`, offer: "AmazonECS", quantity, per: "hour" });
    return [hour("vCPU-Hours:perCPU", cpus), hour("GB-Hours", totalOf(alike, "memory")), ...(kind.endsWith("Windows-") ? [hour("OS-Hours:perCPU", cpus)] : [])];
  });
}

/** The tasks of one service, or of one task family, are one resource: a person thinks of the service, not of its tasks. */
function fargateResource(cluster: string, group: string, tasks: FargateTask[], region: string): Resource {
  const spot = tasks.filter(onSpot).length, name = group.replace(/^(service|family):/, ""), isService = group.startsWith("service:"), id = `${isService ? "service" : "task-definition"}/${cluster}/${name}`;
  const started = tasks.map((task) => task.startedAt).filter((at): at is number => at !== undefined);
  return { id, name, kind: "fargate", service: ECS, region, count: tasks.length, ...(isService ? { group: { id, name, kind: "service" as const } } : {}),
    detail: `${tasks.length} ${tasks.length === 1 ? "task" : "tasks"} in ${cluster}, ${totalOf(tasks, "cpu")} vCPU, ${totalOf(tasks, "memory")} GB${spot ? `, ${spot} on spot` : ""}`, running: true,
    startedAt: started.length ? fromSeconds(Math.min(...started)) : null, idle: null, meters: fargateMeters(tasks),
    cpus: { "Fargate Standard/OnDemand": totalOf(tasks.filter((task) => !onSpot(task)), "cpu"), "Fargate Standard/Spot": totalOf(tasks.filter(onSpot), "cpu") } };
}

/** Asks ECS for one of its actions. */
export const askEcs = <T>(aws: AwsClient, region: string, action: string, body: object): Promise<T> => aws.json<T>("ecs", region, `AmazonEC2ContainerServiceV20141113.${action}`, body);
/** Every ARN on a list of ECS. */
export const ecsArns = (aws: AwsClient, region: string, action: string, list: string, body: object = {}): Promise<string[]> => paged(async (nextToken) => {
  const page = await askEcs<Record<string, string[]> & { nextToken?: string }>(aws, region, action, { ...body, nextToken });
  return { items: page[list], next: page.nextToken };
});

const fargate: Collector = {
  id: "fargate", label: "Fargate service", covers: /^Amazon Elastic Container Service\|(SpotUsage-)?Fargate-(ARM-|Windows-)?(vCPU-Hours:perCPU|GB-Hours|OS-Hours:perCPU)$/, permissions: ["ecs:ListClusters", "ecs:ListTasks", "ecs:DescribeTasks"], changedBy: ["ecs"],
  async list(aws, region) {
    const groups = await Promise.all((await ecsArns(aws, region, "ListClusters", "clusterArns")).map(async (cluster) => {
      const arns = await ecsArns(aws, region, "ListTasks", "taskArns", { cluster, launchType: "FARGATE" });
      const byGroup = new Map<string, FargateTask[]>();
      for (let at = 0; at < arns.length; at += 100) {
        const { tasks } = await askEcs<{ tasks: FargateTask[] }>(aws, region, "DescribeTasks", { cluster, tasks: arns.slice(at, at + 100) });
        for (const task of tasks) byGroup.set(task.group ?? "", [...(byGroup.get(task.group ?? "") ?? []), task]);
      }
      return [...byGroup].map(([group, tasks]) => fargateResource(cluster.split("/").at(-1)!, group, tasks, region));
    }));
    return groups.flat();
  },
};

const machineLearning: Collector = {
  id: "machine-learning", label: "SageMaker endpoint or notebook", covers: /^Amazon SageMaker\|(Host|Notebk):ml\./,
  permissions: ["sagemaker:ListEndpoints", "sagemaker:DescribeEndpoint", "sagemaker:DescribeEndpointConfig", "sagemaker:ListNotebookInstances"], changedBy: ["sagemaker"],
  async list(aws, region) {
    const ask = <T>(action: string, body: object) => aws.json<T>("sagemaker", region, `SageMaker.${action}`, body);
    const base = { kind: "machine-learning", service: "Amazon SageMaker", region, running: true, idle: null };
    const endpoints = await paged<{ EndpointName: string; CreationTime: number }>(async (NextToken) => {
      const page = await ask<{ Endpoints: Array<{ EndpointName: string; EndpointStatus: string; CreationTime: number }>; NextToken?: string }>("ListEndpoints", { MaxResults: 100, NextToken });
      // One that is being scaled or updated keeps running.
      return { items: page.Endpoints.filter((endpoint) => !/^(Creating|Failed|Deleting)$/.test(endpoint.EndpointStatus)), next: page.NextToken };
    });
    const notebooks = await paged<{ NotebookInstanceName: string; InstanceType: string; CreationTime?: number }>(async (NextToken) => {
      const page = await ask<{ NotebookInstances: Array<{ NotebookInstanceName: string; InstanceType: string; CreationTime?: number }>; NextToken?: string }>("ListNotebookInstances", { StatusEquals: "InService", MaxResults: 100, NextToken });
      return { items: page.NotebookInstances, next: page.NextToken };
    });
    const hosted = await Promise.all(endpoints.map(async ({ EndpointName, CreationTime }) => {
      const live = await ask<{ EndpointConfigName: string; ProductionVariants?: Array<{ VariantName: string; CurrentInstanceCount?: number }> }>("DescribeEndpoint", { EndpointName });
      const { ProductionVariants } = await ask<{ ProductionVariants: Array<{ VariantName: string; InstanceType?: string }> }>("DescribeEndpointConfig", { EndpointConfigName: live.EndpointConfigName });
      // A serverless variant has no instance type; it is billed by request and comes from the bill.
      const meters = ProductionVariants.filter((variant) => variant.InstanceType).map((variant): Meter => ({ usage: `Host:${variant.InstanceType}`, offer: "AmazonSageMaker",
        quantity: live.ProductionVariants?.find((item) => item.VariantName === variant.VariantName)?.CurrentInstanceCount ?? 0, per: "hour" }));
      return { ...base, id: `endpoint/${EndpointName.toLowerCase()}`, name: EndpointName, detail: ProductionVariants.map((variant) => variant.InstanceType ?? "serverless").join(", "), startedAt: fromSeconds(CreationTime), meters };
    }));
    return [...hosted, ...notebooks.map((item): Resource => ({ ...base, id: `notebook-instance/${item.NotebookInstanceName.toLowerCase()}`, name: item.NotebookInstanceName, detail: item.InstanceType, startedAt: fromSeconds(item.CreationTime),
      meters: [{ usage: `Notebk:${item.InstanceType}`, offer: "AmazonSageMaker", quantity: 1, per: "hour" }] }))];
  },
};

interface LightsailInstance { name: string; arn: string; bundleId: string; createdAt: number; state: { name: string }; hardware: { ramSizeInGb: number } }

/** A bundle on the bill: "MemoryOptimizedBundleUsage:16GB_win_IPv6" for m_large_win_ipv6_1_0. */
function bundleUsage({ bundleId, hardware: { ramSizeInGb } }: LightsailInstance): string {
  const kind = bundleId.startsWith("m_") ? "MemoryOptimized" : bundleId.startsWith("c_") ? "ComputeOptimized" : "";
  return `${kind}BundleUsage:${ramSizeInGb}GB${bundleId.includes("_win_") ? "_win" : ""}${bundleId.includes("_ipv6_") ? "_IPv6" : ""}`;
}

const lightsail: Collector = {
  id: "lightsail", label: "Lightsail instance", covers: /^Amazon Lightsail\|(Memory|Compute)?(Optimized)?BundleUsage:/, permissions: ["lightsail:GetInstances"], changedBy: ["lightsail"],
  async list(aws, region) {
    const found = await paged<LightsailInstance>(async (pageToken) => {
      const page = await aws.json<{ instances: LightsailInstance[]; nextPageToken?: string }>("lightsail", region, "Lightsail_20161128.GetInstances", { pageToken });
      return { items: page.instances, next: page.nextPageToken };
    });
    // One that is stopped costs the same until it is deleted.
    return found.map((instance) => ({ id: instance.arn.split(":").at(-1)!, name: instance.name, kind: "lightsail", service: "Amazon Lightsail", region, detail: `${instance.bundleId}, ${instance.hardware.ramSizeInGb} GB of memory`, running: true,
      startedAt: fromSeconds(instance.createdAt), idle: instance.state.name === "stopped" ? "Stopped, and still paid for" : null, meters: [{ usage: bundleUsage(instance), offer: "AmazonLightsail", quantity: 1, per: "hour" }] }));
  },
};

export const COLLECTORS: Collector[] = [instances, volumes, addresses, natGateways, vpcEndpoints, loadBalancers, databases, caches, searchDomains, warehouses, kubernetes, kubernetesSupport, fargate, machineLearning, lightsail];

export interface RegionFailure { region: string; error: string }
export interface InventoryFailure extends RegionFailure { kind: string }
export interface Inventory { resources: Resource[]; failures: InventoryFailure[]; /** Regions the company's organization keeps closed: nobody may list anything there. */ closed: string[] }

/** How AWS words a refusal by the organization, which nobody in the account can lift. */
const BY_ORGANIZATION = /service control policy/;

/** Always in the same order, so that what is said about them only changes when they do. */
export const byRegion = <T extends RegionFailure>(failures: T[]): T[] => failures.sort((left, right) => left.region.localeCompare(right.region));

/** The regions switched on in this account. */
export async function enabledRegions(aws: AwsClient): Promise<string[]> {
  return xmlList(await aws.query("ec2", "us-east-1", "DescribeRegions", "2016-11-15"), "regionInfo").map((node) => xmlText(node, "regionName"));
}

/** The ends of the ARNs that carry a tag in a region. */
export async function taggedArns(aws: AwsClient, region: string, tag: { key: string; values: string[] }): Promise<string[]> {
  return paged<string>(async (PaginationToken) => {
    const page = await aws.json<{ PaginationToken?: string; ResourceTagMappingList: Array<{ ResourceARN: string }> }>("tagging", region, "ResourceGroupsTaggingAPI_20170126.GetResources", { TagFilters: [{ Key: tag.key, Values: tag.values }], ResourcesPerPage: 100, PaginationToken });
    return { items: page.ResourceTagMappingList.map((item) => item.ResourceARN), next: page.PaginationToken || undefined };
  });
}

/** What a resource can be called by the end of its ARN: everything after each / and :. */
export const arnEnds = (arn: string): string[] => [...arn.matchAll(/[/:]/g)].map(({ index }) => arn.slice(index + 1));

/** Every service of every region is a server of its own, with its own limits, so many can be asked at the same time. */
const LISTS_AT_ONCE = 40;

/** One list in one region. */
export interface Listing { region: string; collector: Collector }
export const everythingIn = (regions: string[]): Listing[] => regions.flatMap((region) => COLLECTORS.map((collector) => ({ region, collector })));

/** Reads lists, those of a tag's resources when there is one. A kind the credentials may not read, or that fails, is reported and the rest is still read. `before` is what the last reading had. */
export async function readInventory(aws: AwsClient, jobs: Listing[], tag: { key: string; values: string[] } | null, before: Array<Pick<Resource, "kind" | "region">> = []): Promise<Inventory> {
  const failures: InventoryFailure[] = [], read = new Set<string>(), regions = [...new Set(jobs.map(({ region }) => region))];
  const found = await mapWithConcurrency(jobs, LISTS_AT_ONCE, async ({ region, collector }) => {
    try {
      const list = await collector.list(aws, region);
      read.add(region);
      return list;
    } catch (error) {
      // Not every service is offered in every region; where it is not, nothing of it ran before either.
      if ((error as AwsError).code !== NO_SUCH_HOST || before.some((resource) => resource.kind === collector.id && resource.region === region)) failures.push({ kind: collector.id, region, error: (error as Error).message });
      return [];
    }
  });
  let resources = found.flat();
  if (tag) {
    const arns = (await mapWithConcurrency(regions, 5, async (region) => {
      try { return await taggedArns(aws, region, tag); }
      // Without the tags nobody can say which resources are the project's, so none of the region's lists counts as read.
      catch (error) { failures.push(...jobs.filter((job) => job.region === region).map(({ collector }) => ({ kind: collector.id, region, error: (error as Error).message }))); return []; }
    })).flat();
    const tagged = new Set(arns.flatMap(arnEnds));
    resources = resources.filter((resource) => tagged.has(resource.tagId ?? resource.id));
  }
  const stopped = new Set(resources.filter((resource) => resource.kind === "instance" && !resource.running).map((resource) => resource.id));
  for (const resource of resources) if (resource.attachedTo && stopped.has(resource.attachedTo)) resource.idle = `Attached to ${resource.attachedTo}, which is stopped`;
  const closed = regions.filter((region) => !read.has(region) && failures.some((failure) => failure.region === region && failure.kind === instances.id && BY_ORGANIZATION.test(failure.error)));
  failures.sort((left, right) => left.kind.localeCompare(right.kind));
  return { resources, failures: byRegion(failures.filter((failure) => !closed.includes(failure.region))), closed };
}
