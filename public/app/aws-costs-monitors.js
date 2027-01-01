// What can be watched besides the costs: types of resources, each with what can be wrong with it. The page lists them under
// “Add a monitor” (aws-costs-monitor-fields.js), and the server reads what they need (src/aws-costs/health.ts). One more type is
// one more entry here, as long as CloudWatch has its numbers; what only AWS's lists tell is read in src/aws-costs/standing.ts.
// Machines, pods and tasks come and go all day where something scales by itself, so nothing here is a problem before it has
// lasted longer than that takes.

/** A number of CloudWatch by its namespace, its dimensions, its name and what of every five minutes counts. `of`: it counts as a percentage of that one. `factor` makes another unit of it. One that is `lasting` is read by the minute, and of every five the least counts: what comes and goes within them is not there all along. */
const metric = (namespace, by, name, stat, more = {}) => ({ namespace, by, name, stat, ...more });
const LASTING = { lasting: true };
const eks = (namespace, name, stat, more = {}) => [metric(namespace, ["ClusterName"], name, stat, more)];
const rds = (name, stat, more = {}) => [metric("AWS/RDS", ["DBInstanceIdentifier"], name, stat, more)];
const ec2 = (name, stat, more = {}) => [metric("AWS/EC2", ["InstanceId"], name, stat, more)];
const cache = (name) => [metric("AWS/ElastiCache", ["CacheClusterId"], name, "Average")];
const domain = (name, stat, more = {}) => [metric("AWS/ES", ["ClientId", "DomainName"], name, stat, more)];
const targets = (name, more = {}) => ["AWS/ApplicationELB", "AWS/NetworkELB"].map((namespace) => metric(namespace, ["LoadBalancer", "TargetGroup"], name, "Maximum", more));

const GB = 1 / 2 ** 30, INSIGHTS = "Needs Container Insights, an add-on that AWS charges for.";
/** What an hour of something costs, which nobody is told of before they want that. */
const cost = (what) => ({ says: `${what} costs more than \${limit} an hour for {minutes} minutes`, limit: 5, minutes: 15, off: true });
const cpu = (what, metrics, more = {}) => ({ says: `the CPU of ${what} is above {limit}% for {minutes} minutes`, limit: 90, minutes: 30, title: `CPU of ${what.replace(/^a /, "the ")} {name}: {value}%`, metrics, ...more });

/**
 * For each type what one of it is called, and its checks. `kind`: what the list of running resources calls it
 * (src/aws-costs/inventory.ts), so that CloudWatch is only asked for those that are there. A check `says` when somebody is told,
 * with the numbers that they can change; one that is `off` is not chosen at first. With `metrics` it is over its limit (or `below`
 * it) in every five minutes of the time, or in all of the time together when that is a `total`, of which there have to be `least` so
 * many; `title` is what is told. One without them is found in AWS's lists.
 */
export const MONITORS = {
  eks: { one: "EKS cluster", kind: "kubernetes", checks: {
    problem: { says: "AWS reports a problem with a cluster or its nodes", minutes: 5 },
    pending: { says: "pods find no machine to run on for {minutes} minutes", minutes: 15, title: "Pods in {name} find no machine to run on", metrics: eks("AWS/EKS", "scheduler_pending_pods_UNSCHEDULABLE", "Sum", LASTING) },
    short: { says: "a node group has fewer machines than it wants for {minutes} minutes", minutes: 15 },
    crash: { says: "pods keep crashing for {minutes} minutes", note: INSIGHTS, minutes: 15, title: "Pods in {name} keep crashing", metrics: eks("ContainerInsights", "pod_container_status_waiting_reason_crash_loop_back_off", "Maximum") },
    nodes: { says: "nodes have failed for {minutes} minutes", note: INSIGHTS, minutes: 15, title: "Failed nodes in {name}: {value}", metrics: eks("ContainerInsights", "cluster_failed_node_count", "Maximum", LASTING) },
    support: { says: "AWS charges extra for its version of Kubernetes, or will within 30 days" },
    full: { says: "a node group is at its maximum for {minutes} minutes", minutes: 60, off: true },
    cost: cost("a cluster with its machines"),
  } },
  services: { one: "ECS service", checks: {
    problem: { says: "a deployment fails, or tasks keep stopping" },
    short: { says: "a service has fewer tasks than it wants for {minutes} minutes", minutes: 10 },
    cpu: cpu("a service", [metric("AWS/ECS", ["ClusterName", "ServiceName"], "CPUUtilization", "Average")], { off: true }),
    memory: { says: "the memory of a service is more than {limit}% full for {minutes} minutes", limit: 90, minutes: 30, off: true, title: "Memory of {name}: {value}%", metrics: [metric("AWS/ECS", ["ClusterName", "ServiceName"], "MemoryUtilization", "Average")] },
    full: { says: "a service is at its maximum of tasks for {minutes} minutes", minutes: 60, off: true },
    cost: cost("a service"),
  } },
  groups: { one: "Auto Scaling group", checks: {
    short: { says: "a group has fewer machines than it wants for {minutes} minutes", minutes: 10 },
    full: { says: "a group is at its maximum for {minutes} minutes", minutes: 60, off: true },
    cost: cost("a group"),
  } },
  machines: { one: "EC2 machine", kind: "instance", checks: {
    status: { says: "a machine fails AWS's own checks for {minutes} minutes", minutes: 10, title: "The machine {name} fails AWS's checks", metrics: ec2("StatusCheckFailed", "Maximum", LASTING) },
    cpu: cpu("a machine", ec2("CPUUtilization", "Average"), { off: true }),
    cost: cost("a machine"),
  } },
  databases: { one: "RDS database", kind: "database", checks: {
    state: { says: "AWS reports a problem with a database, such as a full disk" },
    space: { says: "less than {limit} GB is free for {minutes} minutes", limit: 5, minutes: 15, below: true, title: "Free space of the database {name}: {value} GB", metrics: rds("FreeStorageSpace", "Minimum", { factor: GB }) },
    cpu: cpu("a database", rds("CPUUtilization", "Average")),
    cost: cost("a database"),
  } },
  functions: { one: "Lambda function", checks: {
    errors: { says: "more than {limit}% of a function's calls fail within {minutes} minutes", limit: 10, minutes: 60, total: true, least: 3, title: "Failed calls of {name}: {value}%", metrics: [metric("AWS/Lambda", ["FunctionName"], "Errors", "Sum", { of: "Invocations" })] },
    throttles: { says: "calls are turned away for {minutes} minutes, because too many run at once", minutes: 15, title: "Calls of {name} are turned away", metrics: [metric("AWS/Lambda", ["FunctionName"], "Throttles", "Sum")] },
  } },
  balancers: { one: "load balancer", kind: "load-balancer", checks: {
    unhealthy: { says: "a target fails its health check for {minutes} minutes", minutes: 10, title: "Targets of {name} that fail their health check: {value}", metrics: targets("UnHealthyHostCount", LASTING) },
    down: { says: "no target is healthy for {minutes} minutes", limit: 1, minutes: 5, below: true, title: "No target of {name} is healthy", metrics: targets("HealthyHostCount") },
    errors: { says: "more than {limit}% of the requests end in a server error within {minutes} minutes", limit: 5, minutes: 15, total: true, least: 10, title: "Server errors behind {name}: {value}% of the requests", metrics: [metric("AWS/ApplicationELB", ["LoadBalancer"], "HTTPCode_Target_5XX_Count", "Sum", { of: "RequestCount" })] },
  } },
  queues: { one: "SQS queue", checks: {
    age: { says: "the oldest message waits longer than {limit} minutes", limit: 60, minutes: 10, title: "The oldest message in {name} waits {value} minutes", metrics: [metric("AWS/SQS", ["QueueName"], "ApproximateAgeOfOldestMessage", "Maximum", { factor: 1 / 60 })] },
    waiting: { says: "more than {limit} messages wait for {minutes} minutes", limit: 1000, minutes: 30, off: true, title: "Messages waiting in {name}: {value}", metrics: [metric("AWS/SQS", ["QueueName"], "ApproximateNumberOfMessagesVisible", "Average")] },
  } },
  tables: { one: "DynamoDB table", checks: {
    reads: { says: "reads are turned away for {minutes} minutes", minutes: 15, title: "Reads of the table {name} are turned away", metrics: [metric("AWS/DynamoDB", ["TableName"], "ReadThrottleEvents", "Sum")] },
    writes: { says: "writes are turned away for {minutes} minutes", minutes: 15, title: "Writes to the table {name} are turned away", metrics: [metric("AWS/DynamoDB", ["TableName"], "WriteThrottleEvents", "Sum")] },
  } },
  apis: { one: "API Gateway API", checks: {
    errors: { says: "more than {limit}% of an API's requests end in a server error within {minutes} minutes", limit: 5, minutes: 15, total: true, least: 10, title: "Server errors of the API {name}: {value}% of the requests", metrics: [metric("AWS/ApiGateway", ["ApiName"], "5XXError", "Sum", { of: "Count" }), metric("AWS/ApiGateway", ["ApiId"], "5xx", "Sum", { of: "Count" })] },
  } },
  sites: { one: "CloudFront distribution", checks: {
    errors: { says: "more than {limit}% of the requests end in a server error for {minutes} minutes", limit: 5, minutes: 15, title: "Server errors of the distribution {name}: {value}% of the requests", metrics: [metric("AWS/CloudFront", ["DistributionId", "Region"], "5xxErrorRate", "Average")] },
  } },
  models: { one: "Bedrock model", checks: {
    errors: { says: "more than {limit}% of a model's calls fail on AWS's side within {minutes} minutes", limit: 5, minutes: 15, total: true, least: 5, title: "Failed calls of {name}: {value}%", metrics: [metric("AWS/Bedrock", ["ModelId"], "InvocationServerErrors", "Sum", { of: "Invocations" })] },
    throttles: { says: "calls are turned away for {minutes} minutes, because there are too many", minutes: 15, title: "Calls of {name} are turned away", metrics: [metric("AWS/Bedrock", ["ModelId"], "InvocationThrottles", "Sum")] },
  } },
  caches: { one: "ElastiCache cluster", kind: "cache", checks: {
    memory: { says: "the memory is more than {limit}% full for {minutes} minutes", limit: 90, minutes: 15, title: "Memory of {name}: {value}% full", metrics: cache("DatabaseMemoryUsagePercentage") },
    cpu: cpu("a cluster", cache("EngineCPUUtilization")),
    cost: cost("a cluster"),
  } },
  search: { one: "OpenSearch domain", kind: "search", checks: {
    red: { says: "a domain is red, which means that some of its data is missing", minutes: 10, title: "The domain {name} is red", metrics: domain("ClusterStatus.red", "Maximum", LASTING) },
    blocked: { says: "nothing can be written to a domain", minutes: 10, title: "Nothing can be written to the domain {name}", metrics: domain("ClusterIndexWritesBlocked", "Maximum", LASTING) },
    space: { says: "less than {limit} GB is free on one of its machines for {minutes} minutes", limit: 5, minutes: 15, below: true, title: "Free space of the domain {name}: {value} GB", metrics: domain("FreeStorageSpace", "Minimum", { factor: 1 / 1024 }) },
    cost: cost("a domain"),
  } },
  gateways: { one: "NAT gateway", kind: "nat-gateway", checks: {
    ports: { says: "connections fail for {minutes} minutes, because a gateway has no port left", minutes: 15, title: "The NAT gateway {name} has no port left", metrics: [metric("AWS/NATGateway", ["NatGatewayId"], "ErrorPortAllocation", "Sum")] },
  } },
  workflows: { one: "Step Functions workflow", checks: {
    failed: { says: "a run fails", minutes: 60, total: true, title: "Failed runs of {name} within an hour: {value}", metrics: [metric("AWS/States", ["StateMachineArn"], "ExecutionsFailed", "Sum")] },
  } },
};

/** Several of a type: "EKS clusters". */
export const manyOf = (type) => `${MONITORS[type].one}s`;

/** A text with its numbers in it. */
export const filled = (text, values) => text.replace(/\{(\w+)\}/g, (all, name) => values[name]);

/** The numbers that stand in the words of a check, as they are at first. */
export const numbersIn = (check) => Object.fromEntries(["limit", "minutes"].filter((name) => check.says.includes(`{${name}}`)).map((name) => [name, check[name]]));
/** A monitor of a type as it is at first. */
export const monitorOf = (type) => ({ kind: "health", type, checks: Object.fromEntries(Object.entries(MONITORS[type].checks).filter(([, { off }]) => !off).map(([id, check]) => [id, numbersIn(check)])), names: [] });
/** What waits for something to be wrong, rather than for a cost or for something that is done. */
export const isMonitor = ({ condition: { kind } }) => kind === "health" || kind === "metric";

/** The numbers of a check: those a person chose, and otherwise its own. */
export const numbersOf = ({ limit, minutes }, chosen) => ({ limit: chosen.limit ?? limit ?? 0, minutes: chosen.minutes ?? minutes ?? 0 });
/** When a check tells somebody, as the end of "Tell me when …". */
export const checkWords = (type, id, chosen) => { const check = MONITORS[type].checks[id]; return filled(check.says, numbersOf(check, chosen)); };

/** What of the values of a metric counts, in words. */
export const STATISTICS = { Average: "average", Maximum: "highest value", Minimum: "lowest value", Sum: "sum" };
/** The same for a metric that somebody named. */
export const metricWords = ({ namespace, metric: name, stat, above, limit, minutes }) => `the ${STATISTICS[stat]} of ${name} (${namespace}) is ${above ? "above" : "below"} ${limit.toLocaleString("en-US")} ${stat === "Sum" ? "within" : "for"} ${minutes} minutes`;
