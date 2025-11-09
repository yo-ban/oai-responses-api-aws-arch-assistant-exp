# OpenAI Architecture Assistant (Experimental)

A minimal pnpm workspace that demonstrates an agent-like loop powered by the OpenAI Responses API. The server streams model output and tool calls; the agent can propose repository changes using an "Apply Patch" text-diff format to suggest safe, reviewable edits. This project is intended for experiments and demos — not production use.

**Packages**: `server` (Fastify API), `web` (Vite + React UI), `packages/schema` (shared types).

## What It Does

- Agent-like loop using the OpenAI Responses API (streaming) with function tools.
- Patch-first editing: the agent proposes edits in an "Apply Patch" diff format you can review.
- Architecture artifacts:
  - Drawio diagram XML (read/patch through tools).
  - CloudFormation templates (validate YAML, read/patch, export as files).
- Live updates via Server‑Sent Events (SSE): reasoning summaries, tool activity, assistant text.
- Session management without a database: create, import/export sessions as ZIP archives.

### Built‑in Tools (for the model)

- `read_diagram` / `read_template` — fetch current artifacts (full or summary).
- `apply_diagram_patch` — apply a single‑file `*** Update File:` diff to the diagram XML.
- `apply_template_patch` — apply multi‑file adds/updates/deletes/moves to templates.
- `update_plan` — maintain a human‑readable step plan (`pending`/`in_progress`/`completed`).

### How It Works (High‑Level)

1. The UI starts a session and sends a prompt and/or an edited diagram.
2. The server constructs a Responses API request and streams back events.
3. When the model calls a tool, the server executes it locally and feeds results back into the next iteration until the turn completes.
4. Artifact diffs use an Apply Patch envelope (`*** Begin Patch` … `*** End Patch`) to stay safe and reviewable.

### HTTP API (Quick Reference)

- `POST /api/session` → create a session (returns session + UI config).
- `GET /api/session/:id` → fetch session state.
- `POST /api/chat` → non‑streaming agent turn.
- `POST /api/chat/stream` → streaming turn (SSE). Events include:
  - `trace`, `assistant_message_started`, `assistant_message_delta`, `assistant_message_done`,
    `plan`, `diagram`, `templates`, `final`, `complete`, `error`.
- `GET /api/export/:id` → raw session JSON.
- `GET /api/export/:id/archive` → ZIP with `diagram.drawio` and template files.
- `POST /api/import` (multipart `archive`) → restore a session ZIP.
- `GET /health` → health probe.

## Quick Start

- Prerequisites: Node.js LTS (≥ 20) and `pnpm` installed.
- Configure environment:
  - Copy `server/.env.example` to `server/.env` and set `OPENAI_API_KEY`.
  - Optionally set `OPENAI_MODEL`, `OPENAI_MAX_OUTPUT_TOKENS`, and related flags as needed.
- Install dependencies from the repo root:
  - `pnpm install`
- Run in development (starts API and UI in parallel):
  - `pnpm dev`
  - API: `http://localhost:3100` (default)
  - Web: `http://localhost:5173` (default)

## Notes

- This app exercises the OpenAI Responses API for agent-like behavior and experiments with an Apply Patch diff format to propose edits you can inspect before applying.
- See `server/.env.example` for available configuration options. Keep secrets out of version control.
- Build with `pnpm build`. You can start just the API via `pnpm --filter @openarch/server start` and preview the web app via `pnpm --filter web preview`.

## Configuration

- Set `OPENAI_API_KEY` in `server/.env`.
- `OPENAI_MODEL` defaults to `o4-mini` in code if unset; adjust as needed. The example `.env` uses `gpt-5` — choose the model you have access to.
- `OPENAI_STORE_RESPONSES=true` enables stateful server‑side conversations using stored response IDs; otherwise the server replays a local buffer.

## Purpose & Caveats

- This repository is for experiments and demos of agentic behavior with the OpenAI Responses API and Apply Patch‑style changes. It is not production‑hardened.
- The server keeps session state in memory; restart clears sessions unless exported.
- Patches are validated and applied in‑process; always review before using in real repos.
