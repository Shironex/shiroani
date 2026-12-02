/**
 * Static checks for files and cross-file contracts ESLint cannot check alone:
 *
 *   pnpm lint:meta
 *   pnpm lint:meta --list-rules
 *   pnpm generate:lint-meta-docs
 *
 * Rule catalog: tools/lint-meta/RULES.md
 * Exits non-zero on any violation or stale RULES.md.
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { buildContext } from './context';
import { renderRulesMd } from './generate-rules-md';
import { META_RULES } from './registry';
import { printRuleCatalog, runMetaRules, runMetaRulesAsync } from './runner';
import type { IViolation } from './types';

const ROOT = resolve(process.cwd());
const RULES_MD_PATH = join(dirname(fileURLToPath(import.meta.url)), 'RULES.md');

function checkRulesMdFreshness(): IViolation[] {
  const expected = renderRulesMd();
  let current: string;

  try {
    current = readFileSync(RULES_MD_PATH, 'utf8');
  } catch {
    return [
      {
        file: 'tools/lint-meta/RULES.md',
        rule: 'rules-md-freshness',
        message: 'RULES.md is missing. Run `pnpm generate:lint-meta-docs`.',
      },
    ];
  }

  // A Windows checkout may write RULES.md with CRLF; only content counts.
  if (current.replace(/\r\n/g, '\n') !== expected) {
    return [
      {
        file: 'tools/lint-meta/RULES.md',
        rule: 'rules-md-freshness',
        message:
          'RULES.md is out of date with tools/lint-meta/registry.ts. Run `pnpm generate:lint-meta-docs`.',
      },
    ];
  }

  return [];
}

async function main(): Promise<void> {
  if (process.argv.includes('--list-rules')) {
    printRuleCatalog(META_RULES);
    return;
  }

  const ctx = buildContext(ROOT);

  const violations = [
    ...checkRulesMdFreshness(),
    ...runMetaRules(META_RULES, ctx),
    ...(await runMetaRulesAsync(META_RULES, ctx)),
  ];

  if (violations.length === 0) {
    console.log('[lint:meta] No violations.');
    return;
  }

  console.error(`[lint:meta] ${String(violations.length)} violation(s):\n`);

  for (const v of violations) {
    const location = v.line !== undefined ? `${v.file}:${String(v.line)}` : v.file;
    console.error(`  ${location}`);
    console.error(`    ${v.rule}: ${v.message}\n`);
  }

  process.exit(1);
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
