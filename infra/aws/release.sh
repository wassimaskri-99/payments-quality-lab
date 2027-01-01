#!/usr/bin/env bash
# Builds the version of this commit and puts it on AWS: images, front-end, database, services. Used by the workflow
# `aws`; needs Docker and the packages of apps/checkout-web. The smoke tests come after, in the workflow.
# Usage: infra/aws/release.sh
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
. infra/aws/lib.sh

version=$(git rev-parse HEAD)
registry=$(output Registry)
instance=$(output InstanceId)

push() { # repository, Dockerfile. A version never changes: what is already there is not built again
  if aws ecr describe-images --repository-name "$STACK/$1" --image-ids imageTag="$version" >/dev/null 2>&1; then
    echo "ok   $1 already there"; return
  fi
  # without the attestations, which the rule "the three newest" would count as images
  docker build -q --platform linux/amd64 --provenance=false -f "$2" -t "$registry/$1:$version" .
  docker push -q "$registry/$1:$version"
}

echo "1/3 images and pages"
aws ecr get-login-password | docker login --username AWS --password-stdin "${registry%%/*}"
push payments-api services/payments-api/Dockerfile
push ledger-worker services/ledger-worker/Dockerfile
push mangopay-mock infra/aws/mangopay-mock.Dockerfile
push ops infra/aws/ops.Dockerfile

npm run build --prefix apps/checkout-web

# everything is built, and the instance answers: only then something changes
agent() {
  aws ssm describe-instance-information --filters "Key=InstanceIds,Values=$instance" \
    --query 'InstanceInformationList[0].PingStatus' --output text
}
for ((i = 0; ; i++)); do
  [ "$(agent)" != Online ] || break
  [ "$i" -lt 30 ] || fail "the instance does not answer to Systems Manager"
  sleep 10
done
echo "2/3 front-end, before the API: a page older than the API has no words for what is new in it (ADR 0018)"
site=apps/checkout-web/dist/checkout-web/browser
bucket=s3://$(output WebBucketName)
# the page last, once the files it names are there; a browser must ask for it each time
aws s3 sync "$site" "$bucket" --exclude index.html --cache-control 'public, max-age=31536000, immutable' --only-show-errors
aws s3 cp "$site/index.html" "$bucket/index.html" --cache-control no-cache --only-show-errors
aws cloudfront create-invalidation --distribution-id "$(output DistributionId)" --paths '/*' >/dev/null

echo "3/3 database and services, on the instance"
command=$(aws ssm send-command --document-name "$(output DeployDocumentName)" --instance-ids "$instance" \
  --parameters "Version=$version" --query Command.CommandId --output text)
result() {
  aws ssm get-command-invocation --command-id "$command" --instance-id "$instance" --query "$1" --output text
}
state=Pending
for ((i = 0; i < 180; i++)); do # 30 minutes: more than the limit of the document
  sleep 10
  state=$(result Status) || continue
  case "$state" in Pending | InProgress | Delayed) ;; *) break ;; esac
done
result StandardOutputContent
[ "$state" = Success ] || { result StandardErrorContent >&2; fail "deployment $state"; }
# the files of the pages of before, only now: somebody could have one of these pages open
aws s3 sync "$site" "$bucket" --delete --size-only --only-show-errors
echo "ok   $version on $(output Url)"
