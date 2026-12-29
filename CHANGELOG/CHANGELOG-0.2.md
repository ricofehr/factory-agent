# v0.2.2

## Changes by Kind

### Bug Fix

- Make the plan run give each new capability's delta spec a `## Purpose` of at least 50 characters and never edit an existing one, so the changes it proposes archive without a hand fix

# v0.2.1

## Changes by Kind

### Bug Fix

- Export the built image as an OCI layout directory, which Trivy's `--input` requires, without which every build failed at the scan

# v0.2.0

## Changes by Kind

### Improvement

- Add the `merge-gate.yml` reusable workflow: squash-merges, as the App, an agent pull request once its required checks succeeded and every other check is green; the new `factory:hold` label holds it
- Add the `build.yml` reusable workflow: builds the merge on the cluster's BuildKit, scans it with Trivy, pushes it only when no fixable HIGH or CRITICAL finding remains, and opens the digest bump in the deployments repository
