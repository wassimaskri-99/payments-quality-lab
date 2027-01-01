#!/usr/bin/env bash
# Deletes the demonstration environment and its data, for good: no last copy of the database. To run in CloudShell.
# Usage: infra/aws/destroy.sh        asks for the name of the stack before doing anything
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

read -rp "Everything in $STACK is deleted, the database too. Type its name to go on: " answer
[ "$answer" = "$STACK" ] || fail "nothing deleted"

echo "1/3 stack (about 20 minutes)"
bucket=$(aws cloudformation describe-stack-resource --stack-name "$STACK" --logical-resource-id WebBucket \
  --query StackResourceDetail.PhysicalResourceId --output text 2>/dev/null || true)
# CloudFormation cannot delete a bucket that has files
[ -z "$bucket" ] || aws s3 rm "s3://$bucket" --recursive --only-show-errors || true
aws cloudformation delete-stack --stack-name "$STACK"
aws cloudformation wait stack-delete-complete --stack-name "$STACK" ||
  fail "not deleted yet: run this script again. If it fails again, read the events of the stack in the console (CloudFormation)"

echo "2/3 secrets"
aws ssm get-parameters-by-path --path "/$STACK" --recursive --query 'Parameters[].Name' --output text | tr '\t' '\n' |
  while read -r name; do [ -z "$name" ] || aws ssm delete-parameter --name "$name"; done

echo "3/3 what could still be paid: every line must be empty"
left() { echo "  $1: $(shift; "$@" --output text | tr '\n' ' ')"; }
left "instances" aws ec2 describe-instances --filters "Name=tag:Project,Values=$STACK" \
  "Name=instance-state-name,Values=pending,running,stopping,stopped" --query 'Reservations[].Instances[].InstanceId'
left "disks" aws ec2 describe-volumes --query 'Volumes[].VolumeId'
left "addresses" aws ec2 describe-addresses --query 'Addresses[].PublicIp'
left "databases" aws rds describe-db-instances --query 'DBInstances[].DBInstanceIdentifier'
left "copies of databases" aws rds describe-db-snapshots --query 'DBSnapshots[].DBSnapshotIdentifier'
left "backups of deleted databases" aws rds describe-db-instance-automated-backups --query 'DBInstanceAutomatedBackups[].DBInstanceIdentifier'
left "distributions" aws cloudfront list-distributions --query "DistributionList.Items[?starts_with(Comment, '$STACK')].Id"
left "images" aws ecr describe-repositories --query 'repositories[].repositoryName'
echo "ok   the alerts on the cost stay. To delete them: aws cloudformation delete-stack --stack-name $STACK-budgets --region us-east-1"
echo "     On GitHub, delete the variable AWS_ROLE_ARN: the workflow \`aws\` then does nothing"
