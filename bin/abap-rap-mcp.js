#!/usr/bin/env node

// abap-rap-mcp — primary MCP server & CLI entry point.
// Keeping this as an in-process import lets stdio MCP own stdin/stdout directly.

const { main } = await import('../dist/cli.js');
process.exitCode = await main(process.argv.slice(2));
