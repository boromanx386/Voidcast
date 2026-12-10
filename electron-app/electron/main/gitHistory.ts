export function buildGitCommitDetailArgs(ref: string, paths?: string[]): string[] {
  return [
    '-c',
    'core.quotepath=false',
    'show',
    '--root',
    '--no-color',
    '--no-relative',
    '--diff-merges=first-parent',
    '--find-renames',
    '--no-ext-diff',
    '--no-textconv',
    '--format=',
    ...(paths ? ['--patch'] : ['--raw', '--numstat', '-z']),
    ref,
    '--',
    // File records are repo-relative even when Git runs from a project subfolder.
    ...(paths ?? []).map((path) => `:(top,literal)${path}`),
  ]
}
