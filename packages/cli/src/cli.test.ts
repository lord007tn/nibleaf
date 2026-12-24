import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isEntryPoint, runCli } from './cli';

it('prints help and version without network access', async () => {
  const output: string[] = [];
  const errors: string[] = [];
  const io = { out: (value: string) => output.push(value), error: (value: string) => errors.push(value) };

  expect(await runCli(['--help'], io)).toBe(0);
  expect(output.join('\n')).toContain('nibleaf inspect');
  expect(output.join('\n')).toContain('nibleaf test');
  expect(await runCli(['--version'], io)).toBe(0);
  expect(output.at(-1)).toBe('0.1.0');
  expect(errors).toEqual([]);
});

// npm installs a command as a link on macOS and Linux, and Node reports the real path of the module.
describe('started through a link', () => {
  const file = resolve(import.meta.dirname, 'cli.ts');
  const throughLink = (check: (linked: string) => void) => {
    const folder = mkdtempSync(join(tmpdir(), 'nibleaf-cli-'));
    try {
      symlinkSync(import.meta.dirname, join(folder, 'link'), 'junction');
      check(join(folder, 'link', 'cli.ts'));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  };

  it('recognizes the program being run', () => {
    const url = pathToFileURL(file).href;
    throughLink((linked) => expect(isEntryPoint(url, linked)).toBe(true));
    expect(isEntryPoint(url, file)).toBe(true);
    expect(isEntryPoint(url, resolve(import.meta.dirname, 'index.ts'))).toBe(false);
    expect(isEntryPoint(url, join(import.meta.dirname, 'missing.ts'))).toBe(false);
    expect(isEntryPoint(url, undefined)).toBe(false);
  });

  it('runs the command', () => {
    throughLink((linked) => {
      const { stdout, status } = spawnSync(process.execPath, ['--import', 'tsx', linked, '--version'], {
        cwd: import.meta.dirname,
        encoding: 'utf8',
      });
      expect({ stdout: stdout.trim(), status }).toEqual({ stdout: '0.1.0', status: 0 });
    });
  }, 30_000);
});
