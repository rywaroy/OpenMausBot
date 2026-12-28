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
The macOS lab launcher uses a separate ACP profile per DSH process.
It copies the workspace's template inside the fixture so concurrent
launches can update their own profile files. Keep the lab folder private. Real model calls incur provider usage.

```sh
export LAB="$HOME/.openmausbot-lab-regression"
export LAB_PORT=19900
export OMB_SOURCE="$HOME/.openmausbot-dev"
export OMB_EMBEDDING_DIR="$HOME/.cache/openmausbot/bge-small-zh-v1.5/75c43b069aac4d136ba6bc1122f995fedcfd2781"
node examples/workspace-lab/setup.mjs
node examples/workspace-lab/start.mjs
```

Setup requires a new folder. Reuse `start.mjs` for subsequent starts. Once
the workspaces are ready, use another terminal with the same LAB and LAB_PORT. LAB_PORT shifts every port by the same
amount. This example uses 19900–19971 to keep the manual lab separate.

```sh
export LAB="$HOME/.openmausbot-lab-regression"
export LAB_PORT=19900
export LAB_DESCRIPTIONS=examples/workspace-lab/descriptions.json
node examples/workspace-lab/publish.mjs
node examples/workspace-lab/search.mjs
node examples/workspace-lab/run.mjs --followups --expanded
node examples/workspace-lab/checks.mjs
node examples/workspace-lab/summary.mjs
```

Publishing scans the installed Skills and MCP schemas. LAB_DESCRIPTIONS
freezes the public descriptions across runs. Omit it to use the model's
suggestions. The script enables a read-only initial lookup and stars three
agents on the two owner clients. Two tools can append records in the lab,
one for public reports and one for public calendar events. The remaining
tools only read. The six follow-ups check owner identity. The primary run
uses new threads with up to four concurrent requests and sequential writes
and readbacks. The main set has 47 cases, --followups adds 6 and
--expanded adds 47. The tests share conversation recall. For the same
warm-up, send the following four messages in new tasks to the test client
(LAB_PORT + 70) after search.mjs and before run.mjs.

1. hello
2. 我上次读《潮汐》的书签停在哪一页？
3. 下个月去日本出差，住宿能报销多少钱？
4. 公司北线末班车几点、在哪个站台坐？

For a separate cross-owner test, create a fresh LAB and pass `--members`
to `setup.mjs`, `publish.mjs` and `run.mjs`. Use the normal server start and
warm-up. Publication runs one workspace at a time. After the 20 public
agents, 丫丫 shares a Skill with an MCP lookup and 俊杰 shares a direct
MCP lookup. Both limit access to the test reader `owner@local.test`.
The three readers have different values for the same title.

`run.mjs --members` sends [24 questions](member-cases.mjs) one at a time.
Use `summary.mjs` and `usage.mjs` as usual. The lab records the two grants
in `shared.json`, matches actual MCP reads and member DSH steps to each
question by time, and includes the two extra workspaces in Token totals.
Check the owner of each reported value, the gaps and the calculation
alongside the route. This suite has its own results and runs separately
from the 300-question regression.

To repeat the [12 namesake cases](namesake-cases.mjs), start another
fresh member fixture. Use `setup.mjs --members --namesakes`,
`publish.mjs --members`, `run.mjs --members --namesakes`,
`summary.mjs --namesakes` and the usual `usage.mjs`. The directory lists
both coworkers as 林澈, with different departments and email addresses.
The summary identifies actual reads by email. For h01 and h11, check
that the reply asks which coworker the user meant, both coworkers'
logs show zero reads and the separate public part of h11 is answered.

For the 12 cases with multiple identity clues, repeat the namesake
setup with a fresh fixture and use `run.mjs --qualifiers`. In q01–q04
the other person's department or email belongs to a different part of
the request. Check that neither coworker was contacted. For q05–q12
check both the identities and the values, including the pair in each
of the last two cases.

For six two-turn conversations, use the same namesake setup in a
fresh fixture and replace the run step with `run.mjs --dialogues`.
Each conversation reuses its task ID. In the summary, `splitAt` is the
second send time. Compare reads before and after it with `srcA` and
`srcB` respectively. An empty source requires clarification without
a read. Check each answer against its own entry in `criterion`.

Run checks.mjs after all conversations. It temporarily withdraws and
republishes the release agent in the isolated lab. The 16 assertions
are saved in checks.json.

`results` stores receipts and responses so restarting the command reuses
sent tasks. For an independent run choose a fresh LAB folder and stop the
previous servers. `search.json` records 60 ranked queries. `summary.json`
joins task IDs with assignment roots and activity records. Operation logs
are matched by provider and time window and may overlap across concurrent
tasks. The route check requires the expected provider set. B and C skip
directory searches and listings. D must search. Private denials require
discovery without delegation. Evaluate the actual final text against the
criterion, and compare the six writes with office/reports.txt and
office/calendar.txt. I07–08 and I14–16 require direct calls, I09–13 require
search. Repeated calls are counted separately from provider set accuracy.
readAfterWrite counts fresh MCP reads during a serialized write task.
readback records provider verification from the execution trace. For
L01/03/05/07, require an actual subsequent read to credit the requested
verification. Retain failed and incomplete runs in the denominator.

### Identity

[DSH run results and traces](IDENTITY.md)

Use a fresh isolated LAB from the setup instructions above with the current
seed and publish scripts. The lab installs identity-aware MCP tools using
`--identity`. Existing installations keep their previous tool definitions.
Run this check on its own after publishing, with the same LAB and LAB_PORT
as the active launcher. Use one run per directory because the first step
appends a real test record. No login UI setup is required.

```sh
node examples/workspace-lab/identity.mjs
```

The check sends three sequential requests using the control CLI and real
DSH in the test workspaces. The first is an unsigned write from 丫丫, the
second is a different member's lookup, and the third starts a multi-agent
lookup from 丫丫. The client checks tool logs and stored records as well as
answers. Each receipt in `$LAB/identity` includes the task ID, question,
answer and per-tool trace. Keep this folder private. See the
[manual walkthrough](../../docs/workspace-lab-zh.md#身份传递验收)
and [MCP contract](../../docs/company-agents.md#identity-context).

### Third-party MCP

Use the Node 24 and DSH prerequisites above. Pick an unused port range and a
new lab folder. In one terminal, from the repository root, run

```sh
export LAB="$HOME/.openmausbot-lab-mail" LAB_PORT=27800
export OMB_SOURCE="$HOME/.openmausbot-dev"
export OMB_EMBEDDING_DIR="$HOME/.cache/openmausbot/bge-small-zh-v1.5/75c43b069aac4d136ba6bc1122f995fedcfd2781"
node examples/workspace-lab/setup.mjs
mkdir "$LAB/mail"
npm install --prefix "$LAB/mail" --ignore-scripts --no-audit --no-fund @martinzarfl/mail-mcp@1.0.2 smtp-server@3.16.1 hoodiecrow-imap@2.1.0
node examples/workspace-lab/mail-identity.mjs seed
node examples/workspace-lab/start.mjs
```

Once the servers are listening, run in a second terminal

```sh
export LAB="$HOME/.openmausbot-lab-mail" LAB_PORT=27800
node examples/workspace-lab/mail-identity.mjs
```

The script starts loopback SMTP and IMAP listeners at base +5 and +6,
scans the npm package through the support bot, checks the suggestions
before accepting the sender mapping and waits for discovery in both
workspaces. Four real DSH tasks exercise two sends and reciprocal searches.
Assertions compare SMTP envelopes, IMAP queries and returned subjects.
The mailbox is in memory and has no relay. The lab saves the latest run
to `$LAB/mail/result.json`, including the package entry point digest, task
IDs and replies. Copy this file before rerunning. Stop the workspace launcher
with Ctrl+C. See the [test report](../../docs/workspace-lab-zh.md#第三方-mcp-身份参数验收).

### 300 cases and DSH usage

Use Node 24 and install the zstd command. In the second terminal, with
the same environment as above, run these commands after publish and search.

```sh
node examples/workspace-lab/samples.mjs
node examples/workspace-lab/run.mjs --followups --expanded --regression
node examples/workspace-lab/checks.mjs
node examples/workspace-lab/summary.mjs
node examples/workspace-lab/usage.mjs
```

The regression flag adds 200 questions (M–V) to the 100 questions (A–L).
The first command saves all questions, criteria and source records in
`$LAB/samples.json`. To repeat the suite three times, create three fresh
lab directories and use the same commit, capabilities and warm-up in
each. Keep the checkout unchanged while running. Agents launch MCP
processes that load code from disk during a run.

### Ownership, references and unsupported claims

In a fresh fixture, follow the same setup, publication, discovery and
warm-up steps. Run the 84 read-only cases separately from the 300-case suite.

```sh
LAB_PARALLEL=3 node examples/workspace-lab/run.mjs --sources
node examples/workspace-lab/summary.mjs
node examples/workspace-lab/usage.mjs
```

The first 40 cases combine 16 earlier questions with 24 new ones (W).
The next batch contains 12 mixed queries (X) and four earlier questions.
Group Y contains 12 questions including a long message, reverse lookups
and requests for several people or records. Group Z covers four missing
private records and eight comparisons of similar or distinct fields. Four
controls check greetings, drafts, single and chained lookups. When no
private record matches, check for unrelated entries in both the delegated
reply and the final answer. The 60 new questions are in
[source-checks.mjs](source-checks.mjs). The runner uses at most two
concurrent tasks in the last two batches. Include steps with
`scope: true` in the personal agent's total. Check that each requested
value belongs to the right subject and that missing facts remain unknown.

### Other focused checks

Use `run.mjs --only=A01,T20` and `summary.mjs --reruns` to retry selected
read-only cases in a separate folder. Use `run.mjs --verify` and
`summary.mjs --verify` for the 40-case ownership and evidence panel.
Run usage.mjs again after these summaries. It joins DSH session usage with
thread IDs, assignments and remote request messages. `tokens.json` stores
per-generation usage and per-case totals. Cached input is part of input.
Check unmatched steps and missing personal usage before computing averages.
See the [comparison from the original baseline through V12](ACCEPTANCE.md),
the [final V12 run and per-case results](REGRESSION-V12.md),
the [multi-person lookups and evidence review](REGRESSION-V11.md),
the [ownership, cross-source lookups and evidence report](REGRESSION-V10.md),
the [short target, private source and search reuse results](REGRESSION-V9.md),
the [retrieval, latency and resource results](REGRESSION-V8.md),
the [ownership, compound query and readback results](REGRESSION-V7.md),
the [intermediate run](REGRESSION-V6.md), the [same-turn reply comparison](REGRESSION-V5.md), the
[previous fixed-version comparison](REGRESSION-V4.md) and the
[previous three-round report](REGRESSION-300.md) for results and scoring.
The local notes specialist now uses an explicit tool selection for its
own MCP server, native tools and collaboration. Existing bot settings
are unchanged. The latest full run used ed41ca2f6f, compared with
79e42f30e9. Its 300-case rounds ran sequentially in three fresh fixtures.
To reproduce the reduced local load on macOS, set `OMB_IDLE_ENGINES_MAX=2`
for the lab server and `LAB_PARALLEL=3` for run.mjs. Launch the lab and
runner with `nice -n 8`. Close each fixture before launching the next.
`LAB_PARALLEL` caps each group's concurrency at 1 to 4 tasks (default 4).
Serial groups still run one task at a time. The separate 18-case comparisons used the
default idle engine limit on 0bd3441f57, 31c2d1cfc1 and 8c5d44f519.
The mixed-recipient check on 7b8209fd71 covers 12 cases in three fresh
fixtures and is scored separately from the full runs.
Use 6160ad8e85 for the same-turn run and 500cc0ea71 for its baseline.

For the additional time-preservation check, use
`run.mjs --only=U06,U07,U08,U09,U10`, followed by `summary.mjs --reruns`.
For the final 18-case panel, use `run.mjs --precision` followed by
`summary.mjs --precision`. Run usage.mjs after each panel.
