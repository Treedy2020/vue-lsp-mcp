# Vue LSP MCP Server

A Model Context Protocol (MCP) server that provides Vue.js code intelligence using **Volar** (`@vue/language-server`).

## Features

*   **Vue SFC Support**: Intelligent analysis of `.vue` files (Template, Script, Style).
*   **Hybrid Mode**: Supports TypeScript files in Vue projects.
*   **LSP Features**: Hover, Definition, Completion, etc.

## Installation

```bash
npm install -g @treedy/vue-lsp-mcp
```

## Usage

Run via command line (stdio):

```bash
vue-lsp-mcp
```

Or via npx:

```bash
npx @treedy/vue-lsp-mcp
```

## Requirements

Requires a Vue project with `typescript` and `vue` installed in `node_modules`.
