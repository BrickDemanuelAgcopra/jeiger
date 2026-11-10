# AWS setup for the single-host production (ADR-178, TASK-235)

The owner's console steps, in order. Every step is a **write in the owner's AWS account**; Claude drafts and
verifies, the owner clicks. Nothing here needs a secret pasted into chat: the one access key (step 4) goes
straight into `configure-offsite.sh`'s hidden prompt on the server.

Region for everything except where stated: **Asia Pacific (Tokyo) `ap-northeast-1`** — check the region
selector at the top right of every console page.

**Billing starts at step 7.** Steps 1–6 cost nothing (or cents), so they can be done today; launch the
instance when TASK-235's overlay is committed, or earlier to rehearse (~$15 a day on demand).

## 1. Account safety (10 min)

1. MFA on the root user and on your admin user:
   <https://us-east-1.console.aws.amazon.com/iam/home#/security_credentials>
2. Budget alerts at **$500** and **$700** a month, emailed to you. Budgets → Create budget → Cost budget,
   monthly; add two alert thresholds (actual 100% of 500, forecasted 100% of 700):
   <https://us-east-1.console.aws.amazon.com/billing/home#/budgets>
3. CloudTrail: confirm the default **Event history** exists (it is on for every account, 90 days, free):
   <https://ap-northeast-1.console.aws.amazon.com/cloudtrailv2/home?region=ap-northeast-1#/events>

## 2. Check the vCPU quota (2 min)

r7i.2xlarge needs **8 vCPU** of "Running On-Demand Standard (A, C, D, H, I, M, R, T, Z) instances". A young
account can have less. Open the quota, and if the applied value is below 16, **Request increase** to 16
(approval can take hours to a day — do this first):
<https://ap-northeast-1.console.aws.amazon.com/servicequotas/home/services/ec2/quotas/L-1216C47A>

## 3. Off-site backup bucket in Osaka (5 min)

Create bucket — **region Asia Pacific (Osaka) `ap-northeast-3`**:
<https://ap-northeast-3.console.aws.amazon.com/s3/bucket/create?region=ap-northeast-3>

- Name: `jeiger-prod-offsite-osaka` (globally unique; if taken, add a suffix and tell Claude the name)
- Block **all** public access: on
- Bucket Versioning: **Enable** (MinIO replication refuses a target without it)
- Default encryption: SSE-S3
- After creating: Management → Create lifecycle rule → "Permanently delete noncurrent versions" after
  **30 days** (retention lives on the remote, ADR-178 §3).

## 4. A backup-only IAM user (5 min)

1. Create a policy — JSON tab, paste, name it `jeiger-offsite-writer`:
   <https://us-east-1.console.aws.amazon.com/iam/home#/policies/create>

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
         "Resource": "arn:aws:s3:::jeiger-prod-offsite-osaka"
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
         "Resource": "arn:aws:s3:::jeiger-prod-offsite-osaka/*"
       }
     ]
   }
   ```

   No `s3:DeleteObjectVersion`: a stolen key can hide a version but never erase one.

2. Create user `jeiger-offsite`, **no console access**, attach `jeiger-offsite-writer` directly:
   <https://us-east-1.console.aws.amazon.com/iam/home#/users/create>
3. **Do not create its access key yet.** Create it in step 11, at the moment `configure-offsite.sh` asks for it,
   so it is never stored anywhere else.

## 5. Instance role for Session Manager (3 min)

Create role → AWS service → **EC2** → attach **`AmazonSSMManagedInstanceCore`** and
**`CloudWatchAgentServerPolicy`** → name `jeiger-prod-host`:
<https://us-east-1.console.aws.amazon.com/iam/home#/roles/create>

## 6. Security group (3 min)

Create security group `jeiger-prod-host`, default VPC:
<https://ap-northeast-1.console.aws.amazon.com/ec2/home?region=ap-northeast-1#CreateSecurityGroup:>

| Inbound | Port | Source          | Why                                    |
| ------- | ---- | --------------- | -------------------------------------- |
| HTTP    | 80   | 0.0.0.0/0, ::/0 | ingress (redirects to 443)             |
| HTTPS   | 443  | 0.0.0.0/0, ::/0 | the site, API, game WebSockets         |
| TCP     | 6443 | 0.0.0.0/0       | `deploy.yml`'s OIDC login (ADR-046 §3) |

**No port 22** (ADR-178 §5, q1346): shell access is Session Manager. Outbound: leave "all traffic".

## 7. Launch the instance (10 min) — billing starts

<https://ap-northeast-1.console.aws.amazon.com/ec2/home?region=ap-northeast-1#LaunchInstances:>

- Name: `jeiger-prod-1`
- AMI: **Ubuntu Server 24.04 LTS (HVM), SSD Volume Type**, 64-bit **(x86)**
- Instance type: **`r7i.2xlarge`**
- Key pair: **Proceed without a key pair** (Session Manager; if q1346 keeps SSH, create an ed25519 pair here)
- Network: default VPC, subnet **`ap-northeast-1a`**, auto-assign public IP **enable** (Session Manager
  needs outbound internet until step 8's Elastic IP replaces it), select existing security group
  `jeiger-prod-host`
- Storage: root **60 GiB gp3**, encrypted; **Add new volume** → `/dev/sdb`, **400 GiB gp3**, 3000 IOPS,
  125 MB/s, encrypted, **Delete on termination: off**
- Advanced details:
  - IAM instance profile: `jeiger-prod-host`
  - Termination protection: **Enable**
  - Metadata version: **V2 only (token required)**; Metadata response hop limit: **2**
- Launch.

## 8. Elastic IP (2 min)

Allocate, then Actions → Associate → instance `jeiger-prod-1`:
<https://ap-northeast-1.console.aws.amazon.com/ec2/home?region=ap-northeast-1#Addresses:>

Send Claude the **Elastic IP** and the **instance ID** (neither is a secret).

## 9. Hourly snapshots (5 min)

EC2 → Elastic Block Store → **Lifecycle Manager** → Create lifecycle policy → EBS snapshot policy:
<https://ap-northeast-1.console.aws.amazon.com/ec2/home?region=ap-northeast-1#Lifecycle:> (if the link lands elsewhere, follow the menu path above)

- Target: instance `jeiger-prod-1` (all its volumes; tag the instance `backup=jeiger-prod` and target that tag)
- Schedule 1: every **1 hour**, retain **48**
- Schedule 2: every **24 hours** at 18:00 UTC, retain **7**
- Policy state: enabled

## 10. Alerts that do not live on the host (10 min)

1. SNS topic `jeiger-prod-alerts` **in `us-east-1`** (Route 53 health-check metrics exist only there), with
   an **Email** subscription to you; confirm the email AWS sends:
   <https://us-east-1.console.aws.amazon.com/sns/v3/home?region=us-east-1#/create-topic>
2. Route 53 health check — HTTPS, domain `api.jeiger.com`, port 443, path `/api/v1/health/ready`,
   request interval 30 s, failure threshold 3; "Create alarm" → the topic above. This works **today**
   against Contabo too, and follows the DNS to AWS at the cut:
   <https://us-east-1.console.aws.amazon.com/route53/healthchecks/home#/create>
3. Auto-recovery alarm on the instance (Tokyo): EC2 → select `jeiger-prod-1` → Actions → Monitor and
   troubleshoot → **Manage CloudWatch alarms** → Create; metric **Status check failed: system**, ≥ 1 for
   2 consecutive 1-minute periods, action **Recover**, plus a notification. (Its topic must be in Tokyo:
   create `jeiger-prod-alerts` there too, with the same email.)
   <https://ap-northeast-1.console.aws.amazon.com/ec2/home?region=ap-northeast-1#Instances:>
4. Telegram: SNS cannot post to Telegram by itself. TASK-235 adds a small Lambda subscribed to both topics,
   using the existing bot; email covers the gap until then.

## 11. Connect, and hand over to TASK-235

1. On your PC: install the AWS CLI v2 and the Session Manager plugin:
   <https://docs.aws.amazon.com/cli/latest/userguide/getting-started-install.html> ·
   <https://docs.aws.amazon.com/systems-manager/latest/userguide/install-plugin-windows.html>
2. `aws configure sso` (or an access key for your admin user), then from PowerShell:
   `aws ssm start-session --target <instance-id> --region ap-northeast-1`.
   Or with no install: EC2 → instance → **Connect** → Session Manager tab.
3. From there the bootstrap runs from the repo (`infra/k8s/bootstrap/README.md`, single-server mode added by
   TASK-235); Claude writes each block, you run it, Claude verifies read-only.
4. When `configure-offsite.sh prod` asks for keys: IAM → Users → `jeiger-offsite` → Security credentials →
   **Create access key** (use case "Application running outside AWS") → paste into the hidden prompt →
   close the page. Endpoint: `https://s3.ap-northeast-3.amazonaws.com`.

## 12. After two to four stable weeks

Buy a **1-year, no-upfront Compute Savings Plan**. The commitment is in discounted dollars per hour, so take
the figure the recommendation page computes from your usage rather than the on-demand rate:
<https://us-east-1.console.aws.amazon.com/costmanagement/home#/savings-plans/recommendations>

Price check before committing: <https://calculator.aws/>
