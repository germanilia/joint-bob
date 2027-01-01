# Control panel: costs and security of the accounts

A project can follow what it costs in AWS and at OpenAI, in one account or in several: what runs, what it costs right now, where the month is heading, what is unusual, and who changed what. It also tells you what looks suspicious, within seconds: a new user, role or key, the first GPU machine, a service nobody used before, an unknown IP address, secrets or a database used in an unusual way. It watches the resources you choose as well, such as EKS clusters, queues or databases, and tells you when one of them has a problem. Machines that come and go because something [scales by itself](#what-scales-by-itself) are no news. Code reads all of it and calculates the costs, and an AI explains them. Alerts and reports go to the channels Joint Bob already has. Each account can have a kill switch for an emergency.

Most of this page is about AWS accounts. What is different for OpenAI is under [OpenAI](#openai).

Open **Control panel** in the left bar, or on a phone in the menu. The name at the top of the page lists all your projects; choose the one you want. A project's row menu leads there too. The first time, choose under **Host** which machine reads the costs, if several share the project. One that is always on is best, such as a server, and you use the page from your own machine all the same (see [Several machines](#several-machines)). Then tick the AWS accounts to follow, one or several, or choose **OpenAI** and paste an admin key, and press **Start**: Joint Bob tries each of them first and says what does not work. From then on the project is in the left bar under **Control panel**, with what it spent this month, whichever machine follows it.

The page offers the access keys in Secrets that are meant for this project: first those attached to it or its workspace, which are ticked already, then those shared with a cluster that has the project. **Others on** the machine opens the rest: your other access keys, the machine's AWS CLI profiles and its own role. Every project has its own accounts, budget, alerts, reports and panels. **Settings → Control panel** lists every project whose costs are followed, on this machine or another one, with its host and with what it has spent and is heading for. From there you open its page or go straight to its settings.

## How current it is

AWS does not bill in real time: what somebody starts now is in Cost Explorer some hours later. So Joint Bob does not wait for it. It lists what runs, measures what is used and puts prices on both.

| What | Where it comes from | Read |
| --- | --- | --- |
| What runs, and what it costs an hour | The lists of resources, and AWS's public price list | With every scan. That is every minute, or as often as you choose for each account, from 10 seconds to a day. After somebody starts, stops or changes something, the lists it can be in are read within seconds |
| What is used, such as the tokens of each Bedrock model | CloudWatch | Every 5 minutes, or every 1 to 60 |
| What was spent today and this month | What everything cost an hour in the time between two scans, added up | With every scan |
| The forecast for this month | What was spent, and the cost right now until the month ends | With every scan |
| Who did what | CloudTrail's event history, or Amazon EventBridge | Twice a minute, or at once |
| Jumps and unusual spending | The cost right now against some minutes ago, and against the last week | With every scan |
| What looks suspicious | The same events, the use of each database in CloudWatch, and Amazon GuardDuty where it is on | Twice a minute, or at once; GuardDuty with every scan; the databases once an hour |
| What is wrong with the resources that a [monitor](#monitors) watches | AWS's own lists, and CloudWatch | The lists with every scan, CloudWatch every 5 minutes |

The first scan also fills the month so far as well as it can be told: from when everything was started that runs now, and from what CloudWatch counted. Machines and containers that have ended by then are in it too, because AWS counts the vCPUs in use for its quotas; their types are those that were started last. In a real account where hundreds of short-lived machines come and go this came to $708, and the bill to $723. What else was deleted before the first scan, such as a load balancer, a NAT gateway or a database, is not known. Hours in which nothing was read, because the machine was off, count at what was known to run then. Amounts are US dollars and days are UTC days, as on the AWS bill.

The first scan takes about half a minute, and each one after it 5 to 10 seconds. Unusual spending against the last week is told once it has really cost that much more than usual, so machines that run for some minutes are not; a jump and everything somebody does are told at once.

### Within seconds

CloudTrail's event history has an event one to three minutes after it happened, and sometimes later. With **Tell me within seconds** the alert goes out as soon as AWS hands the event on. In a real account that took:

| What was done | Seconds |
| --- | --- |
| A role, a user, an access key or a Bedrock API key was made | 2 to 7 |
| Somebody tried to start a GPU machine, and AWS refused it | 2 to 6 |
| A service was used that nobody had used in 90 days | 8 to 9 |
| The cost jumped, because a machine for $0.53 an hour was started | 4 to 6 |
| A secret was read, or the trail was changed | 2 to 6 |
| A port was opened, or an address or a machine was started | 2 to 8 |
| A database was changed | 1 to 7 |
| A bucket was changed | 4 to 11 |
| Something in DynamoDB, CloudWatch Logs, SNS or SQS was changed | 3 to 33 |

This is the only part that makes something in the AWS account. The switch is on when you add an account, and says so; switch it off if you do not want it. It makes:

- in every region a rule in Amazon EventBridge, which picks the events, and a queue in Amazon SQS, at which Joint Bob waits;
- a trail in CloudTrail with an S3 bucket, only if the account has no trail that records everything in every region, because EventBridge gets its events from a trail. The bucket's files are deleted after a day.

All of it is called `joint-bob-events-` and eight letters and digits. It needs a second IAM policy, which the page shows and which only reaches what has this name. A new trail takes three to six minutes to begin in every region. For the first ten minutes, and wherever events do not come at once, Joint Bob also goes on reading the event history. Once an hour it makes a harmless change in every region to see that events still come, and the settings say so when they do not. If somebody takes the rule, the queue or the trail away, you are told, and it is made again.

When you switch it off, take the account from the page, stop following the costs or delete the project, Joint Bob deletes all of it again. If AWS refuses that, it says what is still there.

### The bill too

Some costs cannot be calculated from what runs and what is used: storage in S3 and in snapshots, data transfer, support, tax, discounts, and services that are not in the list under [Limits](#limits). To have those as well, switch on **Read the bill too** for an account. Joint Bob then reads Cost Explorer every 8 hours, or every 1 to 24, and shows:

- complete days as AWS billed them, by service, usage type, region, account and tag, going back to the months before;
- AWS's own forecast for this month and the next;
- today and yesterday as they are calculated, until the bill has them. They are marked everywhere they are shown, and the bill replaces them;
- prices from your own bill, so discounts are included, and what is free or paid for in advance counts as it does there;
- what AWS Cost Anomaly Detection found, and days that were well above the two weeks before them.

## Several accounts

Every account has an access of its own, such as one access key in Secrets for each. Add accounts under **Settings → Accounts** on the page: choose AWS or OpenAI, then what to get in with. Several AWS accounts can be added at once. Each also has its own scan interval, regions, security settings and its own switch, so one can be paused while the others go on. The **Accounts** panel shows how each one does, when it was read, and what it costs.

With two accounts or more, the row of buttons above the page chooses which ones it is about: the amounts, charts, anomalies, activity, alerts and answers of the AI then cover only those. Your choice is remembered in your browser and does not change what others see. An alert or a report can be about some of the accounts too. The monthly budget is for all of them together.

An account counts once: the same one with other credentials or another tag is refused. When an account cannot be read any more, because its key was deleted for example, choose a new key for it in the same place. It takes the place of the old one, and the account keeps its settings and its history.

## OpenAI

An organization of OpenAI is on the board beside the AWS accounts, with the same amounts, charts, alerts and reports. It is read with an **admin key**, which an owner of the organization makes at [platform.openai.com](https://platform.openai.com/settings/organization/admin-keys). The API key of one project cannot do it. Under **Add accounts** choose **OpenAI**, give it a name and paste the key. Joint Bob tries it first, then keeps it in Secrets of the machine that reads the costs, as the variable `OPENAI_ADMIN_KEY`. It is attached to nothing, so no conversation gets it unless you ask Bob about this account. A key that is in Secrets already can be chosen instead.

| What | Where it comes from | Read |
| --- | --- | --- |
| What was spent, by model and project | The organization's bill, which has today's use too | Every ten minutes |
| What it costs right now | The tokens of the last hour for each model, at the prices of the bill | With every scan, every minute unless you choose otherwise |
| The forecast for this month | What was spent, and days like those of the last week | With every scan |
| The keys of all projects, and the admin keys | Their lists | With every scan |
| Who did what | The audit log, once an owner has switched it on for the organization | With every scan |

All of this is free. What looks suspicious there is a new API key, a new admin key and the first use of a model in 30 days. With the audit log also people and service accounts that are added, new roles and rights, protection that is switched off, and five failed sign-ins from one address within an hour. Without the log the page says that it could not be read, and shows the rest.

By default the whole organization counts. In the account's settings you can name some of its projects by their ids, such as `proj_abc123`: then only their costs and keys count, and the admin keys are left out.

## The kill switch

For an emergency, such as a key that leaked, an account can have a switch that takes everybody's access away at once. What it does belongs to the service:

| Account | The switch |
| --- | --- |
| AWS | deletes all IAM users, with their access keys, passwords, second factors and rights |
| OpenAI | revokes the API keys of all projects and the admin keys of the organization |

It is off until you switch it on in the settings of an account, and each account has its own. There you also choose:

- **What it gets in with.** What the account is read with, or something else. For AWS it needs rights that reading does not, and the page has a policy to copy. Whoever has those rights can delete every user, so it is best to give them to a user or a role that is used for nothing else, and to choose that here. At OpenAI the admin key has to be allowed to delete keys.
- **Who stays.** Names, one in each line: users in AWS; at OpenAI keys, their owners or whole projects. What Joint Bob itself gets in with, for any account of the board, always stays.

The account then has the button **Kill switch…** in the settings and in the **Accounts** panel, for the person who set the costs up and for the admins of the machines that have the project. Nobody else sees it. It opens a box that changes nothing yet: it looks up who would go, who stays and why, names on your list that were found nowhere, and rights that are missing. The red button works once you have typed the name of the account. Then everybody is locked out first, with the access keys and passwords, and the users are deleted after that; at OpenAI the admin keys go before the others, because they can make new ones. Whoever is made meanwhile goes too. The box shows how far it is, and it goes on when you close it. In the end it says what is gone and what is left with the reason, and the same is sent wherever the alerts about the account go. If Joint Bob is restarted in between, the box says that it was cut off, and you can use it again.

**It cannot be undone**, and only a person can use it: no alert, no schedule and not Bob. What it does not reach:

- In AWS, roles, people of IAM Identity Center and the root user are no IAM users and stay. Whoever already took a role keeps it until that session ends. Programs that use a role go on working, and those that use a user's access key stop.
- At OpenAI a revoked key mostly stops within seconds, and after 15 minutes at the latest. Whoever can sign in to OpenAI can make new keys.

Its own work is in the account's activity as well, so an alert can tell you of it, such as a second factor that was removed.

## What looks suspicious

As soon as an event is known, code compares it with what is usual in the account. It works from the first day, because it looks up what CloudTrail remembers of the last 90 days for everyone who turns up. The **Anomalies** tab lists what it finds beside unusual costs, each with who did it, from where, why it is told and what happened. The AI adds what it probably means and what to check first. What was done before you added the account is listed as well, but no alert is sent about it.

| Kind | What is told |
| --- | --- |
| New services and regions | The first change in a service or a region in 90 days and, where the bill is read, whatever is on it for the first time in two weeks or more |
| GPU machines | A machine with GPUs or other AI chips, in EC2 or SageMaker, that somebody starts while no other one runs, with what it costs an hour. A try that AWS refuses is told too |
| Unusual usage | A day with more than three times the most, and five times the usual, of the two weeks before |
| Unknown IP addresses | A user, a role or a machine that acts from a network it was never seen in. For the credentials of an EC2 instance this is serious: somebody else may have them |
| Secrets | A secret in Secrets Manager or Parameter Store that somebody reads for the first time; five within an hour are serious; several that AWS refused |
| Databases | Far more connections, data sent or reads than in the two weeks before; a snapshot given to another account; a copy made from a backup; a new master password; a database deleted without a last snapshot |
| New users, keys and rights | Every user, role, access key, Bedrock API key and console password that a person makes; three users, keys or passwords within an hour are serious, also when a program makes them; administrator rights; a role that another account may take |
| Sign-ins | Five failed ones within an hour, one that succeeds after them, the root user, and a user without a second factor |
| Refused requests | Ten changes within an hour that AWS did not allow |
| Protection switched off | CloudTrail, GuardDuty, Security Hub, AWS Config, flow logs, backups and encryption keys |
| Open to the internet | A port such as SSH or a database's, a bucket, a snapshot, a machine image, a database or a function |
| GuardDuty findings | What Amazon GuardDuty found, in the regions where it is on |

Each thing somebody does is an incident of its own and is told at once: a second port that is opened, another user, another key. What a person does by hand is told each time, also when it is the same thing again, up to ten of a kind within an hour. When the same user, role or program does three of a kind within an hour, they are told together as well, as one serious incident. A program that does the same again within a day is not told again, so that a script does not send you fifty alerts. What is usual is not told either: databases that somebody copies, changes or deletes regularly, and users and rights that a program changes regularly. Where CloudTrail does not say who sent a request, the address it came from is not judged, because it could be anybody's.

It looks at the whole account the credentials belong to, also when a tag narrows the costs to a part of it. If several projects follow the same account, leave this on in one of them, or each of them tells you the same.

The API keys for Bedrock that last are told when they are made. The ones that last up to twelve hours are made without a call to AWS, so CloudTrail has nothing about them until they are used.

A program that does more than can be looked up, and a role whose machines come and go, are watched for three days before something about them can be unusual. Under **Security** in an account's settings you can name the users, roles, IP addresses and ranges you expect, such as a deployment role or an office, or switch this part off.

**What it cannot see.** CloudTrail's event history does not have what is asked inside a database, sign-ins to one, single files read from S3, single items read from DynamoDB, or reading that AWS refused. Failed sign-ins through IAM Identity Center are not judged, and neither are the sign-ins of an app's own users through Amazon Cognito, who are nobody in the account. Joint Bob sees that a database is used far more than usual, but not by whom. GuardDuty sees more of this, for a price of its own; Joint Bob does not switch it on. It tells you what happened and stops nothing, so this is a second pair of eyes and not a guard at the door.

## Access

Joint Bob gets into an AWS account with one of these:

- **An access key in Secrets.** An AWS account in Secrets that this project may use. If it is deleted or taken away from the project later, the checks stop and say so, until you choose another one. Everything else can still be changed meanwhile.
- **An AWS CLI profile.** A profile on the machine, which can use single sign-on or a role in another account. It needs the AWS CLI on the machine.
- **The role of the machine.** The IAM role of the EC2 instance Joint Bob runs on. Nothing is stored.
- **An IAM role** that one of these takes, in the same account or another one, with an external ID if the role asks for one. Paste several, one in each line, to add them together. Each role has to trust the user or the role that takes it.

**The permissions this needs in AWS** holds an IAM policy to copy. It only reads: activity, metrics, prices, lists of what runs and how it is, and the bill if you want it. If you leave a part out, the page says what AWS refused and shows the rest. A newer version of Joint Bob can need more than an earlier one: monitors and the limits of what scales by itself do. Copy the policy again then. Only **Tell me within seconds** needs more, and has a policy of its own. If nobody has used Cost Explorer in the account yet and you want the bill, open it once in the AWS console, which switches it on; AWS then needs about a day to prepare it. Use credentials of the management account of an organization to see the bill of all of the organization's accounts.

An organization of OpenAI is read with an admin key in Secrets, see [OpenAI](#openai).

Everyone who can open the project sees its costs and can change what is followed, alerts, reports and settings, whoever set them up and on whichever of its machines they are. Two things are for fewer people. A kill switch is for the person who set the costs up and for the admins of the machines that have the project. The machine's role, its CLI profiles and its Telegram groups reach further than one project, so only the machine's admin can choose them; somebody else gives an account an access key that is meant for the project. What is different at other machines is under [Several machines](#several-machines).

Everything runs as the person who set the costs up, with their keys, also after somebody else changed something. If they can no longer open the project, the checks stop and the page says so, until somebody who can saves the settings again and goes on with access of their own. Costs that were set up from another machine belong to nobody of this one until its admin saves them, and use access keys only for as long as they are meant for the project.

## What belongs to the project

Everything in the account, unless you narrow it with a tag or, for an organization's bill, a list of accounts. For the bill a tag has to be activated as a cost allocation tag in AWS first; AWS bills by it from then on. You can also choose the regions to look in and, for a bill, up to three tags to break the costs down by, unblended or amortized costs, and whether credits count.

By default the regions where something runs or is billed are read with every check, and every region that is switched on once an hour, so something started in a new region is found; a region where somebody just did something is read at once. A region that your organization keeps closed with a service control policy is left alone and tried again once a day; what is billed there counts at its usual day.

## When it runs

Two things have a pace of their own:

- **How often an account is read** is set for each one, under **How often** in its settings: every 10 seconds, every minute, every hour. **On a schedule…** takes a schedule instead. Press **Change**, write it in your own words (“Every 10 minutes on workdays, but not at night”) and the AI fills in the form, or fill it in yourself. How much is used and the bill have paces of their own, because AWS charges for asking.
- **How often the page is refreshed** is chosen at the top of the page and remembered in your browser. **Live** shows everything as soon as it is known. Otherwise it is refreshed every 5 seconds to 5 minutes, or only by hand.

Analyses and reports have schedules of the same kind as an account. When AWS refuses the bill, it is asked for again after an hour, then after two, four and so on. The button at the top reads the accounts you look at now, and the bill of those whose bill is read.

## Alerts

An alert waits for one of these:

| Alert | For example |
| --- | --- |
| Spending reaches an amount, in a day, a week or a month | Bedrock costs $20 today |
| The month is heading over a limit | 100% of the monthly budget, or $5,000 |
| The cost right now is high | $5 an hour |
| The cost right now jumps | By $1 an hour and 20% within 15 minutes |
| A day costs more than the week before it | 50% and at least $10 more |
| Spending is unusual | Once it has cost $5 more than usual |
| Something looks suspicious | Everything, what is worth a look, or only what is serious; of every kind or of some |
| Something new runs | Anything matching `g5`, from $1 an hour or at a price that is not known |
| Someone does something | A role is created, a machine is started, a secret is read, an API key of OpenAI is made, by anyone or by somebody you name |
| A resource has a problem | Pods of an EKS cluster find no machine to run on for 15 minutes, see [Monitors](#monitors) |
| A metric of CloudWatch passes a limit | Your shop counted no `OrdersPlaced` within an hour |
| The AI answers yes to a question | “Is anything running that nobody used this week?” |

A jump is counted from the lowest cost within its minutes, so what ends meanwhile does not hide it. Its percent is of everything that you spend at that moment. Spending, the cost right now and a day's increase can be limited to one service. **In your own words** fills in the form of a new alert for you. A project starts with four alerts: something suspicious that is worth a look, a jump of $0.50 an hour and 20% within 15 minutes, unusual spending, and a forecast over the monthly budget, which waits until you enter a budget.

**Choose events to watch** lists what people commonly want to hear about, in groups: users, keys and rights, machines, AI, databases and storage, network, secrets and protection, what binds for long, and OpenAI. Tick what you want to be told of, and add anything else as CloudTrail calls it, such as `states:CreateStateMachine`, or as OpenAI's audit log does, such as `openai:project.archived`. A part of a name is enough: `rds:` is everything that is changed in RDS. Reading is not recorded, except that of secrets.

**Suppress** leaves out what you expect: parts of the names of people, resources, services or regions, or an address, with commas between them, such as `github-runner`. A whole address stands for itself and not for a longer one, and the name of a kind of suspicion, such as `Unknown IP addresses`, for everything of that kind. A jump, unusual spending, something suspicious, something new, what somebody does and a monitor can have it. A jump is then counted without what is left out.

What an alert suppresses it does not tell you any more, and what it told of that leaves the list of alerts. Unless another alert still tells of it, it leaves **Anomalies** too, where **Suppressed** shows it by itself. The AI and the reports do not bring it up either; the AI answers when you ask about it. **Activity** goes on showing everything. Each alert has what it suppresses below it: press ✕ beside an entry, and you are told again.

**What to do** stands below each alert and below everything under **Anomalies**, with a button for each step, such as **Find out who it was**, **Lock them out**, **Stop it** or **Undo it**. Press one and Bob opens a conversation of its own, which starts at once with the keys of that account (see [Asking Bob](#asking-bob)). Before he changes anything there he says exactly what, and waits for your yes. The message that goes to your channels begins with the same advice, so it is what you read first on a phone.

**Suppress…** opens a box with what the alert can leave out from now on, each with one press, from this one thing to the whole alert. Of somebody who worked from an unknown address that is this address, every unknown address of this person, anything from this address, everything this person does, and everything of this kind. A program that runs in the cloud can have a new address every day: choose every unknown address of its user then. Of unusual costs it is the service, or whatever costs less than a round amount above this one. Of what a monitor found it is anything about that resource, this problem for all of them, or whatever lasts less than some minutes more. The last choice switches the alert off: it tells you nothing more, and what is found stays under **Anomalies**. It is saved at once, what was told about it leaves the list, and **Undo** takes it back. Later, **Tell me again…** does that below everything under **Suppressed**. The ✕ beside an item puts away only this one: when it happens again, you are told again.

**To change an alert** in another way, press the pencil beside anything it told you about. The same box opens right below, with what the alert says now. Say what should change in your own words, such as “not for the CI runners, and only from 2 dollars an hour”, and press **Try it**. The box then says what the alert would be, and the list around it shows which of the alerts it raised would still have come and which would not. Say more if that is not what you want: it adds to what you said before. Nothing is saved until you press **Save**. “This” in your words is the thing whose pencil you pressed. Without an alert for such a thing, the pencil begins a new one.

A try checks the raised alerts again as the changed alert would, with what is kept of what they told about: a jump or a high cost on every reading while it went on, and spending on what it came to in the end. Where too little of that is kept, it says that an alert cannot be tried. That is so for the forecast of an earlier day, for what the AI answered, and for a monitor whose numbers you change: **Look now** says what it would find with them at this moment. If the machine that reads the costs has version 2.430 or an earlier one, it is so for a jump and for what the accounts cost together too.

**All its settings** in that box, and **Edit** in the Alerts tab, open the form with everything the alert has. There you can change it by hand, or say what should change and press **Change it**. You can also tell Bob, see [Asking Bob](#asking-bob).

Each alert goes to the channels you choose for it, and **Send a test** tries them:

- **In Joint Bob:** on open pages of the machine that reads the costs and of every other one the settings were saved from, when a project is open in them. It stays until you close it, and whatever you missed is in the **Alerts** tab, with how long after it happened you were told.
- **Push notification:** to your devices that get this project's notifications. If only the machine you saved the settings from knows them, it has to be on for that.
- **ntfy:** a server saved in Settings → Notifications of the machine that reads the costs, and a topic.
- **Telegram:** a group connected to an assistant team on that machine.

A condition that goes on is one alert, repeated only if you ask for it every so many hours. When it stops and starts again, that is a new alert. Some costs only come with the bill and take a day, a week or a month over its amount after it has ended; you are told that too, once. What one alert finds in one check is one message. The Alerts tab shows how each channel took it. If an account cannot be read for an hour, all channels your alerts use get one message saying so, since no alert can come until it is fixed.

## Monitors

A monitor watches all resources of one type and tells you when one of them has a problem. Press **Add a monitor** in the **Alerts** tab and choose the type. What matters most is ticked already, each as a sentence whose numbers you can change:

| What is watched | What you are told at first |
| --- | --- |
| EKS clusters | AWS reports a problem with a cluster or its nodes; pods find no machine to run on, or keep crashing; a node group has fewer machines than it wants; nodes have failed; AWS charges extra for the version of Kubernetes, or will within 30 days |
| ECS services | A deployment fails, tasks keep stopping, or a service has fewer tasks than it wants |
| Auto Scaling groups | A group has fewer machines than it wants |
| EC2 machines | A machine fails AWS's own checks |
| RDS databases | AWS reports a problem, little space is free, or the CPU is busy for half an hour |
| Lambda functions | More than 10% of the calls fail, or calls are turned away because too many run at once |
| Load balancers | A target fails its health check, no target is healthy, or more than 5% of the requests end in a server error |
| SQS queues | The oldest message waits longer than an hour |
| DynamoDB tables | Reads or writes are turned away |
| API Gateway APIs, CloudFront distributions | More than 5% of the requests end in a server error |
| Bedrock models | More than 5% of the calls fail on AWS's side, or calls are turned away because there are too many |
| ElastiCache clusters | The memory is nearly full, or the CPU is busy for half an hour |
| OpenSearch domains | A domain is red, nothing can be written to it, or little space is free |
| NAT gateways | Connections fail because a gateway has no port left |
| Step Functions workflows | A run fails |

For some of them there is more to tick: what one costs an hour, how busy its CPU or how full its memory is, and that it has been at its maximum for an hour.

A monitor watches everything of its type in the accounts you choose, also what is made later. **Only these** narrows it down to some of them by parts of their names, and **Suppress** leaves some out. If there is nothing of the type yet it says so, and begins by itself as soon as there is. **Look now** shows what it would find at this moment, before you save it. The list of alerts says for each monitor what it watches and whether something is wrong.

A problem has to last as long as its sentence says before you are told, so nothing is raised while something starts, is updated or scales. A group that still gets more machines is on its way, however long it takes, and pods that wait only for moments are not stuck, so you are not told of either. The alert has what AWS says about it, such as why no machine could be started, and what to do. It is over when the problem is. A number has to stay on the right side of its limit for all of those minutes, and a share or a sum has to come down to half of the limit, so one that goes up and down around it does not tell you again and again.

**Anything else that CloudWatch counts** can be watched too, also what your own programs send there. Press **Add an alert**, choose **A metric of CloudWatch passes a limit**, and enter the namespace, the name of the metric and all of its dimensions as CloudWatch has them. Each queue, table or whatever else a dimension names is then watched by itself. A metric has to come at least every five minutes, unless its sum counts, and CloudWatch only finds those that had a number in the last two weeks.

What a monitor cannot see:

- What happens inside a cluster, such as one deployment. Only what EKS and CloudWatch tell about it is read. Crashing pods and failed nodes are only known with Container Insights, an add-on that AWS charges for, and pods without a machine from Kubernetes 1.28 on.
- A single machine of an Auto Scaling group, because its group replaces it. Watch the group.

## What scales by itself

Auto Scaling groups, the nodes of an EKS cluster and the services of ECS add and remove machines and tasks all day, within limits that somebody gave them. Joint Bob reads these limits. What such a group costs is no news as long as they allow it, and is left out of:

- jumps and unusual spending;
- something new that runs, and the first GPU machine;
- unusual usage on the bill;
- what is done in the account, when it is the scaling itself that starts and stops machines. What a person does with them is told as ever.

So a group that grows from two machines to its maximum of ten, or replaces its machine every hour, raises no alert. On the page it is one line, such as “3 × t3.large, between 2 and 10”, and so is what it did in a day under the latest changes. You are still told when:

- **a group is new**, its limits are raised, or its machines cost far more than before. That counts like anything else for two days, and is usual after them. A group that takes the place of a deleted one is not new if its name begins the same, as with those that Terraform and CodeDeploy make again for every change;
- **it costs more than its limits allow.** One machine or a tenth more than the maximum is fine, because AWS starts new machines before it takes the old ones away, and so are twice the tasks of an ECS service while a new version replaces the old one;
- **it is not well**, if a [monitor](#monitors) watches it: it has fewer machines than it wants or, if you tick that, has been at its maximum for an hour.

An alert with an amount of its own counts everything, also what scales: spending, the forecast, the cost right now, and a day that costs more than the week before it. With the bill, what AWS Cost Anomaly Detection finds has it in it too, because AWS does not tell it apart.

Some limits cannot be read: those of Karpenter and of EKS Auto Mode stand inside the cluster, and an ECS service without scaling has none. There, up to twice what usually runs is usual. What is billed by its use, such as Aurora Serverless or Lambda, is no such group: when that suddenly costs far more, you are told. While EKS updates a node group it raises the group's maximum itself, so the machines it adds for that count as more than usual.

The bill has one line for all machines of a type in a region. If a group uses that type, an unusual day on the bill leaves out the whole line, also other machines of the type. The cost right now does tell them apart.

## Reports

Make a report now, or let a schedule make and send it. Choose its period (yesterday, the last 7, 30 or 90 days, this month, last month) and its parts: a summary by the AI, forecast, cost a day, services, regions, accounts, anomalies, what changed, the most expensive resources, what looks unused, and alerts. A report opens as one page with its charts, which you can print or download. Its CSV file has what each service cost on each day, and whether that is billed or measured. A scheduled report goes to its channels as a short text with a link. One that is new, gets other times or is switched on again waits for its next time. The last 100 reports are kept.

## The page

**Arrange panels** on the overview chooses its panels, their order and their width; everyone who opens the project's costs sees the same. There are thirteen: this month, the accounts, cost a day, right now, services, regions, cost by account, running resources, what looks unused, anomalies, latest changes, analysis and alerts. Every chart can be read with the keyboard and shown as a table. The period you choose is remembered in your browser. When the settings were changed somewhere else since the page read them, on your phone for example, it says so instead of undoing that change.

**Breakdown** shows a period by service, region, account or tag next to the same number of days before it, each with its parts. **Anomalies** shows unusual costs and what looks suspicious, together or apart, and by itself what your alerts suppress. **Activity** shows what started, stopped and changed size, and what people and services did. Everything that happened has its time to the second: yours, and then UTC in brackets, as CloudTrail has it.

## Asking Bob

Bob's hat stands beside everything on the page: each alert, anomaly, event, resource, account, service, report and finding of the AI, and each panel. It opens his chat with that one thing named over the message box, and with a question in the box that you send or type over. He is told what the page knows about it, about its account and about the costs as a whole. On a computer the page makes room for his window, so you keep seeing what you asked about. Your messages are about it until you press ✕ beside its name, ask about something else or leave the page.

- **A question** is answered from what the page knows. In his chat Bob has no access to your accounts.
- **Something to do**, such as “look into this” or “close that port”, becomes a conversation in this project, and Bob's answer has a button that opens it. On a busy machine it can take a minute or two until the conversation is there; Bob's window counts the time. It is told what you and Bob said about the item before, so after his advice “yes, do it” is enough. It gets the keys from Secrets with which the page reads that account, for this conversation alone; they do not have to be attached to the project. A key of another project is left out, and the answer says which keys it has. The conversation looks first, changes only what you asked for, and has no auto respond, so its questions wait for you.
- **A step's button**, such as **Stop it**, opens such a conversation at once, with what has to be found out first. That needs no decision model. What you had typed in the box stays there.
- **What the alert should do**, such as “only from 5 dollars” or “not for the CI runners”, opens the alert behind it with your words filled in, for you to check and save.

Bob's decision model tells these apart. When it is less than 60% sure, or there is none, Bob only answers. A role of a machine or a profile on it has no key in Secrets: the conversation is told how the page gets in, which works on the machine that reads the costs. Someone who may only see the costs can ask, and gets no keys and nothing to change.

## The AI

The AI is the background agent of [Settings → System AI](system-ai.md). It gets the collected numbers as text. It has no tools and no access to your accounts, and what it answers is checked before it is used.

It analyses the costs every day at 08:00 and when something unusual starts, at most once an hour for the latter. It says what the money goes to, what changed and why, explains each unusual cost and each suspicion, and suggests what would save money. Tell it in the settings what to pay attention to; the pencil beside something it said leads there. Ask it a question in the **Analysis** panel, or switch it off: everything else keeps working.

## What reading costs

Reading OpenAI is free. This is for each AWS account:

- **What runs, who did what, GuardDuty's findings and the price list** are free, however often they are read.
- **What is used** costs $0.01 for every 1,000 metrics that CloudWatch is asked for. An account with 40 of them costs about $3.50 a month at the default 5 minutes, and five times that at 1 minute. In an account with hundreds of tables or load balancers use is measured less often, so that this stays under about $11. The use of the databases, asked for once an hour, adds a few cents for each of them.
- **Monitors** ask CloudWatch at the same price. The free space and the CPU of ten databases are 20 metrics, or about $1.75 a month. Where there are hundreds they are asked for less often, so that this stays under about $9. What AWS's lists tell, such as how a cluster, its nodes or a service stands, is free.
- **Tell me within seconds** costs about $1 to $2 a month, for asking the queues and for the files of its trail. If the account has a trail already that records only a part, AWS also charges $2 for every 100,000 events that both trails record.
- **The bill** costs $0.01 for each request to Cost Explorer. Every 8 hours that is about 13 requests a day, or $4 a month. Each extra tag adds a request to every reading of it, and an organization with several accounts adds two.

The page's settings show what reading has cost this month.

## Several machines

One machine reads a project's costs and is their host: a server that is always on, or the EC2 instance whose role may read the account. **Host** at the top of the page and in its settings says which one, and lists the machines that share the project. **Settings → Control panel** names the host of every project. On all of these machines the page shows the same and changes the same, because it asks the host.

From your own machines (twins) you can do everything there. From the other machines of a cluster, everybody who has the project can set the costs up on the host and change them, with access keys that are meant for the project. An admin key of OpenAI that is pasted there goes to Secrets of the host, for this project. A host that has **Let other people's machines create, change and run automations here** off in **Settings → Node** only lets them look, and the page's settings say so. They see the costs, but not the credentials, where alerts and reports go, or what the AI was told to pay attention to.

A machine can have the project without a line to its host, when each of them shares it through another cluster. The machine that both share it with then passes on what the page asks, so it has to be on for that.

To move the costs, choose the other machine under **Host** and press **Move to** it. The accounts with their settings, the budget, the alerts, the planned reports and the panels go along. Keys, profiles and roles belong to a machine, so you choose again what each account gets in with, unless the other machine has the same. What was read and told until then is forgotten, with the reports that were made, and the other machine reads the accounts anew. What was made in AWS to be told within seconds is made anew too, and the first machine deletes its own, also when its key was deleted, if it can use the new one. An ntfy server or a Telegram group that the other machine does not have is left out, and a kill switch is off when the other machine does not have what it gets in with. The page tells you to choose again.

Both machines need a version of Joint Bob that has the Control panel. The host decides who may change something, so a host with an older version keeps to that version's rules until it is updated. Settings and history stay on the host. Bills are kept for about two years, readings for 120 days (one an hour after two days), alerts, unusual spending, suspicions and reports for 400 days, and changes, activity and analyses for 120 days. **Stop and forget everything read** removes all of it, and what was made in AWS to be told within seconds. **Follow these costs** only pauses the reading.

## Limits

- The list of what runs has EC2 instances, EBS volumes, public IPv4 addresses, NAT gateways, VPC endpoints, load balancers, RDS databases, ElastiCache, OpenSearch, Redshift, EKS, Fargate, SageMaker and Lightsail machines. Lightsail's databases, containers, disks and snapshots are not in it.
- Usage is measured for Bedrock tokens, Bedrock AgentCore, Lambda, NAT gateway traffic, load balancer capacity, DynamoDB requests, log ingestion, API Gateway, Aurora Serverless and CloudFront. All other services count at their usual billed day where the bill is read, and are left out where it is not. So without the bill the costs are lower than what AWS will charge.
- Prices without the bill are AWS's public ones for on-demand use. Savings plans, reservations, free tiers and discounts of your own are not in them. A Bedrock model that is not on AWS's price list is left out.
- What runs can only be listed in the account the credentials belong to. On an organization's bill the other accounts count at their usual billed day; to follow them live, add each of them with a role.
- A usual billed day is the middle one of the last seven complete days, so one expensive day does not change it. When two days in a row are both well above or below the week before them, the last one counts instead. What begins or ends there therefore shows after two complete days on the bill.
- Of OpenAI, only the organization's bill, the use of its text and embedding models by the minute, its keys and its audit log are read. What else is used, such as images, speech or web searches, counts at its usual billed day until the bill has it.
- With a tag, usage counts as the project's usual share of the account's usage, and AWS Cost Anomaly Detection is left out because it looks at the whole account.
- With the bill, the first check goes back four months. The cost right now is compared with your own history after two days, and until then with a usual billed day where there is a bill. A day has busy hours, so up to twice its average hour is usual.
- AWS GovCloud and the China regions are not supported.

## For developers

`src/aws-costs/` reads the accounts, stores and computes; it knows nothing about the web server. AWS is read by `check.ts` and what it calls, and OpenAI by `openai.ts`, with `openai-watch.ts` for what looks suspicious there; both fill the same tables, so everything after that does not ask whose costs they are. What a kill switch does in each service is in `kill.ts`, and `src/server/aws-cost-kill.ts` uses it for the person who asked. There `calculated.ts` adds up what was spent, and `ended.ts` finds what had ended before the first scan. `src/server/aws-cost*.ts` has the schedule, access, alerts, AI, reports and other machines. `public/app/aws-cost*.js` is the page. Reports and pages draw their charts with the same `public/app/aws-cost-charts.js`. Requests to AWS are signed by hand (`src/s3-client.ts`), so there is no AWS SDK.

Another service to follow needs what `openai.ts` answers, its name in `config.ts`, and an entry in the tables of `public/app/aws-costs-access.js`, `aws-costs-accounts.js` and `aws-costs-kill.js`.

A new kind of resource is one more collector in `src/aws-costs/inventory.ts`, with the usage types it accounts for on the bill and the permissions it needs. A service measured by its use is one more driver in `src/aws-costs/usage.ts`. What looks suspicious starts in `src/aws-costs/watch.ts`; a rare thing worth a word is one more line in `src/aws-costs/deeds.ts`.

A new type to watch is one more entry in `public/app/aws-costs-monitors.js`, which the page and the server share: what counts as a problem, in words, and the metrics of CloudWatch that tell it. What only AWS's lists tell is read in `src/aws-costs/standing.ts`. `src/aws-costs/health.ts` judges both, and says nothing before it has lasted long enough. What a group may cost by its limits, and which part of the costs is within that, is in `src/aws-costs/scaling.ts`; whatever looks for something unusual leaves that part out.

`public/app/aws-costs-bob.js` says for each kind of item what Bob is told about it and which alert is behind it. It hands that to `public/app/bob-subject.js`, which any page can use to have Bob asked about one thing. `src/server/bob-about.ts` finds out what the person wants with it. What to do about each kind of thing, with the steps and what Bob is told for each, is in `public/app/aws-costs-advice.js`, for the page and for the messages. What an alert can leave out with one press is in `public/app/aws-costs-quiet.js`; what it suppresses is sorted out once, by `sift` in `src/aws-costs/rules.ts`, for the page, the AI and the reports. The box of the pencil is `public/app/aws-costs-tune.js`, and `src/server/aws-cost-try.ts` tries what is said there with the rules themselves (`src/aws-costs/rules.ts`), so a try and an alert cannot disagree.

`src/server/aws-cost-watch.ts` decides when the event history is read, waits at the queues, and has every event judged and told as soon as it comes. `src/aws-costs/instant.ts` makes, tries and removes what that needs in AWS. A check does not read the event history where the watch does, because CloudTrail answers only twice a second in a region.

`test/fake-aws.ts` stands in for AWS in the tests, with `test/fake-aws-events.ts` for queues, rules, trails and buckets and `test/fake-iam.ts` for users. `test/fake-openai.ts` stands in for OpenAI, which the server finds through `JOINT_BOB_OPENAI_API`. Never try a kill switch on an account that somebody uses.

```bash
npm run test:file -- test/aws-costs-*.test.ts
npm run test:file -- test/ui/ui-aws-costs*.test.ts
```
