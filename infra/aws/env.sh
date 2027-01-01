#!/usr/bin/env bash
# Starts, stops or shows the demonstration environment. From CloudShell or from the workflow `aws`.
# A start outside of the hours lasts until the next stop, at 20:00 (Tunis): about 5 cents per hour.
# Usage: infra/aws/env.sh start | stop | status
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

instance=$(output InstanceId)
database=$(output DatabaseId)
instance_state() {
  aws ec2 describe-instances --instance-ids "$instance" --query 'Reservations[0].Instances[0].State.Name' --output text
}
database_state() {
  aws rds describe-db-instances --db-instance-identifier "$database" --query 'DBInstances[0].DBInstanceStatus' --output text
}

# a database that is stopping cannot be started, and the reverse: wait for the end first. 20 minutes at most.
settled() {
  local state
  for ((i = 0; i < 120; i++)); do
    state=$(database_state)
    case "$state" in available | stopped) echo "$state"; return ;; esac
    sleep 10
  done
  fail "the database stays $state"
}

start() {
  [ "$(settled)" = available ] || aws rds start-db-instance --db-instance-identifier "$database" >/dev/null
  [ "$(instance_state)" != stopping ] || aws ec2 wait instance-stopped --instance-ids "$instance"
  aws ec2 start-instances --instance-ids "$instance" >/dev/null
  aws rds wait db-instance-available --db-instance-identifier "$database" # about 5 minutes
}

stop() {
  aws ec2 stop-instances --instance-ids "$instance" >/dev/null
  [ "$(settled)" = stopped ] || aws rds stop-db-instance --db-instance-identifier "$database" >/dev/null
}

status() {
  echo "address    $(output Url)"
  echo "instance   $(instance_state)"
  echo "database   $(database_state)"
  # with the rights of GitHub this is refused: only the owner sees the credits
  aws freetier get-account-plan-state --region us-east-1 --output text \
    --query "join(' ', ['credits   ', to_string(accountPlanRemainingCredits.amount), 'dollars left, plan', accountPlanType, 'until', to_string(accountPlanExpirationDate)])" \
    2>/dev/null || echo "credits    to see in the console: Billing, Credits"
}

case "${1:-}" in
  start) start; status ;;
  stop) stop; status ;;
  status) status ;;
  *) fail "usage: infra/aws/env.sh start | stop | status" ;;
esac
