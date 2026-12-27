// What people commonly want to hear about when somebody does it, as an alert names it: "service:Action", or a part of that. The
// server compares it with what CloudTrail and OpenAI's audit log record (src/aws-costs/rules.ts matchesEvent).

export const EVENTS = [
  ["Users, keys and rights", [
    ["iam:CreateUser", "A user is created"], ["iam:CreateAccessKey", "An access key is created"], ["iam:CreateServiceSpecificCredential", "A Bedrock API key is created"], ["iam:CreateLoginProfile", "A user gets a password"],
    ["iam:CreateRole", "A role is created"], ["iam:UpdateAssumeRolePolicy", "Others may take a role"], ["iam:Attach", "A policy is attached"], ["iam:Put", "Rights are written into a user or a role"], ["ConsoleLogin", "Somebody signs in to the console"],
  ]],
  ["Machines", [
    ["ec2:RunInstances", "A machine is created"], ["ec2:StartInstances", "A machine is started"], ["ec2:TerminateInstances", "A machine is deleted"], ["ec2:RequestSpot", "Spot machines are asked for"], ["ec2:CreateVolume", "A disk is created"], ["ecs:CreateService", "A container service is created"],
    ["eks:CreateCluster", "A Kubernetes cluster is created"], ["lambda:CreateFunction", "A function is created"],
  ]],
  ["AI", [
    ["bedrock:", "Anything is changed in Bedrock"], ["bedrock:CreateProvisionedModelThroughput", "Bedrock throughput is bought"], ["sagemaker:Create", "Anything is created in SageMaker"],
  ]],
  ["Databases and storage", [
    ["rds:Create", "A database is created"], ["rds:Delete", "A database is deleted"], ["rds:Modify", "A database is changed"], ["dynamodb:CreateTable", "A DynamoDB table is created"], ["elasticache:Create", "A cache is created"], ["redshift:CreateCluster", "A Redshift cluster is created"],
    ["s3:CreateBucket", "A bucket is created"], ["s3:DeleteBucket", "A bucket, or its protection, is deleted"], ["s3:PutBucketPolicy", "Who may use a bucket is changed"],
  ]],
  ["Network", [
    ["ec2:AuthorizeSecurityGroupIngress", "A port is opened"], ["ec2:CreateNatGateway", "A NAT gateway is created"], ["elasticloadbalancing:CreateLoadBalancer", "A load balancer is created"], ["ec2:AllocateAddress", "A public address is taken"], ["cloudfront:Create", "Anything is created in CloudFront"],
  ]],
  ["Secrets and protection", [
    ["secretsmanager:GetSecretValue", "A secret is read"], ["secretsmanager:CreateSecret", "A secret is created"], ["kms:ScheduleKeyDeletion", "An encryption key is to be deleted"], ["cloudtrail:StopLogging", "The record of changes is switched off"], ["guardduty:Delete", "GuardDuty is switched off"],
  ]],
  ["What binds for long", [
    ["savingsplans:CreateSavingsPlan", "A savings plan is bought"], ["ec2:PurchaseReservedInstancesOffering", "Reserved machines are bought"], ["rds:PurchaseReservedDBInstancesOffering", "Reserved databases are bought"], ["marketplace:", "Anything is bought in the AWS Marketplace"],
  ]],
  ["OpenAI", [
    ["openai:api_key.created", "An API key is created"], ["openai:api_key.deleted", "An API key is revoked"], ["openai:service_account.created", "A service account is created"], ["openai:user.added", "Somebody joins the organization"], ["openai:invite.sent", "Somebody is invited"],
    ["openai:role.assignment.created", "Somebody gets a role"], ["openai:project.created", "A project is created"], ["openai:rate_limit.updated", "A rate limit is changed"], ["openai:organization.updated", "The organization's settings are changed"],
  ]],
];

const KNOWN = new Map(EVENTS.flatMap(([, events]) => events));
/** What an event is called: in words when it is one of these, or as it is written. */
export const eventWords = (name) => KNOWN.get(name) ?? name;
export const isKnownEvent = (name) => KNOWN.has(name);
