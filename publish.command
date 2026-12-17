#!/bin/bash
# Double-click in Finder: pushes this folder to github.com/wassimaskri-99/payments-quality-lab
# (create the EMPTY public repo on GitHub first: no README, no .gitignore, no license)
cd "$(dirname "$0")" || exit 1
set -e
if [ ! -d .git ]; then
  git init -b main
  git remote add origin https://github.com/wassimaskri-99/payments-quality-lab.git
fi
git add -A
git commit -m "Payments Quality Lab v0.2: OpenAPI contract, Mangopay mock, idempotency + resilience tests" || true
git push -u origin main
echo
echo "Done: https://github.com/wassimaskri-99/payments-quality-lab"
read -n 1 -s -r -p "Press any key to close"
