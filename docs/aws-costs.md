# AWS costs

A project can follow what it costs in AWS: what was billed, what it costs right now, where the month is heading, what is unusual, and who changed what. It also tells you what looks suspicious in the account: a service nobody used before, an unknown IP address, secrets or a database used in an unusual way, new users. Code reads all of it from AWS at the times you choose, and an AI explains it. Alerts and reports go to the channels Joint Bob already has.

Open the project's row menu and choose **AWS costs**. The first time, the page asks how to get into AWS. **Test access** says which parts the credentials may read, and **Start** begins. Every project has its own access, schedule, budget, alerts, reports and panels. **Settings → AWS costs** lists the projects this machine follows, with what each has spent and is heading for.

## How current it is

AWS does not bill in real time. It updates Cost Explorer up to three times a day, and a day is complete about a day after it ends. So the page does not wait for the bill: it also lists what runs, measures what is used and puts prices on both.

| What | Where it comes from | Read |
| --- | --- | --- |
| Complete days by service, usage type, region, account and tag | Cost Explorer | Every 8 hours (1 to 24, your choice) |
| The forecast for this month and the next | Cost Explorer's own forecast, or the current rate while AWS has too little history to make one | With the bill |
| The cost right now, an hour | Three parts that do not overlap: what runs × its price, what CloudWatch counted in the last hour × what a unit cost on the bill, and everything else at its usual billed day | Every check |
| Today and yesterday | The hourly cost measured since then, or the bill where it already says more | Every check |
| Who changed what | CloudTrail's event history, or Amazon EventBridge | Twice a minute, or at once |
| Unusual spending | The cost right now against the last week; billed days against the two weeks before them, and AWS Cost Anomaly Detection | Every check; with the bill |
| What looks suspicious | The same events, the bill, the use of each database in CloudWatch, and Amazon GuardDuty where it is on | Twice a minute, or at once; the bill and GuardDuty with every check; the databases once an hour |

A check runs every 5 minutes, about every minute while someone uses the page, and within about a minute after something was started or stopped. It takes 5 to 10 seconds. A new instance or database shows in it with its cost an hour, and with the person or role that started it once the event is known. Unusual spending needs two checks that agree, and the second one follows a minute after the first. Amounts that are measured and not billed yet are marked everywhere they are shown, and the bill replaces them when it arrives.

A price comes from your own bill when the bill has one, so discounts are included, and what is free or paid for in advance counts as it does on the bill. Otherwise it is AWS's public price. Hours in which nothing was read, because the machine was off, count at the usual billed day, or at what is known to have run then where that is more. Amounts are US dollars and days are UTC days, as on the AWS bill.

### Within seconds

CloudTrail's event history has an event one to three minutes after it happened, and sometimes later. If that is too slow, switch on **Tell me within seconds** under **Security** in the page's settings. The alert then goes out as soon as AWS hands the event on. In a real account that took:

| What was done | Seconds |
| --- | --- |
| A user or an access key was made | 2 to 5 |
| A secret was read, or the trail was changed | 2 to 6 |
| A port was opened, or an address or a machine was started | 2 to 8 |
| A database was changed | 1 to 7 |
| A bucket was changed | 4 to 11 |
| Something in DynamoDB, CloudWatch Logs, SNS or SQS was changed | 3 to 33 |

This is the only part that makes something in the AWS account, so it is off until you want it:

- in every region a rule in Amazon EventBridge, which picks the events, and a queue in Amazon SQS, at which Joint Bob waits;
- a trail in CloudTrail with an S3 bucket, only if the account has no trail that records everything in every region, because EventBridge gets its events from a trail. The bucket's files are deleted after a day.

All of it is called `joint-bob-events-` and eight letters and digits. It needs a second IAM policy, which the page shows and which only reaches what has this name. A new trail takes about three minutes to begin with every service in every region. For the first ten minutes, and wherever events do not come at once, Joint Bob also goes on reading the event history. Once an hour it makes a harmless change in every region to see that events still come, and the settings say so when they do not. If somebody takes the rule, the queue or the trail away, you are told, and it is made again.

When you switch it off, stop following the costs or delete the project, Joint Bob deletes all of it again. If AWS refuses that, it says what is still there.

## What looks suspicious

As soon as an event is known, code compares it with what is usual in the account. It works from the first day, because it looks up what CloudTrail remembers of the last 90 days for everyone who turns up. The **Anomalies** tab lists what it finds beside unusual costs, each with who did it, from where, why it is told and what happened. The AI adds what it probably means and what to check first.

| Kind | What is told |
| --- | --- |
| New services and regions | The first change in a service or a region in 90 days, and whatever is on the bill for the first time in two weeks or more, whatever it costs |
| Unusual usage | A day with more than three times the most, and five times the usual, of the two weeks before |
| Unknown IP addresses | A user, a role or a machine that acts from a network it was never seen in. For the credentials of an EC2 instance this is serious: somebody else may have them |
| Secrets | A secret in Secrets Manager or Parameter Store that somebody reads for the first time; five within an hour are serious; several that AWS refused |
| Databases | Far more connections, data sent or reads than in the two weeks before; a snapshot given to another account; a copy made from a backup; a new master password; a database deleted without a last snapshot |
| New users, keys and rights | Every user, access key and console password that a person makes; three within an hour are serious, also when a program makes them; administrator rights; a role that another account may take |
| Sign-ins | Five failed ones within an hour, one that succeeds after them, the root user, and a user without a second factor |
| Refused requests | Ten changes within an hour that AWS did not allow |
| Protection switched off | CloudTrail, GuardDuty, Security Hub, AWS Config, flow logs, backups and encryption keys |
| Open to the internet | A port such as SSH or a database's, a bucket, a snapshot, a machine image, a database or a function |
| GuardDuty findings | What Amazon GuardDuty found, in the regions where it is on |

Each different thing somebody does is an incident of its own and is told at once: a second port that is opened, another user, another key. When the same user or role does three of a kind within an hour, they are told together as one serious incident, so that a script does not send you fifty alerts; after a quiet hour the next one is told again. The same thing done again within a day is not. What is usual is not told either: databases that somebody copies, changes or deletes regularly, and users and rights that a program changes regularly.

It looks at the whole account the credentials belong to, also when a tag narrows the costs to a part of it. If several projects follow the same account, leave this on in one of them, or each of them tells you the same.

A program that does more than can be looked up is watched for three days before something about it can be unusual. Under **Security** in the page's settings you can name the users, roles, IP addresses and ranges you expect, such as a deployment role or an office, or switch this part off.

**What it cannot see.** CloudTrail's event history does not have what is asked inside a database, sign-ins to one, single files read from S3, single items read from DynamoDB, or reading that AWS refused. Failed sign-ins through IAM Identity Center are not judged. Joint Bob sees that a database is used far more than usual, but not by whom. GuardDuty sees more of this, for a price of its own; Joint Bob does not switch it on. It tells you what happened and stops nothing, so this is a second pair of eyes and not a guard at the door.

## Access

Choose one under **Settings** on the page:

- **Access key from Secrets.** An AWS account in Secrets that this project may use. If it is taken away from the project later, the checks stop and say so.
- **Role of the machine.** The IAM role of the EC2 instance Joint Bob runs on. Nothing is stored.
- **AWS CLI profile.** A profile on the machine, which can use single sign-on or a role in another account. It needs the AWS CLI on the machine.

**The permissions it needs** holds an IAM policy to copy. It only reads: costs, activity, metrics, prices and lists of what runs. If you leave a part out, the page says what AWS refused and shows the rest. Only **Tell me within seconds** needs more, and has a policy of its own. If nobody has used Cost Explorer in the account yet, open it once in the AWS console, which switches it on; AWS then needs about a day to prepare the bill. Use credentials of the management account of an organization to see all of the organization's accounts.

Everyone who can open the project on the machine can look, except people signed in from another machine of the cluster, who have no Settings. They see the costs, but not the credentials, where alerts and reports go, or what the AI was told to pay attention to. Changing the settings, running a check and asking the AI are for the person who saved the settings last and for the machine's admin. The machine's role, its CLI profiles and its Telegram groups reach further than one project, so only the admin can choose them.

Everything runs as the person who saved the settings last. If they can no longer open the project, the checks stop and the page says so, until the admin saves the settings again.

## What belongs to the project

Everything in the account, unless you narrow it with a tag or a list of accounts. A tag has to be activated as a cost allocation tag in AWS first; AWS bills by it from then on. You can also choose the regions to look in, up to three tags to break the costs down by, unblended or amortized costs, and whether credits count.

By default the regions on the bill are read with every check, and every region that is switched on once an hour, so something started in a new region is found; a region where somebody just did something is read at once. A region that your organization keeps closed with a service control policy is left alone and tried again once a day; what is billed there counts at its usual day.

## When it runs

**How often** in the page's settings has the schedule of the checks. Press **Change**, write it in your own words (“Every 10 minutes on workdays, but not at night”) and the AI fills in the form, or fill it in yourself. Analyses and reports have schedules of the same kind. The bill has its own pace, because AWS charges for reading it; when AWS refuses it, it is asked for again after an hour, then after two, four and so on. The button beside the time of the last check reads everything now, the bill too.

## Alerts

An alert waits for one of these:

| Alert | For example |
| --- | --- |
| Spending reaches an amount, in a day, a week or a month | Bedrock costs $20 today |
| The month is heading over a limit | 100% of the monthly budget, or $5,000 |
| The cost right now is high | $5 an hour |
| A day costs more than the week before it | 50% and at least $10 more |
| Spending is unusual | At least $5 more than usual |
| Something looks suspicious | Everything, what is worth a look, or only what is serious; of every kind or of some |
| Something new runs | Anything matching `g5`, from $1 an hour or at a price that is not known |
| Someone changes something in AWS | `RunInstances` by anyone |
| The AI answers yes to a question | “Is anything running that nobody used this week?” |

Spending, the cost right now and a day's increase can be limited to one service. **In your own words** fills in the form for you. A project starts with three alerts: unusual spending, something suspicious that is worth a look, and a forecast over the monthly budget, which waits until you enter a budget.

Each alert goes to the channels you choose for it, and **Send a test** tries them:

- **In Joint Bob:** on open pages of the machine that reads the costs, when a project is open in them. Whatever you missed is in the **Alerts** tab.
- **Push notification:** to your devices that get this project's notifications.
- **ntfy:** a server saved in Settings → Notifications, and a topic.
- **Telegram:** a group connected to an assistant team on this machine.

A condition that goes on is one alert, repeated only if you ask for it every so many hours. When it stops and starts again, that is a new alert. Some costs only come with the bill and take a day, a week or a month over its amount after it has ended; you are told that too, once. What one alert finds in one check is one message. The Alerts tab shows how each channel took it. If AWS cannot be read for an hour, all channels your alerts use get one message saying so, since no alert can come until it is fixed.

## Reports

Make a report now, or let a schedule make and send it. Choose its period (yesterday, the last 7, 30 or 90 days, this month, last month) and its parts: a summary by the AI, forecast, cost a day, services, regions, accounts, anomalies, what changed, the most expensive resources, what looks unused, and alerts. A report opens as one page with its charts, which you can print or download. Its CSV file has what each service cost on each day, and whether that is billed or measured. A scheduled report goes to its channels as a short text with a link. One that is new, gets other times or is switched on again waits for its next time. The last 100 reports are kept.

## The page

**Arrange panels** on the overview chooses its panels, their order and their width; everyone who opens the project's costs sees the same. There are twelve: this month, cost a day, right now, services, regions, accounts, running resources, what looks unused, anomalies, latest changes, analysis and alerts. Every chart can be read with the keyboard and shown as a table. The period you choose is remembered in your browser. When the settings were changed somewhere else since the page read them, on your phone for example, it says so instead of undoing that change.

**Breakdown** shows a period by service, region, account or tag next to the same number of days before it, each with its parts. **Anomalies** shows unusual costs and what looks suspicious, together or apart. **Activity** shows what started, stopped and changed size, and what people and services did.

## The AI

The AI is the background agent of [Settings → System AI](system-ai.md). It gets the collected numbers as text. It has no tools and no access to AWS, and what it answers is checked before it is used.

It analyses the costs every day at 08:00 and when something unusual starts, at most once an hour for the latter. It says what the money goes to, what changed and why, explains each unusual cost and each suspicion, and suggests what would save money. Tell it in the settings what to pay attention to, ask it a question in the **Analysis** panel, or switch it off: everything else keeps working.

## What reading costs

AWS charges $0.01 for each Cost Explorer request. With the default pace that is about 13 requests a day, or $4 a month for each project. Each extra tag adds a request to every reading of the bill, and an organization with several accounts adds two. CloudWatch charges $0.01 for every 1,000 metrics, which usually adds $1 to $3 a month. In an account with hundreds of tables or load balancers use is measured less often, so that this stays under about $11. The use of the databases, asked for once an hour, adds a few cents for each of them. CloudTrail's event history, GuardDuty's findings, the price list and the lists of resources are free. **Tell me within seconds** adds about $1 to $2 a month, for asking the queues and for the files of its trail. If the account has a trail already that records only a part, AWS also charges $2 for every 100,000 events that both trails record. **Test access** costs about $0.03. The page's settings show what reading has cost this month.

## Several machines

One machine reads a project's costs: the one they were set up on, such as the EC2 instance whose role may read the account. Open the page on another machine that shares the project and it asks that one. Your own machines (twins) can change everything from there; other members of the cluster can only look. When more than one machine follows the project, choose between them at the top of the page.

Settings and history stay on the machine that reads. Bills are kept for about two years, readings for 120 days (one an hour after two days), alerts, unusual spending, suspicions and reports for 400 days, and changes, activity and analyses for 120 days. **Stop and forget everything read** removes all of it, and what was made in AWS to be told within seconds. **Follow these costs** only pauses the reading.

## Limits

- The list of what runs has EC2 instances, EBS volumes, public IPv4 addresses, NAT gateways, VPC endpoints, load balancers, RDS databases, ElastiCache, OpenSearch, Redshift, EKS, Fargate and SageMaker.
- Usage is measured for Bedrock tokens, Lambda, NAT gateway traffic, load balancer capacity, DynamoDB requests, log ingestion, API Gateway, Aurora Serverless and CloudFront. All other services count at their usual billed day.
- What runs can only be listed in the account the credentials belong to. An organization's other accounts count at their usual billed day.
- A usual billed day is the middle one of the last seven complete days, so one expensive day does not change it. When two days in a row are both well above or below the week before them, the last one counts instead. What begins or ends there therefore shows after two complete days on the bill.
- With a tag, usage counts as the project's usual share of the account's usage, and AWS Cost Anomaly Detection is left out because it looks at the whole account.
- The first check goes back four months. The cost right now is compared with your own history after two days, and with a usual billed day until then.
- AWS GovCloud and the China regions are not supported.

## For developers

`src/aws-costs/` reads AWS, stores and computes; it knows nothing about the web server. `src/server/aws-cost*.ts` has the schedule, access, alerts, AI, reports and other machines. `public/app/aws-cost*.js` is the page. Reports and pages draw their charts with the same `public/app/aws-cost-charts.js`. Requests to AWS are signed by hand (`src/s3-client.ts`), so there is no AWS SDK.

A new kind of resource is one more collector in `src/aws-costs/inventory.ts`, with the usage types it accounts for on the bill and the permissions it needs. A service measured by its use is one more driver in `src/aws-costs/usage.ts`. What looks suspicious starts in `src/aws-costs/watch.ts`; a rare thing worth a word is one more line in `src/aws-costs/deeds.ts`.

`src/server/aws-cost-watch.ts` decides when the event history is read, waits at the queues, and has every event judged and told as soon as it comes. `src/aws-costs/instant.ts` makes, tries and removes what that needs in AWS. A check does not read the event history where the watch does, because CloudTrail answers only twice a second in a region.

`test/fake-aws.ts` stands in for AWS in the tests, with `test/fake-aws-events.ts` for queues, rules, trails and buckets:

```bash
npm run test:file -- test/aws-costs-*.test.ts
npm run test:file -- test/ui/ui-aws-costs*.test.ts
```
