#!/usr/bin/env bash
# Rolls out a pushed image: migrate, then the new revision, then a smoke test. CI runs this
# (.github/workflows/deploy.yml); docs/runbook.md says how to run it by hand.
set -euo pipefail

image="${1:?usage: deploy.sh <image>}"
: "${PROJECT_ID:?}" "${REGION:?}" "${SERVICE:?}" "${MIGRATE_JOB:?}"
where=(--project "$PROJECT_ID" --region "$REGION")

# By hand, always migrate; the workflow says when it isn't needed (scripts/deploy-plan.ts).
if [[ ${RUN_MIGRATIONS:-true} != false ]]; then
  gcloud run jobs update "$MIGRATE_JOB" --image "$image" "${where[@]}" --quiet
  gcloud run jobs execute "$MIGRATE_JOB" --wait "${where[@]}" --quiet
else
  echo "Migration inputs unchanged since the last successful rollout."
fi

gcloud run services update "$SERVICE" --image "$image" "${where[@]}" --quiet
# A rollback pins traffic to an old revision; a deploy takes it back.
gcloud run services update-traffic "$SERVICE" --to-latest "${where[@]}" --quiet

url="$(gcloud run services describe "$SERVICE" "${where[@]}" --format='value(status.url)')"
curl -fsS --retry 5 --retry-all-errors "$url/api/v1/health"
echo
curl -fsS "$url/" | grep -q '<div id="root">'
# A refused sign-in shows the API reaching its database: health alone never does.
code="$(curl -sS -o /dev/null -w '%{http_code}' -X POST "$url/api/auth/sign-in/email" \
  -H 'content-type: application/json' -d '{"email":"smoke@example.com","password":"not-a-password"}')"
if [ "$code" != 401 ]; then
  echo "smoke test: sign-in answered $code, not 401" >&2
  exit 1
fi
echo "deployed $image to $url"
