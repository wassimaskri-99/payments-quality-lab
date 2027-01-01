# ADR 0019 — A demonstration on AWS for less than 100 dollars: CloudFront, one EC2, RDS

Status: accepted (2027-01-01), **never created yet**: written and tested without an AWS account. How to use it: [aws.md](../aws.md).

**Context.** The environments of [ADR 0005](0005-three-environments.md) live for the time of a GitHub run. A recruiter needs an address that
answers. The account is new, on the Free plan, in Stockholm (`eu-north-1`), with 100 dollars of credits. It **closes** when they are spent,
or after six months, on 2027-06-22 ([AWS](https://aws.amazon.com/free/terms)). So the cost is the first constraint, then security, then the
number of things to operate. Mangopay stays simulated.

**Decision.**

```mermaid
flowchart LR
  person([Browser]) -->|HTTPS| cf["CloudFront<br/>xxxx.cloudfront.net"]
  cf -->|"pages (OAC)"| s3[("S3, private<br/>Angular")]
  cf -->|"/api/* without /api<br/>/secure-mode/*<br/>VPC origin, port 8080"| gw
  subgraph vpc["VPC, no door open to the Internet"]
    subgraph ec2["EC2 t3.small, docker compose"]
      gw[gateway] --> api[payments-api]
      gw -->|payment page| mock["Mangopay simulator"]
      api --> mock --> prism[Prism]
      api --> rp[Redpanda] --> worker[ledger-worker]
    end
    rds[("RDS PostgreSQL 18<br/>private subnets")]
    api -->|TLS| rds
    worker -->|TLS| rds
  end
  mock -.->|notification, by the public address| cf
  gh["GitHub Actions<br/>OIDC, no key"] -->|images| ecr[ECR]
  gh -->|one SSM document| ec2
  ecr --> ec2
  ssm["Parameter Store<br/>secrets"] --> ec2
  clock["EventBridge Scheduler<br/>8:00 - 20:00, Tunis"] --> ec2
  clock --> rds
```

- **CloudFormation**, `infra/aws/template.yml`: nothing to install, runs from CloudShell, checked here by `cfn-lint`. The budgets are a second
  stack, in `us-east-1`: CloudFormation has none in Stockholm.
- **CloudFront** gives HTTPS and an address without a domain. Two functions: one takes `/api` away, one gives `index.html` to the addresses of
  Angular. No "custom error response": it would also replace the 403 and 404 of the API. API: no cache, every header, cookie and query
  sent. Security headers on every answer. Each content policy is written once: the one of the pages in `index.html`
  ([ADR 0016](0016-rate-limits-and-headers.md)), those of the API and of the payment page by themselves. CloudFront only adds
  `frame-ancestors 'none'` to the pages, which a `<meta>` cannot say, and never replaces what the origin sends.
- **One port.** AWS answers 409 to a second VPC origin for the same instance (seen in
  [these tests against AWS](https://github.com/ministackorg/ministack/pull/2324); its documentation does not say it). The payment page and the API
  are therefore behind `infra/aws/gateway.mjs`: 40 lines of Node, rather than one more image to approve and follow.
- **Simulator**: `mocks/mangopay`, not Prism alone, which has neither payment page nor memory. It now has a public address, and a state
  file: stopped every night, it would forget the payments, and a refund of the day after would fail.
- **Network.** The instance has a public address to go out (a NAT gateway costs more than 30 dollars a month), and **no rule lets anybody in by it**.
  The only door is for the security group that AWS makes for the VPC origins of this account. The managed list of addresses of CloudFront
  would be simpler, but with a public address it would let in the distributions of everybody. That group only exists after the VPC
  origin: `create.sh` makes two passes. AWS documents a private subnet; an instance in a public one
  [works too](https://repost.aws/questions/QU-_-44OsPRYmHT8VVtemoEw/cloudfront-504-gateway-timeout-for-ec2-vpc-origin-ipv6-private-ipv4), there with IPv6 only.
  No SSH: Systems Manager only.
- **RDS** `db.t4g.micro`, PostgreSQL 18, one zone, encrypted. TLS with the name of the server checked: the driver reads `PGSSLMODE` and
  `NODE_EXTRA_CA_CERTS`, no line of the services changes. `infra/postgres/init` cannot run there, since `postgres` is not a superuser:
  `CREATE DATABASE ... OWNER` ([PostgreSQL 16](https://www.postgresql.org/message-id/18411-fdfca450bc4e7dd8%40postgresql.org)) and
  `ALTER SYSTEM` are refused. `infra/aws/host/init-rds.mjs` gives the same rights, proved by `tests/persistence/rds-roles.spec.ts`. The
  migrations run unchanged.
- **Backups: 1 day, not 7.** The Free plan refuses more, with `FreeTierRestrictionError`. AWS does not document it; several projects met it
  in 2026 ([one](https://github.com/Ovi-codes/3T/pull/108), [two](https://github.com/Rabaed/rabaedV2.0/pull/14)). A parameter brings 7 back on a
  paid plan. Backup and maintenance are at 13:00 and 14:00 in Tunis: a stopped database has none.
- **Secrets** in Parameter Store (`SecureString`, free), made on the instance at the first deployment. One exception: the password of the
  administrator of RDS must exist before RDS. `create.sh` makes it, and the template only holds its name.
- **Deployment**: workflow `aws.yml`, by hand. GitHub proves who it is (OIDC). The role is for the environment `aws` of this repository, and can
  run one document on one instance, with a commit as its only parameter. The role accepts both identities of the repository: those created since
  2026-07-15 have [numbers in it](https://github.blog/changelog/2026-04-23-immutable-subject-claims-for-github-actions-oidc-tokens/).
- **Order of a deployment**: images and pages built, then the front-end, because a page older than the API has no words for a new alert
  ([ADR 0018](0018-metrics-and-slo.md)); then, on the instance, the worker stopped, the migrations, the new services, because a worker of before
  sends each event to the DLQ once the ledger is in double entry ([ADR 0017](0017-double-entry-ledger.md)). Its events wait in Kafka. If the migrations
  fail, it starts again and the API of before has never stopped; the new pages stay, since the contract only grows.
- **Limits of production** (30 creations, 20 passwords, 600 notifications a minute): the address is public. No `METRICS_PORT`: no Prometheus reads it, and
  it would make the dashboard read every pay-in each minute.
- **Hours**: 8:00 to 20:00, Monday to Friday; the stop is every day. A stopped RDS starts again by itself
  [after 7 days](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/USER_StopInstance.html): it is stopped the same evening.

## Memory of the instance (2 GB, about 1.9 seen by Linux)

| | Measured here | Limit |
| --- | --- | --- |
| payments-api | 83 MB, 160 at most while it hashes passwords | 320 |
| ledger-worker | 62 | 160 |
| gateway | 49, 54 at most | 96 |
| Mangopay simulator | 44, 71 at most | 128 |
| Prism | 160, 162 at most | 224 |
| Redpanda | **not measured** (no Docker here): `--memory 512M`, plus what is outside of it | 704 |
| Linux, Docker, agent of Systems Manager | **estimated** | about 350 |

Expected: about 1.4 GB. The limits add up to 1.6 GB, more than what is left if all were reached at once: 2 GB of swap are there for that. If
Redpanda does not hold, `t3.medium` is not in the Free plan: the way out is to run without Kafka (`KAFKA_BROKERS` empty).

## Cost

Dollars, without tax. Hours: 12 a day, from Monday to Friday.

| | Price | Month (22 days, 264 h) | 2027-01-01 to 06-22 (122 days, 1464 h, 5.65 months) |
| --- | --- | --- | --- |
| EC2 t3.small | [0.0216 /h](https://www.doit.com/compute/spot/eu-north-1/t3.small) | 5.70 | 31.62 |
| Public IPv4 address | [0.005 /h](https://aws.amazon.com/blogs/aws/new-aws-public-ipv4-address-charge-public-ip-insights), released at the stop | 1.32 | 7.32 |
| RDS db.t4g.micro | 0.018 /h, the highest read; [0.016](https://sparecores.com/database/aws/db.t4g.micro) elsewhere | 4.75 | 26.35 |
| Storage of RDS | 20 GB (minimum) × 0.12 | 2.40 | 13.56 |
| Disk of the instance | 12 GB × [0.0928](https://geertvandeweyer.github.io/aws/cost-and-infrastructure/) | 1.11 | 6.29 |
| Images | about 1 GB × [0.10](https://aws.amazon.com/ecr/pricing) | 0.10 | 0.57 |
| CloudFront, S3, Scheduler, Parameter Store, Systems Manager, IAM, budgets | in what is always free, or some cents | 0 | 0 |
| **Total** | 0.0446 /h + 3.61 /month | **15.39** | **85.71** |

**14 dollars are left**, or 320 hours outside of the schedule. It is enough, not comfortable. In this order if the alerts come: stop at 18:00
(−10.9 dollars), finish the five activities that AWS pays [20 dollars each](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans-activities.html),
delete and create again when needed. Never stopped, it would cost about 1.19 a day: 84 days. Always stopped, it still costs 3.61 a month.

The prices of the instance, its disk and the database come from sites that copy those of AWS, not from AWS: its pages load them by script, and
its price files cannot be reached from here. The price of the storage of RDS was read by the owner. To check: AWS Pricing Calculator.

**Free plan.** Each service used is in the [list of AWS](https://docs.aws.amazon.com/accounts/latest/reference/supported-services-sign-up-new.md), or allowed
by [its policy](https://docs.aws.amazon.com/accounts/latest/reference/scps-and-rcps-for-projects.md) (`scheduler:*`); these two pages describe the
new way to sign up, and we suppose the same for an account opened the other way. `t3.small` is
[eligible](https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/ec2-free-tier-usage.html), and so is
[db.t4g.micro](https://aws.amazon.com/rds/free). Joining AWS Organizations, Control Tower or the Partner Network
[moves the account to the paid plan](https://docs.aws.amazon.com/awsaccountbilling/latest/aboutv2/free-tier-plans.html), with no way back;
Savings Plans, reserved instances and most of Marketplace need it. None is used.

**Alternatives rejected.** Terraform: a tool and a state to keep. ECS Fargate, or a load balancer: about 15 dollars a month for the
balancer alone. PostgreSQL on the instance: 40 dollars less until June, but neither backup to a point in time nor what a reader expects to see. `t4g.small`:
6 dollars less, but every image must be built for ARM. IPv6 only, to save the public address: GitHub, where compose comes from, has none.
Secrets Manager: 0.40 dollar a month for each secret. Point-in-time copies on S3: see [ADR 0011](0011-production-backups.md), still not done.

**What is lost, and what production would do.** One instance, one zone: a deployment stops the API for some seconds, a failure stops everything.
Production: two zones at least, a load balancer, containers on ECS or EKS, RDS Multi-AZ, a managed Kafka (the one here writes without `fsync`), 35
days of backups in another account, WAF, logs and metrics kept, alarms, a domain, one account for each environment. Here the logs stay on the
instance (30 MB for each service) and nobody is warned of an outage, only of the cost. The CPU credits of RDS cannot be bounded: a long
load would cost [0.075 dollar for each vCPU-hour](https://aws.amazon.com/rds/postgresql/pricing).

**Consequences.** A second way to start the services to keep true: `infra/aws/compose.yml`, compared with `docker-compose.yml` by
`tests/unit/aws`. The limits for each address ([ADR 0016](0016-rate-limits-and-headers.md)) need `TRUSTED_PROXIES`, set to the network of the containers: the address of
the caller is the last one of `X-Forwarded-For`, which the gateway leaves as it is (`tests/unit/aws/caller-address.spec.ts`), [added by CloudFront](https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/RequestAndResponseBehaviorCustomOrigin.html).
Anybody can sign up on the demonstration: no real personal data must be typed there.
