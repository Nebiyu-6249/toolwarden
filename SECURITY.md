# Security policy

toolwarden is a security library, so reports of weaknesses are welcome.

## Supported versions

| Version | Supported |
| --- | --- |
| 0.1.x | Yes, once released |
| 0.0.x | No (development only, not published) |

While toolwarden is at 0.x, only the latest minor release line receives security fixes.

## Reporting a vulnerability

Please do not open a public issue, pull request or discussion for a vulnerability.

Report it privately through GitHub private vulnerability reporting:

1. Open the repository on GitHub and go to the **Security** tab.
2. Choose **Report a vulnerability**.
3. Describe what you found, how to reproduce it, and which guarantee in the [threat model](docs/THREAT-MODEL.md) it breaks, if any.

You can expect an acknowledgment within 7 days. Once the issue is confirmed, a fix and a GitHub security advisory are prepared privately. You will be credited in the advisory unless you ask not to be.

## Scope

In scope: anything that breaks a guarantee listed in the [threat model](docs/THREAT-MODEL.md), for example:

- a way to forge or reuse a label or a reference token
- a tool call that runs although a configured policy denies it
- a missing audit record
- a crash or hang that a model or tool output can trigger

Out of scope: the limitations the threat model lists as not guaranteed, such as implicit flows, denial side channels and wrong labels declared by the developer. Reports that show one of these is worse than described are still welcome.
