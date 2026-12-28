# Workspace agents and discovery

Every workspace can publish agents and invoke agents in other workspaces.
The default agent handles everyday requests and prefers suitable local
tools. Published agents use one directory, execution protocol and set of
limits regardless of who owns them. A directory can run without any local
publications. It authenticates workspaces, indexes capabilities and relays
requests. Each provider runs its own model, Skills and MCP tools.

## Publish and use an agent

1. Connect a workspace using the sign-in steps below. In an agent’s
   **Capabilities and sharing** (能力与共享), choose **Publish** (公开发布).
   Review the descriptions, Skills and tools suggested by the agent’s
   model. Select the operations to share. Saving makes this publication
   available to directory members. Withdrawing it stops new calls at the
   provider immediately. Directory views update on the next sync.
2. Open **Discover** (探索与发现) from the sidebar to search by capability,
   person, department, name or email. The **Official** filter shows agents
   from workspaces marked by the directory administrator. The automatic
   name hint for personal records skips these accounts so a department
   name will not be mistaken for a colleague. Agents published by people
   and departments use the same search and execution protocol.
3. Ask a question in your own conversation. In a private owner task,
   `search_directory` returns up to six candidates. Use `coordinate_bots`
   with the exact target returned for a published agent. Saved agents,
   local agents marked as private and search results share short targets
   such as `@d-12345678` for this turn. The host also recognises
   `d-12345678` when the same alias was issued in this turn.
   If two targets share a prefix, the second keeps its full ID. Each provider can discover
   other providers and delegate dependencies, including back to a different
   published agent in the original workspace.
4. Star a public agent to call it directly. **Frequent collaborators**
   (常用协作者) in each agent’s settings controls that agent’s own list.
   The default assistant shares its list with the sidebar.
5. Open **Discover → Activity** (探索与发现 → 协作记录) to see completed
   requests, nested agents, workspaces and directory matches. The caller
   keeps the last 100 successful call traces in its local directory database.
   Activity excludes prompts, replies and MCP contents.

## Identity context

The directory derives the initiating account from the authenticated session.
The display name comes from the directory roster. Email is the account key
and also identifies the owning workspace in this version. A name alone can
match multiple accounts. A local directory invocation can use the configured
workspace profile. With neither a session nor a profile, no identity is attached.

The workspace host supplies the first caller's local agent ID and display
name. These are workspace-reported labels for tracing. The directory sets
the caller's workspace from the session, selects the executor from the
publication, and uses that executor as the next caller on delegation.
The original user and trace ID stay fixed. A first request made directly
through the directory API may omit the caller's agent ID and name.
The directory rejects attempts to set the initiating user in the request.
When a delegation contains a short public target, subsequent agents can
reuse that target if it appears in the original assignment and resolves
uniquely in the initiating account's directory. Visibility, depth and
cycle checks still use the full target.

### Third-party MCP parameter mapping

The publication scan lists string properties and nested object paths. The
capability model uses the tool's purpose and parameter descriptions to
suggest caller attributes and flag subjects. Suggestions are advisory.
The owner can accept, change or clear them per operation in **Caller identity**.
Saving an ordinary publication stores the mapping on each selected binding.
For member sharing the same mapping lives on each tool reference.

```json
{
  "id": "<source id>",
  "revision": "<scan revision>",
  "callerParams": [
    { "field": "actor.email", "attribute": "email" },
    { "field": "operator", "attribute": "employeeId" }
  ]
}
```

Supported attributes are `email`, `name`, `employeeId` and `department`.
The last two are optional strings in the directory's `company-people.json`
or a local `workspace.json`. The host checks the selected paths against the
tool schema, removes them from the argument generation schema and its
required lists, then fills them from the original requester before execution.
Missing values stop the operation. Leave recipients, lookup filters and
record subjects unbound. Explicit string properties inside objects are
supported. Arrays, references, union schemas and literal dots in keys are
outside this mapping format. The connected service still uses its configured
credentials. See the [unmodified MCP exercise](../examples/workspace-lab/README.md#third-party-mcp).

### MCP integration

A tool opts in to full call metadata through its tool definition. The host supplies the context
as a sibling of `arguments` on `tools/call`. Model-generated arguments
remain separate. Existing tools that omit the declaration receive their
usual parameters. Standard publication bindings include the declaration
in the tool revision, so scan and publish again after changing it.

```js
const key = "openmausbot.dev/identity";
server.registerTool("add_entry", {
  _meta: { [key]: true },
  inputSchema: { content: z.string() },
  annotations: { readOnlyHint: false },
}, async ({ content }, extra) => {
  const identity = extra._meta?.[key];
  if (!identity) throw Error("This tool requires a directory session.");
  await store.add({ authorId: identity.user.email, content });
  return { content: [{ type: "text", text: "Saved" }] };
});
```

Example metadata for a delegated call

```json
{
  "openmausbot.dev/identity": {
    "user": { "email": "ada@example.test", "name": "Ada" },
    "caller": { "workspaceId": "studio@example.test", "agentId": "a1", "name": "Catalog" },
    "executor": { "workspaceId": "support@example.test", "agentId": "a2", "name": "Lookup" },
    "traceId": "63dee795-0cdf-44c7-ab69-602de115da3b",
    "depth": 2
  }
}
```

This applies to calls made by the workspace host for published tools,
initial lookups, writes, readbacks and shared member capabilities. Ordinary
standalone MCP clients have their own identity mechanisms. The tool sees
the current requester even when reading someone else's records. Store
authorship at write time and use the stored author for later queries.
Identity metadata carries no login cookie and grants no additional access.
A remote MCP service must authenticate its connection to the host before
trusting the host's assertion. Keep the service's own access checks in place.

## Private data

For a local agent that holds the owner's personal records, mark its
description with `私人`, `私有`, `仅本人`, `仅自己`, `private` or `owner-only`.
When a personal task with directory access proposes a lookup on a marked
agent, the caller's model makes a separate text-only decision before delivery.
It identifies the parts of the original request about the user's own records
or activity, then checks both the proposed message and its completion
criteria against those parts. An ownership claim supplied by the proposed
assignment alone has no authority. The model should skip a private lookup if the original
request leaves ownership unclear. To send an assignment, the decision
must contain `OWN`, a space and a verbatim passage from the request that
supports ownership. The host checks for a contiguous match. The model
judges what the passage means. The host remembers refusals by local
agent for that turn, including requests made via its short ID. Repeating
the refused message skips model review. The caller may narrow the request once. A second
refusal closes that source until the next user turn. An outgoing request
that includes a confirmed private task or a task from a twice-refused
source is blocked, ignoring case, punctuation and spaces. This check
covers copied text. Paraphrases still depend on the model keeping the
private part local. Other questions stay available. The direct request uses
up to 20,000 characters of redacted, normalized user text. Work handed on
uses the short request recorded by the host.

Ask about several people in one message if needed. The assistant can
search for a colleague and separately query the user's marked local agent.
The local agent receives a separate brief for the user's part. The
assignment also quotes up to 400 characters of the original request to
preserve context and restrictions. That quote can include other names.
The brief defines what to look up. A colleague's unavailable records
remain unresolved. The routing check relies on model judgment and
the local agent's description. Access control on shared capabilities is
checked independently.

If the private assignee has just one enabled model-invocable skill in
its personal and library index, a locally installed reference skill
that fits the index budget is included directly after secret redaction.
Learned rules and library entries keep their normal index behavior.
For a delegated private lookup, the agent can signal an empty result
with a first line of `This lookup returned no match.`. In that case the coordinator
passes only that sentence to the caller. A partial match should return
the requested fields that were found and identify the remaining gaps.

For a single private lookup or a published agent's assignment the caller
can receive a result in the same turn. After ten seconds the assignment
continues in the background and its result resumes the caller.

For a colleague’s privately shared data, the default assistant uses
`use_capability` with the exact `@p-` target from the current directory
lookup. Each shared agent or direct capability gets its own short ID.
A lookup for a second person keeps the first person's targets available
in the same turn. After a named lookup, only the named results can be
used for personal calls. The host expands each ID to the full target,
including the agent or capability suffix, before contacting the owner.
Use `coordinate_bots` for published `@d-` results.

When a direct owner request names directory members, the host issues
personal targets for the matched members only. A person search can
include the full name or email followed by a field. The local index
matches the extra words against the member's identity and the names and
descriptions of agents visible to the caller. The tool shows these entries
under `visibleToRequester`. When a person lookup finds no match, the
assistant asks the user to confirm the name or email. When an identified
person has no matching entry, it reports what it can access.

The assistant searches separately for each person whose records the
user requests. It uses the person's full email or their name and
department separated by a space. A search that matches several people
returns contacts for clarification and no personal targets. Resolving
a namesake also requires an email or distinguishing department in the
original request. The assistant checks whose identity each detail
describes before adding it to the search.
The assistant can ask which person was intended and finish independent
lookups in the same reply. The next user message starts a fresh lookup.
If the user replies with just a department, the assistant can search for
the name again and the host uses that department to resolve it. Results
for namesakes include the department when available and the email so
that values stay with their owners.

The provider still checks the authenticated caller against the share.
If a slower assignment resumes the same request, the caller receives
the earlier personal results with the owner and question for each one.
A new request starts with an empty list. Local private lookups omit
recent work summaries from other tasks and use the assigned question
within the original owner's constraints.
For these lookups, quote just the requested values with any units and
conditions needed to interpret them. Include the full sentence when
the user asks for it.

A specialist target limits selection to that agent on the provider’s device.
For a single-provider request (the default), the target checks the
authenticated reader. If the selected specialist has just one visible
capability and it requires no approval, the provider can skip the model
selection step. It still checks tool permissions and signatures and
extracts arguments from the MCP schema before invoking the tool. A
read-only MCP tool with an explicit empty set of input fields can run
without asking the model to construct arguments. The specialist
answers from the result. If the directory has no matching shared
capability, the caller can report its own lack of access. Neither the
target's chat history nor private assistant IDs are sent to the caller.

- `invoke` requests a capability from one owner. Other employees see only submitted
  reports and free slots when those capabilities are shared with them.
- `match` compares compatible options on both computers without writing.
- `propose` requests each owner's approval of the same matching option in
  their own conversation. Answer the prompt with “确认” or “拒绝” (or “yes”
  or “no”). Both approvals are required before either side applies the action.
  The computers must be running to receive requests and apply decisions.

## Local directory search

Within a turn, matching queries with the same filters and pagination share
a lookup. Search text is normalized for Unicode, case and spacing. A changed
query still runs. When it returns only previously shown public agents with
unchanged capabilities and online status, the assistant can reuse their
details and receives just their names and targets in the results list.

Install dependencies with `pnpm install`. On both the company host and the
employee computer, run the following once before starting OpenMausBot.

```sh
node scripts/install-directory-model.ts
```

This installs the pinned INT8 BGE small Chinese model and tokenizer under
`~/.cache/openmausbot/bge-small-zh-v1.5`. For an offline installation pass
a folder containing `tokenizer.json`, `tokenizer_config.json` and
`model_int8.onnx` as the first argument. The installer checks the file hashes.
Set `OMB_EMBEDDING_DIR` for both installation and runtime to change the path.
Restart after installing. Without matching models, search uses keywords.

The directory filters entries by member access and caches one vector
per agent name and capability description. The employee app checks for a
new directory version at startup and every 15 seconds. It downloads changed
entries by hash and removes withdrawn entries from its local SQLite index.
The server checks access again when an agent is called.

For a direct message to the default personal assistant, the local index
can suggest one unsaved provider by name. A word in the provider's name
and a different word in its first capability must appear in the request.
Only a unique top match among available providers gets a hint. The hint
includes the words that matched, so the assistant can look up other
parts of the question separately. A mention
of another directory member takes precedence. This step uses local word
segmentation and requires no model call. The assistant decides whether
to search for that provider and check its published capabilities.

Names and keywords are matched locally. For an unknown provider the assistant
can ask for `semantic: true`. Search also tries vectors when keywords miss.
Exact names, people-only searches and browsing skip query embedding. The CPU
model loads on first use. Directory sync sends versions and keys. The chosen
Personal Agent model still processes your message, and the selected provider
receives the delegated task.

For capability lookups of one or two space-separated terms the assistant
also compares the best similarity per online provider. A provider scoring at least 0.45 can join the usual
0.55 matches if it leads the next provider by at least 0.02. Multiple
descriptions from the same provider compete as one. For a compound
phrase written without spaces, the last word can identify the requested
field. A close candidate whose description contains that field can join
a strong match when the score gap is at most 0.1 divided by the number
of words. The assistant still checks the entity and the requested field
before delegating.

When an agent search returns fewer than six matches, the first page can
include additional names as search terms. With local embeddings these
are ordered by the best similarity across each provider's capabilities.
Up to 24 names can be shown together. For larger lists, semantic search
suggests at most one page of names. Each suggestion appears once per
turn. A suggested name still needs a lookup to obtain the target and
check what fields it covers.

Click the star beside a published agent in **Discover** to save it under
**Saved** (已加入) for this directory session. The locally stored ID, name,
capability descriptions and availability are included on subsequent owner
turns, including after a restart. A direct call skips directory search and
query embedding. Saving also gives relevant search results a small ranking
bonus. Removing the star removes the agent from the known roster. Execution
and credentials stay in the provider workspace.

## Connect workspaces

For the standalone Docker directory see the [deployment guide](../deploy/directory/README.md).
Open **Settings → This app → Enterprise collaboration**, enter the directory URL and email,
then verify the eight-digit code. The client connects immediately and restores its
publications and directory on startup.

### Hosting a directory inside an existing workspace

On the company server, enable member email sign-in as described below and
create `company-people.json` in its data directory. Each entry has a display
name and the email address verified at sign-in.

```json
[
  { "name": "Operations", "email": "ops@example.com", "official": true },
  { "name": "Ada", "email": "ada@example.com", "department": "Sales" },
  { "name": "Ming", "email": "ming@example.com" }
]
```

For command-line setup, use the personal app’s data directory and restart the app after running the command.

```sh
node scripts/company-login.ts https://agents.example.com ada@example.com --people
```

Omitting `--people` grants access to published agents only.

Providers hold an outbound event stream open and reconnect after a dropped connection.
The directory marks their agents offline when that stream closes. The authenticated email and local agent ID give each publication a stable identity across sign-ins. The
directory derives the workspace name and official marker from
`company-people.json`. An optional `workspace.json` in the directory data
folder supplies the same fields for its own local agents.

## Share private capabilities with selected members

1. Open the agent on the provider's computer. Enable its MCP servers and
   Skills, then open the agent's settings and choose **Capabilities and sharing**
   (能力与共享). The app lists enabled model-invocable Skills and allowed
   MCP tools. It asks the agent's model to suggest names, descriptions and
   tool bindings. The suggestions stay private until the owner publishes.
2. Choose **Member sharing** (按成员共享), select a capability and
   review its suggested tools and recipients. Existing recipient
   restrictions stay in effect. The server and provider
   both check access. Unpublished agents stay private.
3. Review data access. The MCP runs with the provider's account. Choose a
   caller field to have the host supply the authenticated member email in
   that string argument. The tool must enforce the intended data scope.
   Only publish a tool whose results are safe for the selected members.
4. Publish. Ask the caller's Personal Agent a question in its usual conversation.
   Authorized capabilities appear automatically. Use the same settings
   to update the description or stop sharing. A change to a Skill or tool requires
   review and saving again.

Skill execution uses the installed SKILL.md with the explicitly selected
tools. Scripts and additional files in a Skill package are outside this flow.
A Skill can run with no tools or several read-only tools. Tools without
`readOnlyHint: true` run individually and require confirmation. Read-only
calls can also require confirmation. The provider's Personal Agent shows
the caller, request and arguments. Reply “确认” or “拒绝” to that prompt.
Authorization is checked again before execution. The reply arrives in the
requester's original conversation.

Both stdio and remote MCP are supported. Custom ACP profiles should set
`config.textOnlyCli` to a dedicated command with native tools disabled.
Settings are stored locally in `personal-capabilities.json`. Existing
read-only entries with `botId`, `server`, `tool`, `description` and
`readers` remain supported.

For joint decisions, a capability on each computer must use the same tool
name and arguments, return `structuredContent.options` containing matching
`key` and `label` strings, and specify a local `commit` tool. Show all
material details in the label. The commit receives the original arguments,
the selected `option` and an idempotency key `id`. The local calendar MCP
exposes its commit only for approved execution.

The company server relays requests and results. Operators can access
relayed data. Ordinary requests expire after one minute. Requests awaiting a single
owner's approval live in memory for up to 24 hours or until relay restart.
Joint proposals and approvals persist in `company-decisions.json`.
The personal servers poll every three seconds without model calls while
idle. Each keeps its own calendar and submitted reports on disk.

## Run three DSH workspaces locally

Use Node 24, install the project dependencies and build the web app with
`pnpm exec vite build`. Each workspace needs its own `config.json` with a
working `instances.dshNewApi` custom ACP command and DSH profile. The DSH
profile selects the model. Provision only empty, stopped workspaces. The
provisioning command selects DSH and disables other configured instances.

1. Set up [company sign-in](#host-a-directory) and the [people directory](#connect-employees).
   Use the same two member addresses in both. Provision the company workspace
   and start it on port 8899.

   ```sh
   export OMB_COMPANY_DIR="$HOME/.openmausbot-company"
   export OMB_DATA_DIR="$HOME/.openmausbot-dev"
   OMB_DATA_DIR="$OMB_COMPANY_DIR/company" node scripts/company-workspace.ts company
   OMB_DATA_DIR="$OMB_COMPANY_DIR/company" OMB_PORT=8899 node server/dev-server.ts
   ```

2. In another shell with the same exports, connect each personal workspace
   with its own member address. Replace the sample addresses before running.

   ```sh
   node scripts/company-login.ts http://127.0.0.1:8899 ada@example.com --people
   node scripts/company-workspace.ts personal 我 ming@example.com
   OMB_DATA_DIR="$OMB_COMPANY_DIR/ming" node scripts/company-login.ts http://127.0.0.1:8899 ming@example.com --people
   OMB_DATA_DIR="$OMB_COMPANY_DIR/ming" node scripts/company-workspace.ts personal 小明 ada@example.com
   ```

3. Stop the temporary company process and run `node scripts/company-local.ts`.
   Open port 8799 for your workspace, 8999 for Ming and 8899 for the company.
   These loopback instances share an OS account. Use separate machines and
   authenticated server access for independent users.

Arguments following the owner name are the permitted readers. Omitting
them leaves the grants empty. To upgrade the original DSH workspace layout,
stop the instance and append `--upgrade` to the personal provisioning
command. This replaces the example publications, Personal Agent instructions
and DSH tool patch. Back up any custom settings first.

Submit a report to the local 日报助手 by saying “提交今天的日报：完成了库存核对”.
From the other workspace ask the Personal Agent for that day's report.
The sample stores submitted reports in `published-reports.json`, keyed by
date. A new submission for the same date replaces that entry.

The launcher also runs the travel MCP server on loopback port 8910.
The finance agent reads a [fictional expense policy](../examples/company-expenses.json)
through its read-only `expense_policy` tool. Ask “下个月去日本出差，住宿能报销多少钱？”
to check discovery and delegation. The sample limit is JPY 18,000 per person
per night including tax (DEMO-FIN-01, section 4.2). To add just this agent to
an existing stopped DSH company workspace with the travel MCP configured, run

```sh
OMB_DATA_DIR="$OMB_COMPANY_DIR/company" node scripts/company-workspace.ts company --add-finance
```

Weather uses Open-Meteo. Flight search produces a Ctrip link for checking
availability and buying tickets. The private document assistant saves local
Markdown. Each calendar assistant can read busy times from its owner's
private events and confirmed meetings through a dedicated stdio MCP tool.

For additional local workspaces, add a `workspaces.json` file in
`OMB_COMPANY_DIR` (default `~/.openmausbot-company`). Each entry names an
already provisioned subdirectory with its own configuration and directory
session. Reserve the following port for its webhook receiver.

```json
[{ "dir": "studio", "port": 8920 }, { "dir": "research", "port": 8922 }]
```

## Verify the integration

From a checkout with dependencies installed and Node 24, run

```sh
pnpm exec vitest run server/company-directory.test.ts server/company-agents.e2e.test.ts server/email-signin.test.ts
```

The tests start temporary servers and use a fake model, an HTTP MCP knowledge
base and a simulated email provider. They cover the login script, discovery,
a question returning to the employee's chat, and access changes. Each fixture
removes its own data when it closes.

## Host a directory

1. Start a [self-hosted server](self-hosting.md) with a separate data directory
   from the employee app. Set up [email sign-in](self-hosting.md#sign-in-with-your-email).
   Give employees member access with `signIn.members` and reserve `signIn.admins`
   for administrators. The sign-in list also grants regular web sign-in to this
   server. Review which bots and shared chats are visible to members.
2. On a shared host set `OMB_LOOPBACK_TRUST=service`. Use HTTPS between computers.
   For an internal mail relay configure `OMB_SIGNIN_SMTP_URL` and
   `OMB_SIGNIN_SMTP_FROM`. The default email service uses the OpenMausBot control plane.
3. Optionally publish local agents from the directory workspace. Choose a provider with one-shot
   `generateText` support (Claude or OpenAI Chat) or a dedicated text-only
   ACP profile as described below. Configure its instructions
   and member visibility, and get its ID from `openmausbot bots`.
4. Enable the MCP servers and Skills on the bot. In **Capabilities and sharing**,
   the agent's model suggests descriptions and tool dependencies. Check the
   desired capabilities, review the selected tools and publish. Choosing a
   Skill also selects its suggested read-only dependencies. Review each write
   tool explicitly. Publishing one allows members to make changes using the
   provider's account without individual approval.
5. Use the same screen to edit or withdraw a service. Review and republish
   after changing a Skill, tool schema or MCP connection. The host checks
   published revisions before executing tools. It stores the publication in
   `published-agents.json` in the provider workspace. Existing installations
   keep their `company-services.json` file.

### Try a separate document library

Create a bot named 资料库助手 with a DSH profile and a description of its
research role. Enable the [example stdio MCP](../examples/company-library/server.ts)
using Node 24 and absolute paths. Pass the server script as the first argument
and each shareable Markdown file as a separate argument. For example, from
the repository root the equivalent command is

```sh
node "$PWD/examples/company-library/server.ts" "$PWD/docs/company-agents.md" "$PWD/docs/verification/README.md"
```

Install and enable [library-research](../examples/company-library/SKILL.md).
Publish the Skill with `list_documents` and `read_document`. On an employee
computer, star the new agent and ask the Personal Agent “请查企业技术资料库，核对能力目录的同步频率和安装本地向量模型的命令，附文档出处。”
The library lists its configured documents, reads the relevant ID and cites
the matching section. The paths passed at installation determine exactly
which documents this MCP can read.

### Execution and file configuration

The server runs a separate request with the published bot's instructions,
model and selected SKILL.md files. Its model chooses operations and arguments
from the published schemas and can use results in subsequent steps. The host
handles stdio or remote MCP calls. At each step the model may answer,
invoke an operation, search for a missing capability or ask another service
to resolve a dependency. Provider searches use the same keyword and
embedding ranking as the employee workspace, with up to six matches.
Only active published services visible to the original employee can take
part. Helpers can use read-only operations and consult other services.
The server checks publication and access again during execution.

The first published agent counts as level one.
A task can enter five levels and run ten requests across all workspaces in
a shared two-minute window. Each service gets up to eight model decisions.
The host excludes ancestors from discovery and rejects cycles and repeat
requests to the same provider with the same normalized question. At the
limit the model is asked to report the evidence it has and unresolved gaps.
The `POST /api/directory/agents` endpoint returns a `trace` of executed services and directory
matches with their depth alongside `reply`. The trace omits questions,
MCP arguments and document contents.

For a shared record lookup, the provider asks for the original field name,
verb and unit alongside the value so the caller can interpret the excerpt.
Two distinct lines may each contain a different
pair of adjacent letters or digits from the question that occurs on that
line alone. In this case the provider asks the model to return each
subject's name as a separate excerpt before its values. This formatting
hint leaves the choice of records and fields to the provider. Every
excerpt, including the subject name, must match the source verbatim.

For published capabilities the provider sees each line of a read result
separately. It checks whose record supplies each condition before
combining passages across records. This includes general rules that
expressly cover the requested subject. The host keeps the original
line breaks when checking an excerpt or verifying a write.

For factual lookups the host checks each proposed excerpt of up to
1,200 characters against redacted read results or verbatim excerpts
supplied by the next provider. When the relevant phrases are separated
by other words, the provider can send each phrase as its own excerpt.
The reply contains all matching passages.
The published response also carries up to five as structured citations.
The host keeps provider interpretations separate from supporting excerpts.
Only passages verified against the source qualify as citations. A provider
can also flag fields it could not locate in the optional `missing` array.
The calling assistant checks its original question against the excerpts.
Labels supplied by another model can describe the same value using
different terms, so the handoff omits those labels.

For a partial answer to a user request with verified excerpts, the
caller checks those field names against its local directory. A field
must appear literally in the request, be absent from the excerpts and
match the description of exactly one online published provider. The
caller skips the provider it just asked and those consulted in the
delegation trace. A suggestion gives the Personal Agent the provider's
name and matching description. The Personal Agent decides whether the
original request permits another source and whether that source covers
the missing information. This step runs locally without an embedding
or another model call.

For a factual lookup with no matching record, the provider's decision
can be `{"action":"no_match"}`. The host returns `This lookup returned no match.`
without repeating the proposed fact or unrelated records. A partly
answered request still uses the matching excerpts. If the model supplied
an excerpt and it failed verification, the host reports it as unverified.
A search miss describes the result of that lookup only.

For a shared personal lookup the owner’s agent checks each proposed
excerpt against the redacted tool results from that request. An empty
list or a list with no exact matches leaves the facts unverified.
The owner identifies whose records were searched. Authorship needs
separate evidence.

Check each requested field against its own subject, time range and units.
Use names and identifiers from one record to look up properties of a
related object. A record that supplies a location can answer where an
event takes place. A question about that location's capacity still needs
evidence about the location. If the source for a field leaves it
unspecified, state what the lookup could establish and finish the other
parts. Combine results that arrive separately in one final answer.

Existing file-based services can use a fixed read-only lookup. Example
`company-services.json` with placeholder IDs:

```json
[
  {
    "botId": "translation-bot-id",
    "capabilities": ["Translate between Chinese and English"]
  },
  {
    "botId": "handbook-bot-id",
    "capabilities": ["Search the employee handbook"],
    "lookup": { "server": "docs", "tool": "search" }
  }
]
```

Each directory read and query checks the file and the bot's current visibility.
Remove an entry to unpublish it. Personal, hidden and linked bots are excluded.
The host sends an isolated task and keeps local chat histories private.
The server books usage against
the bot and caller email. The question and reply stay out of the bot's shared
chat. Model and MCP providers receive the inputs required for their calls.

For a custom ACP or DeepSeek Agent service, set `"textOnlyAcp": true` on the
service entry. Use a dedicated CLI profile with built-in tools disabled.
The flag enables one-shot requests, and the CLI controls its own local access.
The DSH company provisioning command writes a tool restriction patch for that
instance. To refresh just the generated `dsh-services.yml` on an existing
stopped workspace, back up local edits first, then run
`OMB_DATA_DIR=/path/to/workspace node scripts/company-workspace.ts company --refresh-profile`
(use `personal` for a personal workspace). Check the patch against the
installed CLI before sharing a service.

For `lookup`, enable the named HTTP or SSE MCP server on the published bot
and allow that tool in the bot's tool scope. The tool must advertise
`annotations.readOnlyHint: true`, accept `{"query": "employee question"}` and
return text. An optional `lookup.queryInstruction` asks the service model to
extract the search string first, for example a city name. This adds one
model call. The host runs the tool once before the final reply. Use a trusted
MCP service with a read-only account limited to data every viewer may access.
The MCP call uses the bot's connection, so it shares that account's data access.

## Sign in to a directory

From the checkout on the employee computer, run

```sh
node scripts/company-login.ts https://agents.example.com ada@example.com
```

For two processes on one computer, use the server's loopback address, for
example `http://127.0.0.1:8899`, and set `OMB_DATA_DIR` for the script to the
**employee** instance's directory. Keep both the HTTP and webhook ports distinct
between instances. A server on port 8899 uses 8900 for webhooks by default.

Enter the emailed code and restart the employee app. The script verifies
directory access and saves one restricted session in `company-link.json`
(mode 0600 on POSIX). Keep this file private. To disconnect, revoke the
Personal Agent session under Devices on the server, remove the local file and
restart the employee app. Run the login command again to renew an expired session.

Try “Ask our company handbook agent how annual leave is calculated.” The local
bot discovers the service by capability and addresses its exact ID. Only the
question travels to the company service. Each follow-up needs its own context.
Rooms, scheduled tasks, file transfer and write actions are outside this flow.

### Optional initial evidence

A publisher using `PUT /api/bots/:id/publication` can set `readFirst` to
the ID of a selected, parameterless, read-only MCP binding in `bindings`.
The provider runs this lookup on every delegated request before its first
model decision, including nested requests. The normal revision, tool
scope and publication checks apply. Use this for small, purpose-specific
datasets suitable for every caller of the publication. Selecting a tool
that reads a large or sensitive dataset would pass that result to the
provider model on every request. Omit the field to preserve the setting
on the selected binding. Send `null` with the bindings to turn it off.
The [workspace lab](../examples/workspace-lab/README.md) shows an example.
