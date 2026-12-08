# AGENTOWN

A multi-agent coding system that runs on your own machine. A **Chief** agent splits a goal into a graph of
tasks, specialist agents carry them out in separate Git worktrees, a reviewer reads every change, and nothing
reaches your files until you approve it, and approved work arrives as ordinary uncommitted changes. A small village shows what is really happening: each villager is an agent, and
every walk and speech bubble comes from a saved event.

![The village while the demo story plays](docs/village.png)

## How it works

```mermaid
flowchart LR
    You([You]) -->|goal| Chief
    Chief -->|plan as JSON| Check[Code checks the plan]
    Check -->|you approve| Dispatcher
    Dispatcher -->|at most 2 at once| Worker[Worker agent<br/>in its own worktree]
    Worker -->|tests in Docker| Commit[Backend commits]
    Commit --> Review[Judge reviews<br/>Guard for security changes]
    Review -->|changes needed, once| Dispatcher
    Review -->|you approve| Merge[Write the changes into your folder, uncommitted]

    Dispatcher -.-> Events[(SQLite events)]
    Worker -.-> Events
    Review -.-> Events
    Events -.->|WebSocket| UI[Village and task board]
```

Each agent run is one headless Claude Code process (`claude -p`). Agents are rows of configuration
(persona, model, tools, limits), not classes.

| Villager | Job |
|---|---|
| Chief | Plans the tasks |
| Blacksmith, Farmer, Weaver | Backend, database, frontend |
| Librarian | Research and design, read-only |
| Judge, Guard | Code review, security review, read-only |
| Merchant | Integration |

A task moves through fixed states, and one function is the only place its status changes:

```mermaid
stateDiagram-v2
    [*] --> pending
    pending --> ready: dependencies done
    ready --> running
    running --> in_review: tests pass
    running --> waiting_reply: asks a villager
    running --> rate_limited
    running --> failed
    waiting_reply --> ready
    rate_limited --> ready
    in_review --> approved: you
    in_review --> rejected
    rejected --> ready: rework
    approved --> done: changes written to your folder
    approved --> failed: could not be combined
    failed --> ready: retry
    done --> [*]
```

### Skills and tokens

A villager can be given the text of a skill installed in your Claude folder: `ponytail` for the builders,
`ponytail` and the `impeccable` quality checklist for the Weaver, `ponytail-audit` for the Librarian and Guard, and
`ponytail-review` for every code review. Plugins themselves stay off in agent runs, and a skill that is not installed
is skipped and marked in the villager's window. Villagers also read the project's own rule files, which win over any
skill. A failed test, a review finding or your rejection resumes the same session instead of reading the code again.
The dashboard header shows everything used so far.

## Design decisions

- **Code owns state, models only propose.** Statuses, dependencies, approvals and permissions are decided by
  the backend. A plan with a cycle or an unknown agent is refused.
- **Agents get no shell.** They can only read and edit files in their worktree. The backend runs the tests, in
  a container with no network and a read-only mount, and makes the commits.
- **Risk is flagged by code, not by a model.** Migrations, dependency changes, security code and edited tests
  are marked for your attention.
- **Events first.** Every action is saved before it is shown, so the dashboard holds no logic of its own.
- **Testable without a model.** A fake runner replays scripted results, so the test suite uses no model calls.

A Git worktree is not a security sandbox. Use this on repositories you trust.

## Setup

You need [uv](https://docs.astral.sh/uv/), Python 3.13 or newer, Node 22.18 or newer, Git, Docker, and
[Claude Code](https://code.claude.com/docs) signed in with your own subscription. No API key is used. On
Windows, install the native `claude.exe`; a `.cmd` wrapper is refused. Developed on Windows 11 with Claude
Code 2.1.318.

```sh
uv sync
uv run alembic upgrade head
docker build -t village-sandbox -f village/tools/sandbox.Dockerfile village/tools
cd web
npm install
npm run build
```

## Use

Start the dashboard, then open http://127.0.0.1:8000. **Play demo** shows a scripted story without running
any agent. Villagers work indoors: click a building to go in and see who is there, with their file changes beside them as they work. A villager whose work needs you waits outside the Town Hall; click them to review it and approve.

```sh
uv run uvicorn village.api.app:app
```

Everything can be done there:

- **New goal** picks a project folder (a clean Git repository, or a folder holding several) and sends the goal
  to the Chief.
- **Needs you** counts what is waiting for you: plans to approve, changes to review, failed tasks. The bell turns
  on desktop notifications for it.
- **See the changes** shows a task's diff file by file, with Approve and Send back underneath. Approving writes
  the files into your folder; it never commits there.
- The line over the village shows how far the goal has got. **Goals** lists earlier ones.
- Click a villager, in the village or in the bar below it, to follow them and read their output.

The sandbox runs Python tests with pytest, and type checks and builds a frontend that has those scripts.

The same from the command line:

```sh
uv run python -m village.cli plan <repository> "<goal>"
uv run python -m village.cli approve-plan <plan id>
uv run python -m village.cli run <plan id>
uv run python -m village.cli status <plan id>
uv run python -m village.cli approve <task id>
```

Also `reject <task id> "<why>"`, `retry <task id>` and `cancel <task id>`. For one task without a plan:
`uv run python -m village.run_one <repository> "<what to do>"`.

## Does a team beat one agent?

I compared a single agent with the full team (Chief, workers, reviewer) on eight small tasks, each judged by a
hidden test the agents never see. Five are single functions; three change existing code across files to meet
written rules.

| | Tasks passed | Time | Claude runs | Cost at API prices |
|---|---|---|---|---|
| Single agent | 8 of 8 | 146 s | 8 | $0.24 |
| Team | 8 of 8 | 364 s | 26 | $0.70 |

**For tasks this small, the team is not worth it:** same pass rate, about 2.5 times the time and 3 times the
cost. The Chief usually gave the whole task to one worker, so nothing ran in parallel and review found little
to change. Each task was run once, and larger goals have not been measured.

```sh
uv run python -m village.benchmark --only slugify
```

## Development

```sh
uv run pytest
cd web
npm test
npm run dev
```

```text
village/core          models, state machine, events, usage
village/agents        agent configuration, runner interface, Claude Code runner
village/orchestrator  planner, dispatcher, messages, review
village/tools         Git worktrees, Docker sandbox
village/api           API for the dashboard and the event stream
web                   task board and village (React)
```

## Limits

- One user, local only. There are no accounts, so do not expose the server.
- Plans run one at a time, whether started from the dashboard or the command line.
- The sandbox installs dependencies from your committed `requirements.txt`, `pyproject.toml` or lock file.
  Lint and JavaScript tests are not run, and only a `package.json` at a repository's root counts.
- Usage limit handling is tested with a fake runner but has not been seen in a real run.

## Licence

[MIT](LICENSE)

The buildings, trees and street things in the village are from Kenney's
[Fantasy Town Kit](https://kenney.nl/assets/fantasy-town-kit) and [Nature Kit](https://kenney.nl/assets/nature-kit)
(CC0), repainted at load time. Their licence files are in `web/public/models`.
