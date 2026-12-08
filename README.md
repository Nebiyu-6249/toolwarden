# toolwarden

Information-flow control for TypeScript AI agents. toolwarden labels every value that enters an agent from a tool, tracks those labels through the agent loop, and checks each tool call against a deterministic policy before it runs. Prompt-injected content can then no longer decide what the agent does or where your data goes.

**Status:** under development. Nothing is published yet, and the API is not usable.

The design, threat model and planned API are in [docs/DESIGN.md](docs/DESIGN.md).

## License

[MIT](LICENSE)
