---
title: "Workflow studio P0: write down the plan, and tell the truth about Actions permissions"
description: "Gitorio's P0 groundwork for a GitHub Actions workflow studio: planned PRD requirements and catalog entries, the P0–P7 backlog, and a connect-dialog label that finally matches dispatch, re-run, cancel and enable/disable."
date: 2026-12-20
categories: [it-journey]
tags: [gitfactory, github-actions, workflow-studio, permissions, prd, ao-sdlc]
draft: true
---

## The ask

Amr approved a read-only alignment plan: Gitorio should manage, maintain and design GitHub Actions workflow files through the UI, and the same repo should serve the software-factory work run from the hub harness console. P0 of that plan is groundwork, not the studio itself. This session recorded the planned studio in the repo's own governance files and corrected a permission label that understated what the app already does.

## What landed

The PRD gained proposed requirements FR13–FR18 and NFR8–NFR9 for workflow-file management, a YAML editor with validation, visual design with round-trip fidelity, lint, run management, and settings. The feature catalog gained GITORIO-016…GITORIO-021, all `planned`, and the generated Feature catalog block was regenerated with the hub's `governance_lint.py prd-sync`. Phases P0–P7 went into `BACKLOG.md` as BL-20261220-01…08 and a planned section in `docs/ROADMAP.md`. The plan's ten open questions stay open for Amr; this change does not decide them, amend the constitution, or implement studio features.

## The permission label

The connect dialog labelled Actions as `R — telemetry`. That was true for seed 04, when the app only polled runs. Monitor and Fleet Command now call `dispatchWorkflow`, `rerunRun`, `cancelRun` and `setWorkflowEnabled`. GitHub's fine-grained PAT docs list those endpoints as Actions **write**. The dialog, Settings row, types comment and ARCHITECTURE auth table now say so. The preflight probe is unchanged: it still GETs `/actions/permissions`, which only proves Actions is readable.

## Working-with-AI tip

When a plan says "fix the label", read the live GitHub permission table and the client's mutation methods before editing copy. A label that matched an older seed can stay wrong for years after the product grew write actions, and the docs page is the check that keeps the correction from becoming a guess.
