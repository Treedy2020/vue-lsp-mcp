#!/usr/bin/env node
/**
 * Vue LSP MCP Server
 *
 * MCP server providing Vue Single File Component intelligence
 * using the official Vue Language Server (Volar).
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import * as path from "path";
import * as fs from "fs";
import { createRequire } from "module";

import {
  createVueLanguageService,
  getQuickInfo as getLspQuickInfo,
  getDefinition as getLspDefinition,
  getImplementation as getLspImplementation,
  getTypeDefinition as getLspTypeDefinition,
  getReferences as getLspReferences,
  getDocumentHighlights as getLspDocumentHighlights,
  getCompletions as getLspCompletions,
  getSignatureHelp as getLspSignatureHelp,
  getPrepareRename as getLspPrepareRename,
  getDiagnostics,
  updateDocument,
  findProjectRoot,
  getFileContent,
  offsetToPosition,
  formatDiagnostic,
  getProjectStatus,
  setActiveWorkspace,
  validateFileWorkspace,
  clearAllConnections,
  resolveFilePath,
  getInlayHints,
  getSemanticTokens,
  getSelectionRanges as getLspSelectionRanges,
  getFoldingRanges as getLspFoldingRanges,
  getDocumentLinks as getLspDocumentLinks,
  getCallHierarchy as getLspCallHierarchy,
  getCodeActions as getLspCodeActions,
  executeCommand as executeLspCommand,
  applyWorkspaceEdit,
} from "./vue-service.js";

// Direct TypeScript service as fallback
import {
  getQuickInfo as getTsQuickInfo,
  getDefinition as getTsDefinition,
  getReferences as getTsReferences,
  getCompletions as getTsCompletions,
  getSignatureHelp as getTsSignatureHelp,
  getDocumentSymbols,
  getRenameLocations,
} from "./ts-vue-service.js";

// Wrapper functions that try LSP first, then fallback to direct TS
async function getQuickInfo(file: string, line: number, column: number) {
  // Resolve and validate path
  const { absPath, error } = resolveFilePath(file);
  if (error || !absPath) throw new Error(error || "Invalid path");

  // Try LSP first
  const lspResult = await getLspQuickInfo(absPath, line, column);
  if (lspResult && lspResult.contents) {
    return lspResult;
  }
  // Fallback to direct TS service
  return getTsQuickInfo(absPath, line, column);
}

async function getDefinition(file: string, line: number, column: number) {
  const { absPath, error } = resolveFilePath(file);
  if (error || !absPath) throw new Error(error || "Invalid path");

  const lspResult = await getLspDefinition(absPath, line, column);
  if (lspResult && lspResult.length > 0) {
    return lspResult;
  }
  return getTsDefinition(absPath, line, column);
}

async function getImplementation(file: string, line: number, column: number) {
  const { absPath, error } = resolveFilePath(file);
  if (error || !absPath) throw new Error(error || "Invalid path");
  return getLspImplementation(absPath, line, column);
}

async function getTypeDefinition(file: string, line: number, column: number) {
  const { absPath, error } = resolveFilePath(file);
  if (error || !absPath) throw new Error(error || "Invalid path");
  return getLspTypeDefinition(absPath, line, column);
}

async function getReferences(file: string, line: number, column: number) {
  const { absPath, error } = resolveFilePath(file);
  if (error || !absPath) throw new Error(error || "Invalid path");

  const lspResult = await getLspReferences(absPath, line, column);
  if (lspResult && lspResult.length > 0) {
    return lspResult;
  }
  return getTsReferences(absPath, line, column);
}

async function getDocumentHighlights(file: string, line: number, column: number) {
  const { absPath, error } = resolveFilePath(file);
  if (error || !absPath) throw new Error(error || "Invalid path");
  return getLspDocumentHighlights(absPath, line, column);
}

async function getCompletions(file: string, line: number, column: number, limit: number = 20) {
  const { absPath, error } = resolveFilePath(file);
  if (error || !absPath) throw new Error(error || "Invalid path");

  const lspResult = await getLspCompletions(absPath, line, column, limit);
  if (lspResult && lspResult.items && lspResult.items.length > 0) {
    return lspResult;
  }
  return getTsCompletions(absPath, line, column, limit);
}

async function getSignatureHelp(file: string, line: number, column: number) {
  const { absPath, error } = resolveFilePath(file);
  if (error || !absPath) throw new Error(error || "Invalid path");

  const lspResult = await getLspSignatureHelp(absPath, line, column);
  if (lspResult && lspResult.signatures && lspResult.signatures.length > 0) {
    return lspResult;
  }
  return getTsSignatureHelp(absPath, line, column);
}

function symbolAtPosition(content: string, line: number, column: number): string {
  const lines = content.split("\n");
  if (line < 1 || line > lines.length) return "";
  const text = lines[line - 1] || "";
  if (!text.length) return "";
  const idx = Math.max(0, Math.min(text.length - 1, column - 1));
  const re = /[A-Za-z_][A-Za-z0-9_]*/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    if (match.index <= idx && idx < match.index + match[0].length) {
      return match[0];
    }
  }
  return "";
}

function packageNameFromPath(filePath: string): string | null {
  const normalized = filePath.replace(/\\/g, "/");
  const marker = "/node_modules/";
  const idx = normalized.lastIndexOf(marker);
  if (idx < 0) return null;
  const rest = normalized.slice(idx + marker.length);
  const parts = rest.split("/");
  if (!parts.length) return null;
  if (parts[0].startsWith("@") && parts.length > 1) {
    return `${parts[0]}/${parts[1]}`;
  }
  return parts[0] || null;
}

// Read version from package.json
const require = createRequire(import.meta.url);
const packageJson = require("../package.json");

// Create MCP server
const server = new McpServer({
  name: "vue-lsp-mcp",
  version: packageJson.version,
});

// ============================================================================
// Tool: switch_workspace
// ============================================================================
server.tool(
  "switch_workspace",
  "Switch the active workspace to a new project directory",
  {
    path: z.string().describe("Absolute path to the new project root directory"),
  },
  async ({ path: inputPath }) => {
    try {
      const absPath = path.resolve(inputPath);
      if (!fs.existsSync(absPath) || !fs.statSync(absPath).isDirectory()) {
        return {
          content: [{ type: "text", text: JSON.stringify({ error: "Invalid Path", message: `'${inputPath}' is not a directory.` }) }],
        };
      }

      // Clear all connections
      clearAllConnections();

      // Set new active workspace
      const newWorkspace = setActiveWorkspace(absPath);

      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            success: true,
            message: `Switched active workspace to: ${newWorkspace}`,
            workspace: newWorkspace,
            info: "All previous Vue language server connections have been closed.",
          }),
        }],
      };
    } catch (error) {
      return {
        content: [{ type: "text", text: JSON.stringify({ error: String(error) }) }],
      };
    }
  }
);

// ============================================================================
// Tool: hover
// ============================================================================
server.tool(
  "hover",
  "Get type information and documentation at a specific position in a Vue SFC file",
  {
    file: z.string().describe("Absolute path to the .vue file"),
    line: z.number().int().positive().describe("Line number (1-based)"),
    column: z.number().int().positive().describe("Column number (1-based)"),
  },
  async ({ file, line, column }) => {
    try {
      const info = await getQuickInfo(file, line, column);
      if (!info) {
        return {
          content: [{ type: "text", text: JSON.stringify({ error: "No information available at this position" }) }],
        };
      }

      return {
        content: [{
          type: "text",
          text: JSON.stringify(info),
        }],
      };
    } catch (error) {
      return {
        content: [{ type: "text", text: JSON.stringify({ error: String(error) }) }],
      };
    }
  }
);

// ============================================================================
// Tool: definition
// ============================================================================
server.tool(
  "definition",
  "Go to definition of a symbol at a specific position in a Vue SFC file",
  {
    file: z.string().describe("Absolute path to the .vue file"),
    line: z.number().int().positive().describe("Line number (1-based)"),
    column: z.number().int().positive().describe("Column number (1-based)"),
  },
  async ({ file, line, column }) => {
    try {
      const definitions = await getDefinition(file, line, column);
      if (!definitions || definitions.length === 0) {
        return {
          content: [{ type: "text", text: JSON.stringify({ error: "No definition found" }) }],
        };
      }

      return {
        content: [{
          type: "text",
          text: JSON.stringify(definitions.length === 1 ? definitions[0] : definitions),
        }],
      };
    } catch (error) {
      return {
        content: [{ type: "text", text: JSON.stringify({ error: String(error) }) }],
      };
    }
  }
);

// ============================================================================
// Tool: implementation
// ============================================================================
server.tool(
  "implementation",
  "Go to implementation of a symbol at a specific position in a Vue SFC file",
  {
    file: z.string().describe("Path to the .vue file (absolute or relative to active workspace)"),
    line: z.number().int().positive().describe("Line number (1-based)"),
    column: z.number().int().positive().describe("Column number (1-based)"),
  },
  async ({ file, line, column }) => {
    try {
      const implementations = await getImplementation(file, line, column);
      if (!implementations || implementations.length === 0) {
        return {
          content: [{ type: "text", text: JSON.stringify({ error: "No implementation found" }) }],
        };
      }
      return {
        content: [{
          type: "text",
          text: JSON.stringify(implementations.length === 1 ? implementations[0] : implementations),
        }],
      };
    } catch (error) {
      const message = String(error);
      if (message.includes("Method not found") || message.includes("implementation")) {
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              error: "NOT_IMPLEMENTED",
              error_code: "NOT_IMPLEMENTED",
              message: "Vue backend does not expose implementation in this environment.",
              next_step: "Use definition/references or switch to TypeScript backend for this feature.",
              install_commands: [],
              missing_packages: [],
              strict_mode: true,
            }),
          }],
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify({ error: message }) }],
      };
    }
  }
);

// ============================================================================
// Tool: type_definition
// ============================================================================
server.tool(
  "type_definition",
  "Go to type definition of a symbol at a specific position in a Vue SFC file",
  {
    file: z.string().describe("Path to the .vue file (absolute or relative to active workspace)"),
    line: z.number().int().positive().describe("Line number (1-based)"),
    column: z.number().int().positive().describe("Column number (1-based)"),
  },
  async ({ file, line, column }) => {
    try {
      const typeDefinitions = await getTypeDefinition(file, line, column);
      if (!typeDefinitions || typeDefinitions.length === 0) {
        return {
          content: [{ type: "text", text: JSON.stringify({ error: "No type definition found" }) }],
        };
      }
      return {
        content: [{
          type: "text",
          text: JSON.stringify(typeDefinitions.length === 1 ? typeDefinitions[0] : typeDefinitions),
        }],
      };
    } catch (error) {
      const message = String(error);
      if (message.includes("Method not found") || message.includes("typeDefinition")) {
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              error: "NOT_IMPLEMENTED",
              error_code: "NOT_IMPLEMENTED",
              message: "Vue backend does not expose type_definition in this environment.",
              next_step: "Use hover/definition or switch to TypeScript backend for this feature.",
              install_commands: [],
              missing_packages: [],
              strict_mode: true,
            }),
          }],
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify({ error: message }) }],
      };
    }
  }
);

// ============================================================================
// Tool: references
// ============================================================================
server.tool(
  "references",
  "Find all references to a symbol at a specific position in a Vue SFC file",
  {
    file: z.string().describe("Absolute path to the .vue file"),
    line: z.number().int().positive().describe("Line number (1-based)"),
    column: z.number().int().positive().describe("Column number (1-based)"),
  },
  async ({ file, line, column }) => {
    try {
      const refs = await getReferences(file, line, column);
      return {
        content: [{
          type: "text",
          text: JSON.stringify({ references: refs, count: refs.length }),
        }],
      };
    } catch (error) {
      return {
        content: [{ type: "text", text: JSON.stringify({ error: String(error) }) }],
      };
    }
  }
);

// ============================================================================
// Tool: call_hierarchy
// ============================================================================
server.tool(
  "call_hierarchy",
  "Get incoming/outgoing call hierarchy for symbol at a specific position in a Vue SFC file",
  {
    file: z.string().describe("Path to the .vue file (absolute or relative to active workspace)"),
    line: z.number().int().positive().describe("Line number (1-based)"),
    column: z.number().int().positive().describe("Column number (1-based)"),
    direction: z.enum(["incoming", "outgoing", "both"]).default("both").optional()
      .describe("Call hierarchy direction to include"),
  },
  async ({ file, line, column, direction }) => {
    try {
      const { absPath, error } = resolveFilePath(file);
      if (error || !absPath) {
        return { content: [{ type: "text", text: error || "Invalid path" }] };
      }
      const result = await getLspCallHierarchy(absPath, line, column, direction || "both");
      if (!result.count) {
        return {
          content: [{ type: "text", text: JSON.stringify({ error: "No call hierarchy found", ...result }) }],
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
      };
    } catch (error) {
      const message = String(error);
      if (message.includes("Method not found") || message.includes("callHierarchy")) {
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              error: "NOT_IMPLEMENTED",
              error_code: "NOT_IMPLEMENTED",
              message: "Vue backend does not expose call_hierarchy in this environment.",
              next_step: "Use references/definition or switch to TypeScript backend for call_hierarchy.",
              install_commands: [],
              missing_packages: [],
              strict_mode: true,
            }),
          }],
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify({ error: message }) }],
      };
    }
  }
);

// ============================================================================
// Tool: document_highlight
// ============================================================================
server.tool(
  "document_highlight",
  "Find symbol highlights in current Vue document at a specific position",
  {
    file: z.string().describe("Path to the .vue file (absolute or relative to active workspace)"),
    line: z.number().int().positive().describe("Line number (1-based)"),
    column: z.number().int().positive().describe("Column number (1-based)"),
  },
  async ({ file, line, column }) => {
    try {
      const highlights = await getDocumentHighlights(file, line, column);
      return {
        content: [{
          type: "text",
          text: JSON.stringify({ highlights, count: highlights.length }),
        }],
      };
    } catch (error) {
      const message = String(error);
      if (message.includes("Method not found") || message.includes("documentHighlight")) {
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              error: "NOT_IMPLEMENTED",
              error_code: "NOT_IMPLEMENTED",
              message: "Vue backend does not expose document_highlight in this environment.",
              next_step: "Use references as fallback for symbol occurrences.",
              install_commands: [],
              missing_packages: [],
              strict_mode: true,
            }),
          }],
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify({ error: message }) }],
      };
    }
  }
);

// ============================================================================
// Tool: completions
// ============================================================================
server.tool(
  "completions",
  "Get code completion suggestions at a specific position in a Vue SFC file",
  {
    file: z.string().describe("Absolute path to the .vue file"),
    line: z.number().int().positive().describe("Line number (1-based)"),
    column: z.number().int().positive().describe("Column number (1-based)"),
    limit: z.number().int().positive().default(20).describe("Maximum number of completions to return"),
  },
  async ({ file, line, column, limit }) => {
    try {
      const completions = await getCompletions(file, line, column, limit);
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            completions: completions.items,
            count: completions.items.length,
            isIncomplete: completions.isIncomplete,
          }),
        }],
      };
    } catch (error) {
      return {
        content: [{ type: "text", text: JSON.stringify({ error: String(error) }) }],
      };
    }
  }
);

// ============================================================================
// Tool: signature_help
// ============================================================================
server.tool(
  "signature_help",
  "Get function signature help at a specific position in a Vue SFC file",
  {
    file: z.string().describe("Absolute path to the .vue file"),
    line: z.number().int().positive().describe("Line number (1-based)"),
    column: z.number().int().positive().describe("Column number (1-based)"),
  },
  async ({ file, line, column }) => {
    try {
      const help = await getSignatureHelp(file, line, column);
      if (!help) {
        return {
          content: [{ type: "text", text: JSON.stringify({ error: "No signature help available" }) }],
        };
      }

      return {
        content: [{
          type: "text",
          text: JSON.stringify(help),
        }],
      };
    } catch (error) {
      return {
        content: [{ type: "text", text: JSON.stringify({ error: String(error) }) }],
      };
    }
  }
);

// ============================================================================
// Tool: inlay_hints
// ============================================================================
server.tool(
  "inlay_hints",
  "Get inlay hints (type annotations, parameter names) for a Vue SFC file",
  {
    file: z.string().describe("Path to the .vue file (absolute or relative to active workspace)"),
  },
  async ({ file }) => {
    try {
      const { absPath, error } = resolveFilePath(file);
      if (error || !absPath) {
        return { content: [{ type: "text", text: error || "Invalid path" }] };
      }

      const hints = await getInlayHints(absPath);
      return {
        content: [{
          type: "text",
          text: JSON.stringify({ hints, count: hints.length }),
        }],
      };
    } catch (error) {
      return {
        content: [{ type: "text", text: JSON.stringify({ error: String(error) }) }],
      };
    }
  }
);

// ============================================================================
// Tool: semantic_tokens
// ============================================================================
server.tool(
  "semantic_tokens",
  "Get semantic tokens for a Vue SFC file",
  {
    file: z.string().describe("Path to the .vue file (absolute or relative to active workspace)"),
  },
  async ({ file }) => {
    try {
      const { absPath, error } = resolveFilePath(file);
      if (error || !absPath) {
        return { content: [{ type: "text", text: error || "Invalid path" }] };
      }
      const result = await getSemanticTokens(absPath);
      return {
        content: [{
          type: "text",
          text: JSON.stringify(result),
        }],
      };
    } catch (error) {
      const message = String(error);
      if (message.includes("Method not found") || message.includes("semanticTokens")) {
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              error: "NOT_IMPLEMENTED",
              error_code: "NOT_IMPLEMENTED",
              message: "Vue backend does not expose semantic tokens in this environment.",
              next_step: "Use hover/definition/references or switch to TypeScript/Python where semantic_tokens is available.",
              install_commands: [],
              missing_packages: [],
              strict_mode: true,
            }),
          }],
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify({ error: message }) }],
      };
    }
  }
);

// ============================================================================
// Tool: moniker
// ============================================================================
server.tool(
  "moniker",
  "Get moniker-like symbol identity for cross-package tracking in Vue files",
  {
    file: z.string().describe("Path to the .vue file (absolute or relative to active workspace)"),
    line: z.number().int().positive().describe("Line number (1-based)"),
    column: z.number().int().positive().describe("Column number (1-based)"),
  },
  async ({ file, line, column }) => {
    try {
      const { absPath, error } = resolveFilePath(file);
      if (error || !absPath) {
        return { content: [{ type: "text", text: error || "Invalid path" }] };
      }
      const definitions = await getDefinition(absPath, line, column);
      const sourceFile = definitions.length > 0 ? definitions[0].file : absPath;
      const content = getFileContent(absPath);
      const symbol = symbolAtPosition(content, line, column);
      const packageName = packageNameFromPath(sourceFile);
      const identifier = packageName
        ? `npm:${packageName}:${symbol || `${line}:${column}`}`
        : `workspace:${sourceFile}:${symbol || `${line}:${column}`}`;
      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            symbol,
            identifier,
            package_name: packageName,
            source_file: sourceFile,
          }),
        }],
      };
    } catch (error) {
      return {
        content: [{ type: "text", text: JSON.stringify({ error: String(error) }) }],
      };
    }
  }
);

// ============================================================================
// Tool: diagnostics
// ============================================================================
server.tool(
  "diagnostics",
  "Get type errors and warnings for Vue SFC files",
  {
    path: z.string().describe("Path to a .vue file or directory to check (absolute or relative to active workspace)"),
  },
  async ({ path: inputPath }) => {
    try {
      const { absPath, error } = resolveFilePath(inputPath);
      if (error || !absPath) {
        return { content: [{ type: "text", text: error || "Invalid path" }] };
      }

      const stats = fs.statSync(absPath);

      let files: string[] = [];
      if (stats.isDirectory()) {
        // Find all Vue files in directory
        const walkDir = (dir: string): string[] => {
          const results: string[] = [];
          const entries = fs.readdirSync(dir, { withFileTypes: true });
          for (const entry of entries) {
            const fullPath = path.join(dir, entry.name);
            if (entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules") {
              results.push(...walkDir(fullPath));
            } else if (entry.isFile() && entry.name.endsWith(".vue")) {
              results.push(fullPath);
            }
          }
          return results;
        };
        files = walkDir(absPath);
      } else {
        files = [absPath];
      }

      const allDiagnostics: ReturnType<typeof formatDiagnostic>[] = [];
      for (const file of files) {
        const diags = await getDiagnostics(file);
        for (const diag of diags) {
          allDiagnostics.push(formatDiagnostic(diag));
        }
      }

      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            diagnostics: allDiagnostics,
            count: allDiagnostics.length,
            filesChecked: files.length,
          }),
        }],
      };
    } catch (error) {
      return {
        content: [{ type: "text", text: JSON.stringify({ error: String(error) }) }],
      };
    }
  }
);

// ============================================================================
// Tool: update_document
// ============================================================================
server.tool(
  "update_document",
  "Update Vue file content for incremental analysis without writing to disk",
  {
    file: z.string().describe("Path to the .vue file (absolute or relative to active workspace)"),
    content: z.string().describe("New content for the file"),
  },
  async ({ file, content }) => {
    try {
      const { absPath, error } = resolveFilePath(file);
      if (error || !absPath) {
        return { content: [{ type: "text", text: error || "Invalid path" }] };
      }

      await updateDocument(absPath, content);
      return {
        content: [{
          type: "text",
          text: JSON.stringify({ success: true, file: absPath }),
        }],
      };
    } catch (error) {
      return {
        content: [{ type: "text", text: JSON.stringify({ error: String(error) }) }],
      };
    }
  }
);

// ============================================================================
// Tool: symbols
// ============================================================================
server.tool(
  "symbols",
  "Extract symbols (variables, functions, components) from a Vue SFC file",
  {
    file: z.string().describe("Path to the .vue file (absolute or relative to active workspace)"),
    query: z.string().optional().describe("Optional filter query for symbol names"),
  },
  async ({ file, query }) => {
    try {
      const { absPath, error } = resolveFilePath(file);
      if (error || !absPath) {
        return { content: [{ type: "text", text: error || "Invalid path" }] };
      }

      const tree = await getDocumentSymbols(absPath);
      if (!tree) {
        return {
          content: [{ type: "text", text: JSON.stringify({ error: "Failed to get symbols" }) }],
        };
      }

      const symbols: Array<{
        name: string;
        kind: string;
        line: number;
        column: number;
        children?: Array<{ name: string; kind: string; line: number; column: number }>;
      }> = [];

      function processNode(node: any, parent?: any) {
        if (!node.spans || node.spans.length === 0) return;

        const span = node.spans[0];
        const symbol = {
          name: node.text,
          kind: node.kind,
          line: span.start.line,
          column: span.start.offset,
        };

        // Filter by query if provided
        if (query && !symbol.name.toLowerCase().includes(query.toLowerCase())) {
          // Still process children
          if (node.childItems) {
            for (const child of node.childItems) {
              processNode(child, null);
            }
          }
          return;
        }

        if (parent) {
          if (!parent.children) parent.children = [];
          parent.children.push(symbol);
        } else {
          symbols.push(symbol);
        }

        if (node.childItems) {
          for (const child of node.childItems) {
            processNode(child, symbol);
          }
        }
      }

      if (tree.childItems) {
        for (const child of tree.childItems) {
          processNode(child);
        }
      }

      return {
        content: [{
          type: "text",
          text: JSON.stringify({ symbols, count: symbols.length }),
        }],
      };
    } catch (error) {
      return {
        content: [{ type: "text", text: JSON.stringify({ error: String(error) }) }],
      };
    }
  }
);

// ============================================================================
// Tool: code_action
// ============================================================================
server.tool(
  "code_action",
  "Get available code actions (quick fixes/refactors) at a specific position in a Vue SFC file",
  {
    file: z.string().describe("Path to the .vue file (absolute or relative to active workspace)"),
    line: z.number().int().positive().describe("Line number (1-based)"),
    column: z.number().int().positive().describe("Column number (1-based)"),
  },
  async ({ file, line, column }) => {
    try {
      const { absPath, error } = resolveFilePath(file);
      if (error || !absPath) {
        return { content: [{ type: "text", text: error || "Invalid path" }] };
      }
      const actions = await getLspCodeActions(absPath, line, column);
      const formatted = actions.map((action: any) => ({
        title: action.title,
        kind: action.kind || "quickfix",
        hasEdit: Boolean(action.edit),
        hasCommand: Boolean(action.command),
        data: action.data,
      }));
      return {
        content: [{ type: "text", text: JSON.stringify({ actions: formatted, count: formatted.length }) }],
      };
    } catch (error) {
      const message = String(error);
      if (message.includes("Method not found") || message.includes("codeAction")) {
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              error: "NOT_IMPLEMENTED",
              error_code: "NOT_IMPLEMENTED",
              message: "Vue backend does not expose code_action in this environment.",
              next_step: "Use diagnostics + manual edits as fallback.",
              install_commands: [],
              missing_packages: [],
              strict_mode: true,
            }),
          }],
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify({ error: message }) }],
      };
    }
  }
);

// ============================================================================
// Tool: run_code_action
// ============================================================================
server.tool(
  "run_code_action",
  "Run a specific code action at a position in a Vue SFC file",
  {
    file: z.string().describe("Path to the .vue file (absolute or relative to active workspace)"),
    line: z.number().int().positive().describe("Line number (1-based)"),
    column: z.number().int().positive().describe("Column number (1-based)"),
    title: z.string().describe("Code action title (exact match from code_action output)"),
  },
  async ({ file, line, column, title }) => {
    try {
      const { absPath, error } = resolveFilePath(file);
      if (error || !absPath) {
        return { content: [{ type: "text", text: error || "Invalid path" }] };
      }
      const actions = await getLspCodeActions(absPath, line, column);
      const action = actions.find((a: any) => a.title === title);
      if (!action) {
        return {
          content: [{ type: "text", text: JSON.stringify({ error: `Action '${title}' not found` }) }],
        };
      }

      let editResult: { filesChanged: number; editsApplied: number } | null = null;
      if (action.edit) {
        editResult = await applyWorkspaceEdit(action.edit);
      }

      if (action.command) {
        const commandName = typeof action.command === "string" ? action.command : action.command.command;
        const args = typeof action.command === "string" ? [] : (action.command.arguments || []);
        await executeLspCommand(absPath, commandName, args);
      }

      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            success: true,
            title: action.title,
            kind: action.kind || "quickfix",
            appliedEdit: Boolean(action.edit),
            executedCommand: Boolean(action.command),
            editResult,
          }),
        }],
      };
    } catch (error) {
      const message = String(error);
      if (message.includes("Method not found") || message.includes("codeAction") || message.includes("executeCommand")) {
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              error: "NOT_IMPLEMENTED",
              error_code: "NOT_IMPLEMENTED",
              message: "Vue backend cannot run code actions in this environment.",
              next_step: "Use code_action for hints and apply edits manually.",
              install_commands: [],
              missing_packages: [],
              strict_mode: true,
            }),
          }],
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify({ error: message }) }],
      };
    }
  }
);

// ============================================================================
// Tool: prepare_rename
// ============================================================================
server.tool(
  "prepare_rename",
  "Check whether a symbol can be safely renamed at a specific position in a Vue SFC file",
  {
    file: z.string().describe("Path to the .vue file (absolute or relative to active workspace)"),
    line: z.number().int().positive().describe("Line number (1-based)"),
    column: z.number().int().positive().describe("Column number (1-based)"),
  },
  async ({ file, line, column }) => {
    try {
      const { absPath, error } = resolveFilePath(file);
      if (error || !absPath) {
        return { content: [{ type: "text", text: error || "Invalid path" }] };
      }
      const result = await getLspPrepareRename(absPath, line, column);
      return {
        content: [{ type: "text", text: JSON.stringify(result) }],
      };
    } catch (error) {
      const message = String(error);
      if (message.includes("Method not found") || message.includes("prepareRename")) {
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              error: "NOT_IMPLEMENTED",
              error_code: "NOT_IMPLEMENTED",
              message: "Vue backend does not expose prepare_rename in this environment.",
              next_step: "Use rename preview and verify affected ranges manually.",
              install_commands: [],
              missing_packages: [],
              strict_mode: true,
            }),
          }],
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify({ error: message }) }],
      };
    }
  }
);

// ============================================================================
// Tool: rename
// ============================================================================
server.tool(
  "rename",
  "Preview renaming a symbol at a specific position (shows all locations that would be renamed)",
  {
    file: z.string().describe("Path to the .vue file (absolute or relative to active workspace)"),
    line: z.number().int().positive().describe("Line number (1-based)"),
    column: z.number().int().positive().describe("Column number (1-based)"),
    newName: z.string().describe("New name for the symbol"),
  },
  async ({ file, line, column, newName }) => {
    try {
      const { absPath, error } = resolveFilePath(file);
      if (error || !absPath) {
        return { content: [{ type: "text", text: error || "Invalid path" }] };
      }

      const locations = await getRenameLocations(absPath, line, column);
      if (!locations || locations.length === 0) {
        return {
          content: [{ type: "text", text: JSON.stringify({ error: "Cannot rename symbol at this position" }) }],
        };
      }

      const changes: Record<string, Array<{ line: number; column: number; length: number }>> = {};

      for (const loc of locations) {
        if (!changes[loc.file]) {
          changes[loc.file] = [];
        }
        changes[loc.file].push({
          line: loc.line,
          column: loc.column,
          length: loc.length,
        });
      }

      return {
        content: [{
          type: "text",
          text: JSON.stringify({
            preview: true,
            newName,
            changes,
            totalLocations: locations.length,
            filesAffected: Object.keys(changes).length,
          }),
        }],
      };
    } catch (error) {
      return {
        content: [{ type: "text", text: JSON.stringify({ error: String(error) }) }],
      };
    }
  }
);

// ============================================================================
// Tool: linked_editing_range
// ============================================================================
server.tool(
  "linked_editing_range",
  "Get linked editing ranges at a specific position in a Vue SFC file",
  {
    file: z.string().describe("Path to the .vue file (absolute or relative to active workspace)"),
    line: z.number().int().positive().describe("Line number (1-based)"),
    column: z.number().int().positive().describe("Column number (1-based)"),
  },
  async ({ file, line, column }) => {
    try {
      const { absPath, error } = resolveFilePath(file);
      if (error || !absPath) {
        return { content: [{ type: "text", text: error || "Invalid path" }] };
      }

      const locations = await getRenameLocations(absPath, line, column);
      if (!locations || locations.length === 0) {
        return {
          content: [{ type: "text", text: JSON.stringify({ ranges: [], count: 0 }) }],
        };
      }

      const current = path.resolve(absPath);
      const ranges = locations
        .filter((loc: any) => path.resolve(loc.file) === current)
        .map((loc: any) => ({
          line: loc.line,
          column: loc.column,
          endLine: loc.line,
          endColumn: loc.column + loc.length,
        }));

      return {
        content: [{
          type: "text",
          text: JSON.stringify({ ranges, count: ranges.length }),
        }],
      };
    } catch (error) {
      return {
        content: [{ type: "text", text: JSON.stringify({ error: String(error) }) }],
      };
    }
  }
);

// ============================================================================
// Tool: selection_range
// ============================================================================
server.tool(
  "selection_range",
  "Get nested smart selection ranges at a specific position in a Vue SFC file",
  {
    file: z.string().describe("Path to the .vue file (absolute or relative to active workspace)"),
    line: z.number().int().positive().describe("Line number (1-based)"),
    column: z.number().int().positive().describe("Column number (1-based)"),
  },
  async ({ file, line, column }) => {
    try {
      const { absPath, error } = resolveFilePath(file);
      if (error || !absPath) {
        return { content: [{ type: "text", text: error || "Invalid path" }] };
      }
      const ranges = await getLspSelectionRanges(absPath, line, column);
      if (!ranges.length) {
        return {
          content: [{ type: "text", text: JSON.stringify({ error: "No selection range found" }) }],
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify({ ranges, count: ranges.length }) }],
      };
    } catch (error) {
      const message = String(error);
      if (message.includes("Method not found") || message.includes("selectionRange")) {
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              error: "NOT_IMPLEMENTED",
              error_code: "NOT_IMPLEMENTED",
              message: "Vue backend does not expose selection_range in this environment.",
              next_step: "Use read_file_with_hints/symbols and explicit ranges as fallback.",
              install_commands: [],
              missing_packages: [],
              strict_mode: true,
            }),
          }],
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify({ error: message }) }],
      };
    }
  }
);

// ============================================================================
// Tool: folding_range
// ============================================================================
server.tool(
  "folding_range",
  "Get foldable ranges in a Vue SFC file",
  {
    file: z.string().describe("Path to the .vue file (absolute or relative to active workspace)"),
  },
  async ({ file }) => {
    try {
      const { absPath, error } = resolveFilePath(file);
      if (error || !absPath) {
        return { content: [{ type: "text", text: error || "Invalid path" }] };
      }
      const ranges = await getLspFoldingRanges(absPath);
      return {
        content: [{ type: "text", text: JSON.stringify({ ranges, count: ranges.length }) }],
      };
    } catch (error) {
      const message = String(error);
      if (message.includes("Method not found") || message.includes("foldingRange")) {
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              error: "NOT_IMPLEMENTED",
              error_code: "NOT_IMPLEMENTED",
              message: "Vue backend does not expose folding_range in this environment.",
              next_step: "Use symbols-based sections for manual folding.",
              install_commands: [],
              missing_packages: [],
              strict_mode: true,
            }),
          }],
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify({ error: message }) }],
      };
    }
  }
);

// ============================================================================
// Tool: document_link
// ============================================================================
server.tool(
  "document_link",
  "Extract links (imports/URLs) from a Vue SFC file",
  {
    file: z.string().describe("Path to the .vue file (absolute or relative to active workspace)"),
  },
  async ({ file }) => {
    try {
      const { absPath, error } = resolveFilePath(file);
      if (error || !absPath) {
        return { content: [{ type: "text", text: error || "Invalid path" }] };
      }
      const links = await getLspDocumentLinks(absPath);
      return {
        content: [{ type: "text", text: JSON.stringify({ links, count: links.length }) }],
      };
    } catch (error) {
      const message = String(error);
      if (message.includes("Method not found") || message.includes("documentLink")) {
        return {
          content: [{
            type: "text",
            text: JSON.stringify({
              error: "NOT_IMPLEMENTED",
              error_code: "NOT_IMPLEMENTED",
              message: "Vue backend does not expose document_link in this environment.",
              next_step: "Use search over import/url patterns as fallback.",
              install_commands: [],
              missing_packages: [],
              strict_mode: true,
            }),
          }],
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify({ error: message }) }],
      };
    }
  }
);

// ============================================================================
// Tool: search
// ============================================================================
server.tool(
  "search",
  "Search for a pattern in Vue files using ripgrep",
  {
    pattern: z.string().describe("The regex pattern to search for"),
    path: z.string().optional().describe("Directory or file to search in (absolute or relative to active workspace)"),
    glob: z.string().optional().describe("Glob pattern to filter files (e.g., '*.vue')"),
    caseSensitive: z.boolean().default(true).describe("Whether the search is case sensitive"),
    maxResults: z.number().int().positive().default(50).describe("Maximum number of results"),
  },
  async ({ pattern, path: searchPath, glob, caseSensitive, maxResults }) => {
    try {
      let absSearchPath: string | undefined;

      if (searchPath) {
        // Resolve and validate provided path
        // We import resolveFilePath dynamically or assume it's available from closure if imported at top
        // It is imported at top.
        const { absPath, error } = validateFileWorkspace(searchPath) ? { absPath: null, error: validateFileWorkspace(searchPath) } : { absPath: path.resolve(searchPath), error: null }; 
        // Wait, validateFileWorkspace returns error string or null.
        // And we need resolution logic.
        // I should have imported resolveFilePath in the previous step.
        // Let's use resolveFilePath from import.
        
        // RE-IMPORT CHECK: I added resolveFilePath to imports in the previous step? 
        // Yes, I did in the batch 1 replacement block.
        
        const result = resolveFilePath(searchPath);
        if (result.error || !result.absPath) {
           return { content: [{ type: "text", text: result.error || "Invalid path" }] };
        }
        absSearchPath = result.absPath;
      } else {
        // Default to active workspace root if available
        // We can use resolveFilePath(".") to get it
        const { absPath } = resolveFilePath(".");
        if (absPath) absSearchPath = absPath;
      }

      const { execSync } = await import("child_process");

      const args = ["rg", "--json", "-n"];
      if (!caseSensitive) args.push("-i");
      if (glob) {
        args.push("-g", glob);
      } else {
        // Default to Vue files
        args.push("-g", "*.vue");
      }
      args.push("--max-count", maxResults.toString());
      args.push(pattern);
      if (absSearchPath) args.push(absSearchPath);

      const result = execSync(args.join(" "), {
        encoding: "utf-8",
        maxBuffer: 10 * 1024 * 1024,
        stdio: ["pipe", "pipe", "pipe"],
      });

      const matches: Array<{
        file: string;
        line: number;
        column: number;
        text: string;
      }> = [];

      for (const line of result.split("\n")) {
        if (!line.trim()) continue;
        try {
          const json = JSON.parse(line);
          if (json.type === "match") {
            matches.push({
              file: json.data.path.text,
              line: json.data.line_number,
              column: json.data.submatches[0]?.start + 1 || 1,
              text: json.data.lines.text.trim(),
            });
          }
        } catch {
          // Ignore parse errors
        }
      }

      return {
        content: [{
          type: "text",
          text: JSON.stringify({ matches, count: matches.length }),
        }],
      };
    } catch (error: any) {
      if (error.status === 1) {
        // No matches found
        return {
          content: [{ type: "text", text: JSON.stringify({ matches: [], count: 0 }) }],
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify({ error: String(error) }) }],
      };
    }
  }
);

// ============================================================================
// Tool: status
// ============================================================================
server.tool(
  "status",
  "Check Vue Language Server status for a project",
  {
    file: z.string().describe("A .vue file path to check the project status for (absolute or relative to active workspace)"),
  },
  async ({ file }) => {
    try {
      const { absPath, error } = resolveFilePath(file);
      if (error || !absPath) {
        return { content: [{ type: "text", text: error || "Invalid path" }] };
      }

      const status = await getProjectStatus(absPath);
      return {
        content: [{
          type: "text",
          text: JSON.stringify(status),
        }],
      };
    } catch (error) {
      return {
        content: [{ type: "text", text: JSON.stringify({ error: String(error) }) }],
      };
    }
  }
);

// ============================================================================
// Main
// ============================================================================
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error("Vue LSP MCP Server running on stdio");
}

main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});
