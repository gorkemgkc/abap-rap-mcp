#!/usr/bin/env node

// CLI alias of abap-rap-mcp. Exposes the same command set.

const { main } = await import('../dist/cli.js');
process.exitCode = await main(process.argv.slice(2));
