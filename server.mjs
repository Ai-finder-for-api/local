import { lstat, mkdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';
import { McpServer } from '@modelcontextprotocol/server';
import { serveStdio } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';

const configuredRoot = process.env.FILE_MCP_ROOT?.trim() || process.cwd();
const ROOT = realpathSync(configuredRoot);

if (!statSync(ROOT).isDirectory()) {
  throw new Error('FILE_MCP_ROOT must point to an existing directory.');
}

function isInsideRoot(candidate) {
  const relative = path.relative(ROOT, candidate);
  return relative === '' || (
    relative !== '..' &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function lexicalPath(relativePath) {
  if (
    relativePath.includes('\0') ||
    path.isAbsolute(relativePath) ||
    path.win32.isAbsolute(relativePath) ||
    path.posix.isAbsolute(relativePath) ||
    path.win32.parse(relativePath).root
  ) {
    throw new Error('Use a relative path inside FILE_MCP_ROOT.');
  }

  const candidate = path.resolve(ROOT, relativePath);
  if (!isInsideRoot(candidate)) {
    throw new Error('Path escapes FILE_MCP_ROOT. Use a path inside the configured directory.');
  }
  return candidate;
}

async function nearestExistingPath(candidate) {
  let current = candidate;
  while (true) {
    try {
      return await realpath(current);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      current = parent;
    }
  }
}

async function existingFile(relativePath) {
  const candidate = lexicalPath(relativePath);
  const resolved = await realpath(candidate);
  if (!isInsideRoot(resolved)) {
    throw new Error('Path resolves outside FILE_MCP_ROOT.');
  }
  const details = await stat(resolved);
  if (!details.isFile()) {
    throw new Error('Path must point to a regular text file.');
  }
  return resolved;
}

async function writableFile(relativePath) {
  const candidate = lexicalPath(relativePath);
  const parent = path.dirname(candidate);
  const existingAncestor = await nearestExistingPath(parent);
  if (!isInsideRoot(existingAncestor)) {
    throw new Error('Path resolves outside FILE_MCP_ROOT.');
  }

  await mkdir(parent, { recursive: true });
  const resolvedParent = await realpath(parent);
  if (!isInsideRoot(resolvedParent)) {
    throw new Error('Path resolves outside FILE_MCP_ROOT.');
  }

  try {
    const resolvedFile = await realpath(candidate);
    if (!isInsideRoot(resolvedFile)) {
      throw new Error('Path resolves outside FILE_MCP_ROOT.');
    }
    const details = await stat(resolvedFile);
    if (!details.isFile()) {
      throw new Error('Path must point to a regular text file.');
    }
    return { absolutePath: resolvedFile, exists: true };
  } catch (error) {
    if (error?.code === 'ENOENT') {
      try {
        await lstat(candidate);
        throw new Error('Could not safely resolve this existing path. Check for a broken symlink.');
      } catch (lookupError) {
        if (lookupError?.code !== 'ENOENT') throw lookupError;
      }
      return {
        absolutePath: path.join(resolvedParent, path.basename(candidate)),
        exists: false
      };
    }
    throw error;
  }
}

function toolResult(text) {
  return { content: [{ type: 'text', text }] };
}

function errorText(error) {
  if (error?.code === 'ENOENT') return 'File not found. Check the relative path.';
  if (error?.code === 'EACCES' || error?.code === 'EPERM') return 'Permission denied for this path.';
  if (error?.code === 'EEXIST') return 'File already exists. Set overwrite to true to replace it.';
  return error instanceof Error ? error.message : String(error);
}

async function runTool(action, operation) {
  try {
    return toolResult(await operation());
  } catch (error) {
    return {
      content: [{ type: 'text', text: `${action} failed: ${errorText(error)}` }],
      isError: true
    };
  }
}

function createServer() {
  const server = new McpServer({ name: 'local-file-mcp', version: '1.0.0' });

  server.registerTool(
    'file_read',
    {
      title: 'Read text file',
      description: 'Read a UTF-8 text file inside FILE_MCP_ROOT. Supply a relative path.',
      inputSchema: z.object({
        path: z.string().min(1).describe('Relative path to the text file, such as notes/todo.md')
      }),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false
      }
    },
    async ({ path: filePath }) => runTool('Read', async () => {
      const target = await existingFile(filePath);
      const contents = await readFile(target, 'utf8');
      return `File: ${filePath}\n${contents}`;
    })
  );

  server.registerTool(
    'file_write',
    {
      title: 'Write text file',
      description: 'Create a UTF-8 text file inside FILE_MCP_ROOT. Set overwrite=true to replace an existing file.',
      inputSchema: z.object({
        path: z.string().min(1).describe('Relative path for the file, such as notes/todo.md'),
        content: z.string().describe('Complete UTF-8 text to write'),
        overwrite: z.boolean().default(false).describe('Allow replacing an existing file; defaults to false')
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false
      }
    },
    async ({ path: filePath, content, overwrite }) => runTool('Write', async () => {
      const target = await writableFile(filePath);
      if (target.exists && !overwrite) {
        throw Object.assign(new Error('File already exists. Set overwrite to true to replace it.'), { code: 'EEXIST' });
      }
      await writeFile(target.absolutePath, content, {
        encoding: 'utf8',
        flag: overwrite ? 'w' : 'wx'
      });
      return `Wrote ${filePath} (${Buffer.byteLength(content, 'utf8')} UTF-8 bytes).`;
    })
  );

  server.registerTool(
    'file_edit',
    {
      title: 'Edit text file',
      description: 'Replace one exact text snippet in a UTF-8 file inside FILE_MCP_ROOT. The old text must occur exactly once.',
      inputSchema: z.object({
        path: z.string().min(1).describe('Relative path to the text file'),
        old_text: z.string().min(1).describe('Exact non-empty text to find; must occur exactly once'),
        new_text: z.string().describe('Replacement text; use an empty string to delete the matched text')
      }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        openWorldHint: false
      }
    },
    async ({ path: filePath, old_text: oldText, new_text: newText }) => runTool('Edit', async () => {
      const target = await existingFile(filePath);
      const contents = await readFile(target, 'utf8');
      const firstMatch = contents.indexOf(oldText);
      if (firstMatch === -1) {
        throw new Error('Exact old_text was not found; read the file and retry with a matching snippet.');
      }
      if (contents.indexOf(oldText, firstMatch + oldText.length) !== -1) {
        throw new Error('old_text occurs more than once; use a longer snippet so the edit is unambiguous.');
      }

      const updated = contents.slice(0, firstMatch) + newText + contents.slice(firstMatch + oldText.length);
      await writeFile(target, updated, 'utf8');
      return `Edited ${filePath}; replaced one exact match.`;
    })
  );

  return server;
}

void serveStdio(createServer);
console.error(`local-file-mcp running over stdio; FILE_MCP_ROOT=${ROOT}`);
