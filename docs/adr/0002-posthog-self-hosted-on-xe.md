# ADR 0002 — Self-host PostHog on the local XE server for Gitorio's browser UI

- **Status**: proposed
- **Date**: 2026-12-16
- **Deciders**: Amr (maintainer), who chose self-hosting on XE on a voice call, Dec 16, 2026, 5:10 PM MT; recorded by the Tools agent
- **Related**: epic #209; tasks #210, #211, #212, #213, #214, #215, #216; feature GITORIO-016; BL-20261217-01

## Context

Gitorio's browser UI is a static React app on GitHub Pages. It has no product analytics, session replay or browser error tracking. PostHog offers all three. A fit report prepared on Dec 16, 2026 recommended **PostHog Cloud** (free tier, one project) over self-hosting, because self-hosted deployments "are officially unsupported", the hobby edition allows one organization and one project, and the hobby Docker Compose stack is heavy. Amr chose **self-hosting on his local XE server** anyway, so the data stays on his own hardware.

Facts that constrain the decision:

- **License.** PostHog is MIT ("MIT Expat") outside `ee/`; `ee/` is under the proprietary PostHog Enterprise license; the PostHog/posthog-foss mirror is pure MIT. posthog-js is "(Apache-2.0 AND MIT)". These are compatible with GPLv3 projects such as Bashcrawl as long as SDK license notices are kept.
- **Footprint.** 4 vCPU, 16 GB RAM and more than 30 GB disk; about 54 containers, including ClickHouse, PostgreSQL, Redis, Redpanda and Temporal. The installer supports Ubuntu amd64 only. There is no Kubernetes option.
- **Limits.** One organization and one project on hobby self-host; no RBAC.
- **Existing stack.** XE already runs local observability: Phoenix for traces, ELK for logs, Prometheus/Grafana for metrics, all local-only by construction.
- **Security.** PostHog disclosed a breach on Dec 11, 2026 in which third-party AI provider keys sent in plain text (LLM traces, AI chats, SQL queries) were taken.

## Decision

Plan the adoption of self-hosted PostHog on XE for **Gitorio's browser UI only**: web analytics, session replay and browser errors, sent with posthog-js. This ADR records the plan; it does not deploy anything or change `app/`.

- Scope excludes LLM tracing / AI observability and feature flags for bot behavior. Agent and CI telemetry stays in Phoenix and ELK.
- PostHog Cloud's free tier stays optional for public sites.
- No keys, tokens, GitHub PATs, prompts or LLM traces are ever sent to PostHog.
- The frontend stays static (constitution §2). Analytics is optional and never a required backend; the app, including `?demo=1`, keeps working when PostHog is unreachable.
- The work is tracked by epic #209 and its seven sub-issues: (a) provision XE resources, (b) Docker Compose install per upstream docs, (c) networking, auth and access control, (d) posthog-js integration with license-notice compliance, (e) data-boundary rules, (f) backups and monitoring, (g) rollback plan.

## Consequences

**Positive**

- Browser analytics, replay and errors for Gitorio stay on Amr's own hardware.
- Clear boundaries keep agent and CI telemetry in the existing local stack.

**Negative**

- Self-hosting is unsupported; recovery after data loss is the owner's job, so backups (#215) matter.
- About 54 containers compete with XE's existing workloads for 16 GB+ RAM.
- One project only, with no RBAC.
- **Open risk:** fleet notes describe XE (hostname `steamdeck`) as SteamOS with rootless Podman, while the hobby installer supports Ubuntu amd64 only. Task (a) must confirm the platform and choose a supported path, such as an Ubuntu amd64 VM on XE.
- A browser on GitHub Pages (HTTPS) can only send events to an HTTPS endpoint, so ingestion needs TLS and a reachable host (#212).

## Alternatives considered

- **PostHog Cloud (free tier)** — recommended by the research: no servers to run, same product. Not chosen by Amr for Gitorio; kept optional for public sites.
- **Lighter self-hosted analytics (Umami, MIT; Plausible CE)** — much lighter for site traffic, but without session replay and error tracking in one product.
- **Do nothing** — keeps zero infrastructure but leaves no view of browser UI usage, sessions or errors.

## Supersedes / Superseded by

- Supersedes: none
- Superseded by: none
