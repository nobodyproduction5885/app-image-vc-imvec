#!/usr/bin/env bash
# setup-labels.sh - Automate GitHub label creation for ImageVC repository
# Run with: ./setup-labels.sh

set -e

# Check if GitHub CLI is installed
if ! command -v gh &> /dev/null; then
    echo "Error: GitHub CLI (gh) is not installed. Please install it first:"
    echo "  https://cli.github.com/"
    exit 1
fi

# Check if authenticated
if ! gh auth status &> /dev/null; then
    echo "Error: Not authenticated with GitHub CLI. Run 'gh auth login' first."
    exit 1
fi

echo "Setting up GitHub labels for ImageVC repository..."

# Issue Types
gh label create "bug" --color d73a49 --description "Defects and regressions" --force
gh label create "enhancement" --color a2eeef --description "Feature requests or improvements" --force
gh label create "documentation" --color 0075ca --description "Docs-only changes" --force
gh label create "security" --color b60205 --description "Security-related issues or PRs" --force

# Status Labels
gh label create "needs-triage" --color fbca04 --description "Awaiting maintainer review or prioritization" --force
gh label create "good-first-issue" --color 0e8a16 --description "Low-risk tasks suitable for newcomers" --force
gh label create "help-wanted" --color 128A0C --description "Community contributions requested" --force
gh label create "blocked" --color e4e669 --description "Requires external action or prerequisite tasks" --force

# Automation Labels
gh label create "dependencies" --color 0366d6 --description "Automated dependency updates (Renovate)" --force
gh label create "toolchain" --color 5319e7 --description "Changes to build, lint, or infrastructure tooling" --force

echo "✅ All labels created successfully!"
echo ""
echo "Label taxonomy configured. See .github/labels.md for details."