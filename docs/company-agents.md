# Company agents on a self-hosted server

An employee keeps their default MausBot (the Personal Agent) on their computer.
In a private conversation started by the employee, `list_bots` also fetches the
company directory. The Personal Agent can ask one of those bots a text question
with `coordinate_bots`. The answer resumes the original conversation. Ordinary
chat takes no directory request unless the agent calls `list_bots`.

## Try it on one computer

On macOS, open [start.command](../examples/company/start.command) or run
`pnpm demo:company` from the checkout and visit [the local demo](http://127.0.0.1:4180).
Use Node 24, the repository dependencies, Swift command line tools and the
macOS Simplified Chinese sentence embedding. Set `OMB_DEMO_PORT` to change
the browser port. Ctrl-C closes both temporary servers and clears demo data.

The example launches a separate browser UI on loopback and provisions a
fixture employee session automatically. Use synthetic questions. Anyone
using this local demo has the same sample account and publication controls.

- Type `hello` to see a local reply. The three example cards send a question.
  Click a service in the sidebar to edit an example before sending it.
- Expand **协作记录** to inspect the request, handoff receipt, tool and reply.
  Click **企业服务已连接** to unpublish and republish a service. The demo
  writes the server directory and reads it back through the employee link.
- **本地语义匹配** runs a local chat-completions adapter with Chinese
  sentence embeddings, character pairs and sample phrases. Handbook entries,
  flight schedules and the bilingual phrasebook are synthetic read-only MCP data.
- **Codex 在线** uses the signed-in Codex CLI for routing, general answers
  and translation. Selecting it sends each new message to the model provider
  and uses the account's quota. Translation takes a second model call.
  Each turn is independent. The demo processes one request at a time.

For the isolated integration and sign-in tests, run

```sh
pnpm exec vitest run server/company-agents.e2e.test.ts server/email-signin.test.ts
```

The tests start temporary servers and use a fake model, an HTTP MCP knowledge
base and a simulated email provider. They cover the login script, discovery,
a question returning to the employee's chat, and access changes. Each fixture
removes its own data when it closes.

## Publish services

1. Start a [self-hosted server](self-hosting.md) with a separate data directory
   from the employee app. Set up [email sign-in](self-hosting.md#sign-in-with-your-email).
   Give employees member access with `signIn.members` and reserve `signIn.admins`
   for administrators. The sign-in list also grants regular web sign-in to this
   server. Review which bots and shared chats are visible to members.
2. On a shared host set `OMB_LOOPBACK_TRUST=service`. Use HTTPS between computers.
   For an internal mail relay configure `OMB_SIGNIN_SMTP_URL` and
   `OMB_SIGNIN_SMTP_FROM`. The default email service uses the OpenMausBot control plane.
3. Create a dedicated bot for each service. Choose a provider with one-shot
   `generateText` support (Claude or OpenAI Chat), configure its instructions
   and member visibility, and get its ID from `openmausbot bots`.
4. Save an array in `company-services.json` under the server's `OMB_DATA_DIR`
   (default `~/.openmausbot`). Replace the sample IDs with the bot IDs.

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
A service runs a fresh text generation using the bot's instructions and model.
It has no chat history, agent tools or files. The server books usage against
the bot and caller email. The question and reply stay out of the bot's shared
chat. Model and MCP providers receive the inputs required for their calls.

For `lookup`, enable the named HTTP or SSE MCP server on the published bot
and allow that tool in the bot's tool scope. The tool must advertise
`annotations.readOnlyHint: true`, accept `{"query": "employee question"}` and
return text. The host runs that tool once before generation. Use a trusted
MCP service with a read-only account limited to data every viewer may access.
The MCP call uses the bot's connection, so it shares that account's data access.

## Connect a Personal Agent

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
