# Workspace collaboration lab

The lab runs the real OpenMausBot server and DSH model against fictional
records. The directory runs on 19600. The three personal workspaces use
19610, 19620 and 19630. Three providers on 19640, 19650 and 19660 publish
20 agents. The isolated test client on 19670 uses the same directory member
as 19610 with its own conversations and a private notes agent.

## Set up

Run from the repository root with Node 24, dependencies and a web build
in `dist`. Install the [directory model](../../docs/company-agents.md#local-directory-search).
The source profile must contain a working `dshNewApi` custom ACP instance,
`dsh-new-api.yml` and `dsh-services.yml`, and DSH must be signed in.
Each workspace uses an isolated HOME. The launcher copies DSH credentials
into those local homes while running and removes the copies on process exit.
Keep the lab folder private. Real model calls incur provider usage.

```sh
export LAB="$HOME/.openmausbot-lab"
export OMB_SOURCE="$HOME/.openmausbot-dev"
export OMB_EMBEDDING_DIR="$HOME/.cache/openmausbot/bge-small-zh-v1.5/75c43b069aac4d136ba6bc1122f995fedcfd2781"
node examples/workspace-lab/setup.mjs
node examples/workspace-lab/start.mjs
```

Setup requires a new folder. Reuse `start.mjs` for subsequent starts. Once
the workspaces are ready, use another terminal with the same LAB variable.

```sh
export LAB="$HOME/.openmausbot-lab"
node examples/workspace-lab/publish.mjs
node examples/workspace-lab/search.mjs
node examples/workspace-lab/run.mjs --followups
node examples/workspace-lab/summary.mjs
```

Publishing scans the installed Skills and MCP schemas, adds the model's
suggested description, enables a read-only initial lookup and stars three
agents on the two owner clients. Two tools can append records in the lab,
one for public reports and one for public calendar events. The remaining
tools only read. The six follow-ups check owner identity. The primary run
uses new threads with up to four concurrent requests and sequential writes
and readbacks. To repeat the reported warm-up, use 19670 for a greeting,
a private bookmark question, the Japan hotel question and the northbound
bus question before running the suite. New threads share recall.

`results` stores receipts and responses so restarting the command reuses
sent tasks. For an independent run choose a fresh LAB folder and stop the
previous servers. `search.json` records 60 ranked queries. `summary.json`
joins task IDs with assignment roots and activity records. Operation logs
are matched by provider and time window and may overlap across concurrent
tasks. The route check requires the expected provider set. B and C skip
directory searches and listings. D must search. Private denials require
discovery without delegation. Evaluate the actual final text against the
criterion, and inspect the two written records before scoring correctness.
