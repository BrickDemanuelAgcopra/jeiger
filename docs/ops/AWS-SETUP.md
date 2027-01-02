# AWS setup for the single-host production (ADR-178, TASK-235)

The owner's console steps, in order. Every step is a **write in the owner's AWS account**; Claude drafts and
verifies, the owner clicks. Nothing here needs a secret pasted into chat: the one access key (step 4) goes
straight into `configure-offsite.sh`'s hidden prompt on the server.

## Two accounts, two regions

The organization `o-hmll8oe1zo` has a **management account** and a **workload account**. The workload
account carries two AWS-generated service control policies attached to the organization root:
`AdvancedModeRegionRestrictionSecurityControlPolicy` (`p-cflc734f`) allows it to build anything **only in
US East (Ohio) `us-east-2`** (in `us-east-1` only global services such as IAM and Route 53, nothing in other
regions), and `ManagedAccountSecurityControlPolicy` (`p-bv4hdbph`) protects roles under `managed/`. They are
left as they are (ADR-178 §1).

| Account                                          | Holds                                                                                                        | Region                                |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ | ------------------------------------- |
| **Management** `960683359172` (`brick-admin`)    | budgets, the off-site backup bucket and its IAM user, the Route 53 health check and its alarm, Savings Plans | **US East (N. Virginia) `us-east-1`** |
| **Workload** `176202287034` "Curiosity Unlocked" | the instance, its role, security group, Elastic IP, snapshots, the recovery alarm; SES already lives here    | **US East (Ohio) `us-east-2`**        |

Check the account name and the region selector at the top right of every console page before you click
Create. Each step below names both.

**Billing starts at step 7.** Steps 0–6 cost nothing (or cents); launch the instance when TASK-235's overlay
is committed, or earlier to rehearse (~$6–7 a day on demand for `r7i.xlarge`).

## 0. Reach the workload account — done 2026-11-11

Neither the switch-role default `OrganizationAccountAccessRole` nor the Identity Center portal (Builder ID
with no account assignments) reached `176202287034`, and its root email is the management account's. So the
management account created an admin role inside it with a service-managed StackSet:

- StackSet `jeiger-member-admin-role` (management account, `us-east-1` console), template
  `infra/aws/jeiger-member-admin-role.yaml`, targets OU `r-eehy` with the **Intersection** filter
  `176202287034`, region **`us-east-2`** (its `us-east-1` instance failed on `p-cflc734f`; delete that row:
  Actions → Delete stacks from StackSet → same OU/account, region `us-east-1`, **Retain stacks off**).
  <https://us-east-1.console.aws.amazon.com/cloudformation/home?region=us-east-1#/stacksets>
- Switch in, as `brick-admin`:
  <https://signin.aws.amazon.com/switchrole?roleName=JeigerOrgAdmin&account=176202287034>
  (display name `jeiger-prod`). The top right shows `JeigerOrgAdmin @ 176202287034`; account menu →
  **Switch back** returns to the management account.

## 1. Account safety (10 min) — management account

1. MFA on the root user and on `brick-admin`:
   <https://us-east-1.console.aws.amazon.com/iam/home#/security_credentials>
2. Budget: "My Monthly Cost Budget", $300 a month, exists (2026-11-11). Budgets in the management account
   see every account's spend. Check it has two alerts emailed to you — actual 80% and forecasted 100%:
   <https://us-east-1.console.aws.amazon.com/billing/home#/budgets>
3. CloudTrail: the default **Event history** exists in every account and region (90 days, free); there is
   nothing to create.

## 2. vCPU quota — workload account, Ohio — requested 2026-11-11

"Running On-Demand Standard (A, C, D, H, I, M, R, T, Z) instances" was **8 vCPU** (enough for one
`r7i.2xlarge` or `r7i.xlarge`, not for a second instance during a restore); an increase to **16** is requested. Status:
<https://us-east-2.console.aws.amazon.com/servicequotas/home/services/ec2/quotas/L-1216C47A?region=us-east-2>

## 3. Off-site backup bucket — management account, N. Virginia (5 min)

A bucket `jeiger-prod-offsite-ohio` was created in Ohio before the host moved there; a backup in the host's
own region and account protects against less. **Delete it** (it is empty): select it → **Delete**:
<https://us-east-2.console.aws.amazon.com/s3/buckets?region=us-east-2>

Then create the replacement — **region US East (N. Virginia) `us-east-1`**, management account:
<https://us-east-1.console.aws.amazon.com/s3/bucket/create?region=us-east-1>

- Name: `jeiger-prod-offsite-virginia` (globally unique; if taken, add a suffix and tell Claude the name)
- Object Ownership: ACLs disabled
- Block **all** public access: on
- Bucket Versioning: **Enable** (MinIO replication refuses a target without it)
- Default encryption: SSE-S3; Object Lock: off
- After creating: Management → Create lifecycle rule → "Permanently delete noncurrent versions" after
  **30 days** (retention lives on the remote, ADR-178 §3).

## 4. The backup-only IAM user — management account (5 min)

1. Policy `jeiger-offsite-writer` exists; point it at the new bucket. IAM → Policies →
   `jeiger-offsite-writer` → **Edit** → JSON → replace with this → Next → **Save changes**:
   <https://us-east-1.console.aws.amazon.com/iam/home#/policies>

   ```json
   {
     "Version": "2012-10-17",
     "Statement": [
       {
         "Sid": "Bucket",
         "Effect": "Allow",
         "Action": [
           "s3:ListBucket",
           "s3:ListBucketVersions",
           "s3:GetBucketLocation",
           "s3:GetBucketVersioning",
           "s3:PutBucketVersioning"
         ],
         "Resource": "arn:aws:s3:::jeiger-prod-offsite-virginia"
       },
       {
         "Sid": "Objects",
         "Effect": "Allow",
         "Action": [
           "s3:GetObject",
           "s3:GetObjectVersion",
           "s3:PutObject",
           "s3:DeleteObject",
           "s3:GetObjectTagging",
           "s3:PutObjectTagging"
         ],
         "Resource": "arn:aws:s3:::jeiger-prod-offsite-virginia/*"
       }
     ]
   }
   ```

   No `s3:DeleteObjectVersion`: a stolen key can hide a version but never erase one.

2. User `jeiger-offsite` exists, with no console access and `jeiger-offsite-writer` attached.
3. **Do not create its access key yet.** Create it in step 11, at the moment `configure-offsite.sh` asks for it,
   so it is never stored anywhere else.

## 5. Instance role for Session Manager — workload account (3 min)

Create role → AWS service → **EC2** → attach **`AmazonSSMManagedInstanceCore`** and
**`CloudWatchAgentServerPolicy`** → name `jeiger-prod-host`:
<https://us-east-1.console.aws.amazon.com/iam/home#/roles/create> (IAM is global; the region SCP allows it)

## 6. Security group — workload account, Ohio (3 min)

Create security group `jeiger-prod-host`, default VPC:
<https://us-east-2.console.aws.amazon.com/ec2/home?region=us-east-2#CreateSecurityGroup:>

| Inbound | Port | Source          | Why                                    |
| ------- | ---- | --------------- | -------------------------------------- |
| HTTP    | 80   | 0.0.0.0/0, ::/0 | ingress (redirects to 443)             |
| HTTPS   | 443  | 0.0.0.0/0, ::/0 | the site, API, game WebSockets         |
| TCP     | 6443 | 0.0.0.0/0       | `deploy.yml`'s OIDC login (ADR-046 §3) |

**No port 22** (ADR-178 §5, q1346): shell access is Session Manager. Outbound: leave "all traffic".

## 7. Launch the instance — workload account, Ohio (10 min) — billing starts

<https://us-east-2.console.aws.amazon.com/ec2/home?region=us-east-2#LaunchInstances:>

- Name: `jeiger-prod-1`
- AMI: **Ubuntu Server 24.04 LTS (HVM), SSD Volume Type**, 64-bit **(x86)**
- Instance type: **`r7i.xlarge`** (development phase, ADR-178 §1; later `r7i.2xlarge` by stop → change type → start)
- Key pair: **Proceed without a key pair** (Session Manager; if q1346 keeps SSH, create an ed25519 pair here)
- Network: default VPC, subnet **`us-east-2a`** (if the launch says `r7i.xlarge` is not offered there, pick
  `us-east-2b`), auto-assign public IP **enable** (Session Manager needs outbound internet until step 8's
  Elastic IP replaces it), select existing security group `jeiger-prod-host`
- Storage: root **40 GiB gp3**, encrypted; **Add new volume** → `/dev/sdb`, **200 GiB gp3**, 3000 IOPS,
  125 MB/s, encrypted, **Delete on termination: off**
- Advanced details:
  - IAM instance profile: `jeiger-prod-host`
  - Termination protection: **Enable**
  - Metadata version: **V2 only (token required)**; Metadata response hop limit: **2**
- Tags: `backup` = `jeiger-prod` (step 9 targets it)
- Launch.

## 8. Elastic IP — workload account, Ohio (2 min)

Allocate, then Actions → Associate → instance `jeiger-prod-1`:
<https://us-east-2.console.aws.amazon.com/ec2/home?region=us-east-2#Addresses:>

Send Claude the **Elastic IP** and the **instance ID** (neither is a secret).

## 9. Hourly snapshots — workload account, Ohio (5 min)

EC2 → Elastic Block Store → **Lifecycle Manager** → Create lifecycle policy → EBS snapshot policy:
<https://us-east-2.console.aws.amazon.com/ec2/home?region=us-east-2#Lifecycle:> (if the link lands
elsewhere, follow the menu path above)

- Target: instances tagged `backup=jeiger-prod` (all their volumes)
- Schedule 1: every **1 hour**, retain **48**
- Schedule 2: every **24 hours** at 18:00 UTC, retain **7**
- Since 2027-01-02 (owner, while in development): one schedule `weekly`, **Saturday** 18:00 UTC, retain **1**
- Policy state: enabled

## 10. Alerts that do not live on the host (15 min)

Two topics, because each alarm must notify a topic in its own account and region:

1. **Workload account, Ohio:** SNS topic `jeiger-prod-alerts` with an **Email** subscription to you; confirm
   the email AWS sends:
   <https://us-east-2.console.aws.amazon.com/sns/v3/home?region=us-east-2#/create-topic>
2. **Workload account, Ohio:** auto-recovery alarm. EC2 → select `jeiger-prod-1` → Actions → Monitor and
   troubleshoot → **Manage CloudWatch alarms** → Create; metric **Status check failed: system**, ≥ 1 for
   2 consecutive 1-minute periods, action **Recover**, plus a notification to `jeiger-prod-alerts`:
   <https://us-east-2.console.aws.amazon.com/ec2/home?region=us-east-2#Instances:>
3. **Management account, N. Virginia:** SNS topic `jeiger-prod-health` with the same email subscription
   (Route 53 health-check metrics exist only in `us-east-1`, where the workload account may not create
   alarms):
   <https://us-east-1.console.aws.amazon.com/sns/v3/home?region=us-east-1#/create-topic>
4. **Management account:** Route 53 health check — HTTPS, domain `api.jeiger.com`, port 443, path
   `/api/v1/health/ready`, request interval 30 s, failure threshold 3; "Create alarm" → `jeiger-prod-health`.
   This works **today** against Contabo too, and follows the DNS to AWS at the cut:
   <https://us-east-1.console.aws.amazon.com/route53/healthchecks/home#/create>
   **Done 2026-11-11/12** (steps 9 and 10, by Claude through the owner's browser):

| Account, region     | Resource                                                                                                                         |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| workload, Ohio      | DLM `policy-06b6aa0e6074320a3` — weekly Saturday 18:00 UTC ×1 (hourly ×48 + daily ×7 until 2027-01-01), tag `backup=jeiger-prod` |
| workload, Ohio      | SNS `jeiger-prod-alerts` — two email subscriptions, confirmed                                                                    |
| workload, Ohio      | alarm `jeiger-prod-1-system-check-recover` — `StatusCheckFailed_System` ≥ 1 for 2 × 1 min → Recover + `jeiger-prod-alerts`       |
| management, N. Va.  | SNS `jeiger-prod-health` — the same two email subscriptions                                                                      |
| management (global) | Route 53 health check `jeiger-api-ready` (`d1a1cdc7-dc80-5102-0985-1f7b1533e0cb`) — HTTPS, 30 s, threshold 3, SNI on             |
| management, N. Va.  | alarm `jeiger-api-ready-down` — `HealthCheckStatus` Minimum < 1 for 1 × 1 min → `jeiger-prod-health` on ALARM **and** on OK      |

5. Telegram, and a dead-man's switch: SNS cannot post to Telegram by itself, so the stack
   `jeiger-alert-relay` (`infra/aws/jeiger-alert-relay.yaml`) adds one Lambda. Email covers the gap until it
   exists.
   1. **Workload account, Ohio:** CloudFormation → Create stack → With new resources → Upload a template file
      → `infra/aws/jeiger-alert-relay.yaml` → stack name `jeiger-alert-relay`. Parameters: `TelegramBotToken`
      = the @jeiger_bot_for_alerts token; `WatchdogPath` = 48 random hex characters (on the host:
      `openssl rand -hex 24`; keep it for step 11.5 only); leave the rest. Acknowledge IAM → Submit:
      <https://us-east-2.console.aws.amazon.com/cloudformation/home?region=us-east-2#/stacks/create>
      It subscribes the Lambda to `jeiger-prod-alerts` itself.
   2. **Management account, N. Virginia, CloudShell** (the console refuses a Lambda in another account, and
      the workload account cannot subscribe itself: the region SCP denies it SNS in `us-east-1`):
      `aws sns subscribe --region us-east-1 --topic-arn arn:aws:sns:us-east-1:960683359172:jeiger-prod-health
--protocol lambda --notification-endpoint <FunctionArn>`. SNS holds it PendingConfirmation until the
      relay opens the confirmation link, which it does by itself (it posts "Relay subscribed to …" to the
      group). Check with `aws sns list-subscriptions-by-topic`: the Lambda row shows an ARN, not
      `PendingConfirmation`. **Done 2026-11-12** after the instance-stop test showed the Route 53 alarm
      reaching nobody; the topic's two **email** subscriptions were also still pending (confirm the AWS emails).
   3. Test: SNS → `jeiger-prod-alerts` → Publish message → any text. It arrives by email and in the Telegram
      group.
   4. Alarm `jeiger-prod-watchdog-silent` comes with the stack, its actions **off** until the host sends a
      heartbeat (step 11.5).

## 11. Connect, and hand over to TASK-235

1. On your PC: install the AWS CLI v2 and the Session Manager plugin:
   <https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html> ·
   <https://docs.aws.amazon.com/systems-manager/latest/userguide/install-plugin-windows.html>
2. From PowerShell, with a profile that assumes `JeigerOrgAdmin`:
   `aws ssm start-session --target <instance-id> --region us-east-2`.
   Or with no install: workload account → EC2 → instance → **Connect** → Session Manager tab.
3. From there the bootstrap runs from the repo (`infra/k8s/bootstrap/README.md`, single-server mode added by
   TASK-235); Claude writes each block, you run it, Claude verifies read-only.
4. When `configure-offsite.sh prod` asks for keys: **management account** → IAM → Users → `jeiger-offsite` →
   Security credentials → **Create access key** (use case "Application running outside AWS") → paste into
   the hidden prompt → close the page. Endpoint: `https://s3.us-east-1.amazonaws.com`.
5. The Watchdog heartbeat: seal `watchdog-url` = the relay stack's `FunctionUrl` output followed by the
   `WatchdogPath` (`infra/observability/docs/ALERTS.md`), install observability, and once
   `02-verify.sh prod` is green update the stack with `WatchdogAlarmActions` = `true`. From then on, a
   stopped host is an email and a Telegram message within ~10 minutes, and the Route 53 check within ~2.

## 12. After two to four stable weeks

Buy a **1-year, no-upfront Compute Savings Plan** in the management account (it applies across the
organization). The commitment is in discounted dollars per hour, so take the figure the recommendation page
computes from your usage rather than the on-demand rate:
<https://us-east-1.console.aws.amazon.com/costmanagement/home#/savings-plans/recommendations>

Price check before committing: <https://calculator.aws/>
