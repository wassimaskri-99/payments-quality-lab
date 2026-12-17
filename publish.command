#!/bin/bash
# Double-click in Finder: commits everything and pushes to GitHub (gh is the credential helper).
cd "$(dirname "$0")" || exit 1
git add -A
git commit -m "${1:-Payments Quality Lab: update}" || true
git push -u origin main && echo && echo "Done: https://github.com/wassimaskri-99/payments-quality-lab/actions"
read -n 1 -s -r -p "Press any key to close"
