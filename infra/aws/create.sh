#!/usr/bin/env bash
# Creates the demonstration environment, or updates it (docs/aws.md). To run in CloudShell, with the right to create everything.
# It takes about 20 minutes the first time: RDS, then the private origin of CloudFront.
# Usage: infra/aws/create.sh <e-mail for the alerts>
#   GITHUB_REPOSITORY     owner/name (default wassimaskri-99/payments-quality-lab)
#   GITHUB_IMMUTABLE      owner@id/name@id, only if the repository is private: GitHub does not give its numbers then
#   STACK                 name of the stack (default pql-demo)
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
. "$here/lib.sh"

email=${1:-}
[ -n "$email" ] || fail "usage: infra/aws/create.sh <e-mail for the alerts>"
repository=${GITHUB_REPOSITORY:-wassimaskri-99/payments-quality-lab}

# the numbers of the repository: in the identity of the repositories created since 2026-07-15
immutable_name() {
  curl -fsS "https://api.github.com/repos/$repository" |
    python3 -c 'import json, sys; r = json.load(sys.stdin); print("{}@{}/{}@{}".format(r["owner"]["login"], r["owner"]["id"], r["name"], r["id"]))' ||
    fail "GitHub does not show $repository: set GITHUB_IMMUTABLE=owner@id/name@id (docs/aws.md)"
}

deploy() { # stack, template, region, parameters...
  local stack=$1 template=$2 region=$3
  shift 3
  aws cloudformation deploy --stack-name "$stack" --template-file "$here/$template" --region "$region" \
    --capabilities CAPABILITY_IAM --no-fail-on-empty-changeset --tags Project="$STACK" --parameter-overrides "$@" ||
    fail "stack $stack: see the first line in red of its events, in the console (CloudFormation, $region)"
}

immutable=${GITHUB_IMMUTABLE:-$(immutable_name)}

echo "1/4 alerts on the cost"
deploy "$STACK-budgets" budgets.yml us-east-1 AlertEmail="$email"

echo "2/4 password of the database"
if ! aws ssm get-parameter --name "/$STACK/db-master-password" >/dev/null 2>&1; then
  openssl rand -hex 24 | tr -d '\n' |
    aws ssm put-parameter --name "/$STACK/db-master-password" --type SecureString --value file:///dev/stdin >/dev/null
fi

echo "3/4 network, database, instance, CloudFront (about 20 minutes)"
parameters=(GitHubRepository="$repository" GitHubImmutableRepository="$immutable")
state_of_stack() {
  aws cloudformation describe-stacks --stack-name "$STACK" --query 'Stacks[0].StackStatus' --output text 2>/dev/null || echo none
}
# CloudShell closes after 20 minutes without a key: the creation goes on without it, and this script takes it back
while state=$(state_of_stack) && [[ $state == *_IN_PROGRESS ]]; do echo "    $state"; sleep 30; done
[ "$state" != ROLLBACK_COMPLETE ] || fail "the first creation failed: read its events, then infra/aws/destroy.sh, then this script again"
if [ "$state" = none ]; then
  # only the first time: another image would replace the instance, and a provider of this stack would be taken for another one
  image=$(aws ssm get-parameter --query Parameter.Value --output text \
    --name /aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64)
  parameters+=(ImageId="$image")
  if grep -q token.actions.githubusercontent.com <<<"$(aws iam list-open-id-connect-providers --output text)"; then
    parameters+=(CreateGitHubProvider=false)
  fi
fi
deploy "$STACK" template.yml "$AWS_DEFAULT_REGION" "${parameters[@]}"

echo "4/4 door of CloudFront"
group=$(aws ec2 describe-security-groups --query 'SecurityGroups[0].GroupId' --output text \
  --filters "Name=vpc-id,Values=$(output VpcId)" 'Name=group-name,Values=CloudFront-VPCOrigins-Service-SG*')
[[ $group == sg-* ]] || fail "AWS has not made the group CloudFront-VPCOrigins-Service-SG yet: run this script again"
deploy "$STACK" template.yml "$AWS_DEFAULT_REGION" CloudFrontSecurityGroupId="$group"

echo
echo "address                 $(output Url)  (empty until the first deployment)"
echo "variable of GitHub      AWS_ROLE_ARN=$(output GitHubRoleArn)"
