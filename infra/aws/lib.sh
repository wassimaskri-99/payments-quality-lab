# shellcheck shell=bash
# Shared by the scripts of infra/aws (sourced).
# Both, and fixed: CloudShell sets AWS_REGION to the region of the console. The certificates of RDS are those of Stockholm.
export AWS_REGION=eu-north-1 AWS_DEFAULT_REGION=eu-north-1 AWS_PAGER=
STACK=${STACK:-pql-demo}

fail() { echo "ERROR $*" >&2; exit 1; }

# output <name>: one output of the stack
output() {
  local value
  value=$(aws cloudformation describe-stacks --stack-name "$STACK" \
    --query "Stacks[0].Outputs[?OutputKey=='$1'].OutputValue" --output text) || fail "no stack $STACK in $AWS_DEFAULT_REGION"
  [ -n "$value" ] && [ "$value" != None ] || fail "the stack $STACK has no output $1"
  echo "$value"
}
