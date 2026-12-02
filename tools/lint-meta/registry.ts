import {
  createEslintOverridePathsExistRule,
  createGithubActionsLeastPrivilegePermissionsRule,
} from '@noctcore/lint-meta-rules';
import { createEslintConfigNoWarnRule } from '@noctcore/lint-meta-rules/resolved-config';
import {
  createNoInlineLintDisableRule,
  createNoTsIgnoreRule,
} from '@noctcore/lint-meta-rules/typescript';

import type { IMetaRule } from './types';

/*
 * Test and mock files legitimately use inline eslint-disable to stub partial
 * mocks or exercise edge cases forbidden in production source.
 */
const TEST_AND_MOCK_FILES = [
  '**/*.test.{ts,tsx}',
  '**/*.spec.{ts,tsx}',
  '**/__tests__/**',
  '**/__mocks__/**',
  '**/test/**',
  '**/tests/**',
] as const;

export const META_RULES: readonly IMetaRule[] = [
  createEslintConfigNoWarnRule(),
  createEslintOverridePathsExistRule(),
  createNoInlineLintDisableRule({ allowedFiles: TEST_AND_MOCK_FILES }),
  createNoTsIgnoreRule(),
  // labeler.yml, mirror-issue-labels.yml and release.yml currently grant
  // pull-requests/contents write at workflow level; tighten once moved to jobs.
  createGithubActionsLeastPrivilegePermissionsRule({
    allowTopLevelWrite: ['contents', 'pull-requests'],
  }),
];
