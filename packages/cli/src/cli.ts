#!/usr/bin/env node

import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { CLI_VERSION, fetchMarkdown, inspectSite } from './index';

interface CliIo {
  out: (value: string) => void;
  error: (value: string) => void;
}

const HELP = `Nibleaf CLI ${CLI_VERSION}

Usage:
  nibleaf inspect <site-url> [--json]
  nibleaf fetch <page-url>
  nibleaf test <docs-folder> --question "<text>"

Commands:
  inspect  Check llms.txt, sitemap.xml, openapi.json, Markdown negotiation, and 404 behavior.
  fetch    Fetch a canonical public page with Accept: text/markdown.
  test     See which pages the reader's search finds in a local docs folder. Run nibleaf test --help for options.
`;

export async function runCli(args: string[], io: CliIo = { out: console.log, error: console.error }): Promise<number> {
  const [command, input, ...flags] = args;
  if (!command || command === '--help' || command === '-h' || command === 'help') {
    io.out(HELP);
    return 0;
  }
  if (command === '--version' || command === '-v') {
    io.out(CLI_VERSION);
    return 0;
  }
  if (command === 'test') {
    // Loaded only here, so the other commands stay small.
    const { runTestCommand } = await import('./test-command');
    return runTestCommand(args.slice(1), io);
  }
  if (!(input && ['inspect', 'fetch'].includes(command))) {
    io.error(HELP);
    return 2;
  }

  try {
    if (command === 'fetch') {
      const response = await fetchMarkdown(input);
      const body = await response.text();
      if (!response.ok || !response.headers.get('content-type')?.startsWith('text/markdown')) {
        io.error(`Expected Markdown but received HTTP ${response.status} (${response.headers.get('content-type') ?? 'unknown content type'}).`);
        return 1;
      }
      io.out(body.replace(/\n$/, ''));
      return 0;
    }

    const inspection = await inspectSite(input);
    if (flags.includes('--json')) {
      io.out(JSON.stringify(inspection, null, 2));
    } else {
      io.out(`Nibleaf agent-readiness inspection: ${inspection.baseUrl}`);
      for (const check of inspection.checks) {
        const detail = check.error ?? `HTTP ${check.status ?? 'unknown'}${check.contentType ? `, ${check.contentType}` : ''}`;
        io.out(`${check.ok ? 'PASS' : 'FAIL'}  ${check.name.padEnd(9)} ${detail}`);
      }
    }
    return inspection.ok ? 0 : 1;
  } catch (error) {
    io.error(error instanceof Error ? error.message : String(error));
    return 1;
  }
}

/** Whether this module is the program being run. npm installs the command as a link on macOS and Linux, so compare real paths. */
export function isEntryPoint(moduleUrl: string, program: string | undefined): boolean {
  if (!program) return false;
  try {
    return realpathSync(fileURLToPath(moduleUrl)) === realpathSync(program);
  } catch {
    return false;
  }
}

if (isEntryPoint(import.meta.url, process.argv[1])) {
  process.exitCode = await runCli(process.argv.slice(2));
}
