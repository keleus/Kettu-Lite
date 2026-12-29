import { execFileSync } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { devNull, tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { allowsRepoFilters, hardenGitExec, parseGitInvocation } from './safe-config'

it('isolates Git inspection but honors required filters for staging and fails closed', async () => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'kettu-filter-'))
  const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: devNull }
  const git = (...args: string[]) => {
    const invocation = hardenGitExec(args, env, cwd)
    return execFileSync('git', invocation.args, {
      cwd,
      env: invocation.env,
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim()
  }
  try {
    git('init', '-q')
    git('config', 'filter.test.clean', 'tr a-z A-Z')
    git('config', 'filter.test.required', 'true')
    await writeFile(path.join(cwd, '.gitattributes'), '*.txt filter=test\n')
    await writeFile(path.join(cwd, 'file.txt'), 'sample\n')
    git('--literal-pathspecs', 'add', '--', 'file.txt')
    expect(git('show', ':file.txt')).toBe('SAMPLE')
    git('config', 'filter.test.clean', 'exit 1')
    await writeFile(path.join(cwd, 'file.txt'), 'changed text\n')
    expect(git('status', '--porcelain')).toContain('file.txt')
    expect(() => git('add', '--', 'file.txt')).toThrow()
    expect(git('show', ':file.txt')).toBe('SAMPLE')
  } finally {
    await rm(cwd, { recursive: true, force: true })
  }
})

it('classifies read vs write commands for allowsRepoFilters', () => {
  for (const [args, expected] of [
    [['status', '--porcelain=v2'], false],
    [['diff', 'HEAD', '--'], false],
    [['show', 'HEAD'], false],
    [['log', '-n', '5'], false],
    [['blame', 'a.txt'], false],
    [['cat-file', '--filters', 'HEAD:.env'], false],
    [['fetch', 'origin'], false],
    [['worktree', 'list', '--porcelain'], false],
    [['stash', 'list'], false],
    [['stash', 'show', '-p', 'stash@{0}'], false],
    [['hash-object', '--path=.env', '--stdin'], false],
    [['hash-object', '-w', '--path=.env', '--stdin'], true],
    [['--literal-pathspecs', 'add', '--', '.env'], true],
    [['--literal-pathspecs', 'commit', '-m', 'msg', '--', '.env'], true],
    [['update-index', '--add', '--', '.env'], true],
    [['checkout', 'HEAD', '--', '.env'], true],
    [['switch', '--no-guess', 'main'], true],
    [['restore', '--source=HEAD', '--staged', '--worktree', '--', '.env'], true],
    [['reset', '--hard', 'HEAD'], true],
    [['merge', 'feature'], true],
    [['rebase', 'main'], true],
    [['cherry-pick', 'abc123'], true],
    [['revert', 'abc123'], true],
    [['pull', '--ff-only'], true],
    [['worktree', 'add', '-b', 'wt', '/tmp/wt'], true],
    [['stash'], true],
    [['stash', 'push', '--message=wip', '--', '.env'], true],
    [['stash', 'apply', '--', 'stash@{0}'], true],
    [['stash', 'pop', '--', 'stash@{0}'], true],
  ] as const) {
    const parsed = parseGitInvocation(args, undefined)
    expect(
      allowsRepoFilters(parsed.subcommand, parsed.nextArg, args, parsed.subcommandIndex),
      args.join(' '),
    ).toBe(expected)
  }
})
