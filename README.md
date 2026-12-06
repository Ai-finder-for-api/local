# Local File MCP

A small local MCP server with three tools for UTF-8 text files:

- `file_read` reads a file.
- `file_write` creates a file. It refuses to overwrite an existing file unless `overwrite` is `true`.
- `file_edit` replaces one exact text match and stops if the match is missing or ambiguous.

All paths are relative to `FILE_MCP_ROOT`. Absolute paths, path traversal, and symlinks that resolve outside that directory are rejected. The root defaults to the process working directory; set it explicitly in the MCP host configuration.

## Requirements

- Node.js 20 or newer
- npm

## Install

From this folder, run:

```powershell
npm install
```

The server uses the official MCP TypeScript SDK's JavaScript API and stdio transport. The SDK requires Node.js 20 or newer.

## Configure a host

Add an MCP server entry to the host's MCP configuration. Change `FILE_MCP_ROOT` to the directory you want the tools to access:

```json
{
  "mcpServers": {
    "local-files": {
      "command": "node",
      "args": ["C:\\Users\\Yash\\Documents\\Codex\\2026-12-06\\cr\\outputs\\local-file-mcp\\server.mjs"],
      "env": {
        "FILE_MCP_ROOT": "C:\\Users\\Yash\\Documents\\Codex\\2026-12-06\\cr"
      }
    }
  }
}
```

The host launches the server as a local child process over stdio. The process waits for the host to send MCP requests; protocol traffic stays on stdout and the startup message goes to stderr.

## Tool examples

- Read: `file_read({"path":"README.md"})`
- Create: `file_write({"path":"notes/todo.md","content":"First item"})`
- Replace a unique snippet: `file_edit({"path":"notes/todo.md","old_text":"First item","new_text":"Done"})`
- Intentionally replace a whole file: call `file_write` with `"overwrite":true`.
