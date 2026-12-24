# Runbook: the M0 instance

Cloud Run (`hon-app`, `us-east1`, project `honest-onions`) serves the API and the web client; Postgres is on Neon (project `honest-onions`, `aws-us-east-1`, database `honestonions`). The infrastructure is OpenTofu in `infra/`: modules with nothing project-specific in them, and `infra/m0` with this instance's values.

Everything here except a deploy from CI needs `gcloud` signed in as an owner of the project. Keep that sign-in on the operator's own machine: the devcontainer and the driver don't get it.

## Deploy

At minutes 17 and 47 of each hour, `.github/workflows/deploy.yml` takes the newest commit on `main` that passed CI. If anything in the image has changed since the last rollout (`scripts/deploy-plan.ts`), it builds the image and runs `infra/deploy.sh`: the migration job (only when the database code or the dependencies changed), then the new revision, then a smoke test (health, the web page, and a refused sign-in, which reaches the database).

```bash
gh workflow run deploy.yml --ref main                # now, if something changed
gh workflow run deploy.yml --ref main -f force=true  # now, and migrate, whatever changed
gh workflow disable deploy.yml                       # pause deploys; `enable` resumes them
```

- **A failed rollout is retried twice**, about 30 minutes and then an hour later, and then waits for a commit that changes the image or how it's deployed. Each such commit starts over, so during a known outage (a spend cap, the database), pause deploys. Once it's fixed, resume them and force one.
- **Reruns are refused:** an old run would roll out its old commit. Start a new one, as above.
- Every rollout is a GitHub deployment to `hon-app`, recorded before it starts: `gh api 'repos/{owner}/{repo}/deployments?environment=hon-app'`.
- GitHub can start a scheduled run late or drop it, and in a public repo it turns schedules off after 60 days without activity: `gh workflow enable deploy.yml` turns this one back on.

By hand, from a checkout, in bash (this isn't recorded, so force a deploy from the workflow afterwards):

```bash
export PROJECT_ID=honest-onions REGION=us-east1 SERVICE=hon-app MIGRATE_JOB=hon-migrate
image=us-east1-docker.pkg.dev/$PROJECT_ID/hon/app:manual-$(git rev-parse --short HEAD)
gcloud auth configure-docker us-east1-docker.pkg.dev
docker build -t "$image" . && docker push "$image" && bash infra/deploy.sh "$image"
```

## Roll back

```bash
gcloud run revisions list --service hon-app --region us-east1 --project honest-onions
gcloud run services update-traffic hon-app --to-revisions <revision>=100 --region us-east1 --project honest-onions
```

The next deploy takes traffic back, so revert the bad commit too. Migrations don't roll back: a migration must leave the previous revision working, and if one broke the data, restore it (below).

## Restore

Two sources, each restored into a **new** database so the damaged one stays for comparison:

- **Neon's point-in-time restore** covers the last few hours on the free plan (6 when this was written). In the Neon console, create a branch of `production` from a time before the damage, then point the three `database-*-url` secrets at the branch's host.
- **The nightly dump** (`hon-backup`, 08:17 UTC, kept 30 days in `gs://honest-onions-db-dumps`). In bash, with `psql` and `pg_restore` 18 or later:

```bash
export PGSSLROOTCERT=system
gcloud storage ls gs://honest-onions-db-dumps/
gcloud storage cp gs://honest-onions-db-dumps/<name>.dump hon.dump
owner="$(gcloud secrets versions access latest --secret=database-backup-url --project honest-onions)"
restored="${owner/\/honestonions\?/\/honestonions_restored?}"
psql "$owner" -c 'create database honestonions_restored owner hon_migrator'
pg_restore --exit-on-error -d "$restored" hon.dump
```

Then add a version to `database-url`, `database-migrator-url`, and `database-backup-url` naming the new database, and force a deploy (above): a new revision reads the latest secrets, and the migrations bring an older database up to date. Delete `hon.dump` afterwards: it holds the household's data.

Back up right now, before anything risky: `gcloud scheduler jobs run hon-backup --location us-east1 --project honest-onions`.

## Change the infrastructure

CI never runs OpenTofu. From a checkout:

```bash
export GOOGLE_OAUTH_ACCESS_TOKEN="$(gcloud auth print-access-token)"
cd infra/m0 && tofu init && tofu plan -out=m0.tfplan && tofu apply m0.tfplan
```

Without a local OpenTofu, run the same commands in its image, mounting `infra/` and passing `GOOGLE_OAUTH_ACCESS_TOKEN`.

## Invite the first owner

```bash
DATABASE_URL="$(gcloud secrets versions access latest --secret=database-url --project honest-onions)" pnpm db:seed
```

It prints an invite token once. The link is `<base_url>/invite#<token>`, where `base_url` is in `infra/m0/terraform.tfvars`; it lasts a week. The household is called "Home" unless you set `HOUSEHOLD_NAME`. Once it has an owner, running it again only prints the household's id.

## The hostname

The instance answers at `https://app.honestonions.org`, the `base_url` in `infra/m0/terraform.tfvars`. Sign-in works only on `base_url`.

## The job worker, and what it costs

graphile-worker runs inside the API process. The service uses instance-based billing (CPU stays allocated while an instance is up), scales to zero, and runs at most one instance. A job queued by a request runs while that instance is still up; a retry that comes due after it has shut down waits for the next visit. A Cloud Run job on a schedule was the alternative: it would add delay to every import and wake Neon all day.

Monthly cost, estimated 2026-12-21 from list prices (check the bill after a month):

| Part | Expected | Worst case |
|---|---|---|
| Cloud Run: about 66 instance-hours free, then about $0.07 an hour | $0 | about $45, if something keeps one instance up all month |
| Neon free plan: 100 compute-hours, 1 GB | $0 | stops at the limit, not billed |
| Artifact Registry, dump bucket, Secret Manager, Scheduler | under $1 | a few dollars |

The budget alert ($50) is the guard. The listening worker keeps Neon awake only while an instance is up.

## One-time setup (done 2026-12-21)

For another instance. By hand: the GCP project and its billing; the Neon project; the secret `neon-owner-url` (the owner's **direct** connection string); the state bucket named in `infra/m0/main.tf`, with versioning on. Then create the roles and the database, with `OWNER_DATABASE_URL`, two random `APP_DB_PASSWORD` and `MIGRATOR_DB_PASSWORD`, and `DATABASE_NAME=honestonions` set:

```bash
node packages/db/src/bootstrap-cli.ts
```

Store these secrets, each ending `?sslmode=verify-full&channel_binding=require`: `database-url` (`hon_app`), `database-migrator-url` (`hon_migrator`), `database-backup-url` (the owner, which reads past row-level security), and a random `better-auth-secret`. Never give the app the owner's connection string: the owner bypasses row-level security, and households would see each other. Then apply, and deploy.

For a hostname: `gcloud domains verify <domain>` (add the TXT record it asks for to DNS), set `domain` and `base_url` in `terraform.tfvars` and apply, then add the records the `dns_records` output lists. In Cloudflare, make them **DNS only**, not proxied, so Google can issue the certificate.
