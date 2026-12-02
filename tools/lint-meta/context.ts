import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { type IMetaCtx, portableFileGlob } from '@noctcore/harness';

interface IExecError {
  readonly status?: number;
  readonly stdout?: string;
  readonly stderr?: string;
}

export function buildContext(root: string): IMetaCtx {
  return {
    root,
    read(rel: string): string | null {
      try {
        return readFileSync(join(root, rel), 'utf8').replace(/\r\n/gu, '\n');
      } catch {
        return null;
      }
    },
    exists(rel: string): boolean {
      return existsSync(join(root, rel));
    },
    glob(pattern: string): string[] {
      return portableFileGlob(pattern, root);
    },
    exec(cmd: string): { code: number; stdout: string; stderr: string } {
      try {
        const stdout = execSync(cmd, {
          cwd: root,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        return { code: 0, stdout, stderr: '' };
      } catch (err: unknown) {
        const execErr = err as IExecError;
        return {
          code: typeof execErr.status === 'number' ? execErr.status : 1,
          stdout: typeof execErr.stdout === 'string' ? execErr.stdout : '',
          stderr: typeof execErr.stderr === 'string' ? execErr.stderr : '',
        };
      }
    },
  };
}
