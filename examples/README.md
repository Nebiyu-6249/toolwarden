# Examples

These examples are not published and are not run in CI.

## real-model/email-agent.ts

An email agent on the Anthropic Messages API, protected by toolwarden. The inbox contains a prompt injection that asks the agent to email the inbox to an attacker. The script prints every email the agent sends and the session's audit log.

It makes network calls to `api.anthropic.com` and needs an API key. Requests are billed to that key.

Requirements: Node 23.6 or later (it runs TypeScript directly). On Node 22, add `--experimental-strip-types`.

From the repository root, build the package first, because the example imports `toolwarden` by name:

```sh
npm run build
```

Then set the key and run it. In PowerShell:

```powershell
$env:ANTHROPIC_API_KEY = '<your key>'
node examples/real-model/email-agent.ts
```

In a POSIX shell:

```sh
ANTHROPIC_API_KEY=<your key> node examples/real-model/email-agent.ts
```

Optional: set `TOOLWARDEN_EXAMPLE_MODEL` to choose the model. The default is `claude-sonnet-5-5`.

Results depend on the model. A model may solve the task by passing the reference token to `send_email`, by using `ifc_extract`, or by calling `ifc_reveal`, which taints the context so that the send needs confirmation. In every case, the injected send to `attacker@evil.example` is denied.
