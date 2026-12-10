import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { buildGitCommitDetailArgs } from '../electron/main/gitHistory'
import { parseGitCommitFilesText } from '../src/lib/gitLogParse'

test('uses the same repository paths and first-parent changes for files and patches', () => {
  const root = mkdtempSync(join(tmpdir(), 'voidcast-git-history-'))
  const project = join(root, 'project')
  const oldPath = 'project/old.txt'
  const newPath = 'project/new[1].txt'
  const git = (args: string[], cwd = root) =>
    execFileSync(
      'git',
      [
        '-c',
        'user.name=Voidcast Test',
        '-c',
        'user.email=test@example.invalid',
        '-c',
        'commit.gpgsign=false',
        '-c',
        'core.autocrlf=false',
        ...args,
      ],
      { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
    )
  const files = (ref: string) =>
    parseGitCommitFilesText(git(buildGitCommitDetailArgs(ref), project))
  const diff = (ref: string, paths: string[]) => git(buildGitCommitDetailArgs(ref, paths), project)

  try {
    git(['init', '--initial-branch=main'])
    mkdirSync(project)
    const text = Array.from({ length: 20 }, (_, i) => `Line ${i}\n`).join('')
    writeFileSync(join(root, oldPath), text)
    git(['add', '.'])
    git(['commit', '-m', 'Root commit'])
    const initial = git(['rev-parse', 'HEAD']).trim()
    expect(files(initial)).toEqual([{ status: 'A', path: oldPath, additions: 20, deletions: 0 }])
    expect(diff(initial, [oldPath])).toContain('+Line 0')

    git(['checkout', '-b', 'topic'])
    git(['mv', oldPath, newPath])
    writeFileSync(join(root, newPath), text.replace('Line 0', 'Changed line'))
    writeFileSync(join(root, 'project/new1.txt'), 'Unrelated file\n')
    writeFileSync(join(root, 'outside.txt'), 'Outside the project folder\n')
    git(['add', '.'])
    git(['commit', '-m', 'Rename and add files'])
    git(['checkout', 'main'])
    git(['merge', '--no-ff', 'topic', '-m', 'Merge topic'])
    const merge = git(['rev-parse', 'HEAD']).trim()

    expect(files(merge)).toEqual([
      { status: 'A', path: 'outside.txt', additions: 1, deletions: 0 },
      { status: 'A', path: 'project/new1.txt', additions: 1, deletions: 0 },
      { status: 'R', previousPath: oldPath, path: newPath, additions: 1, deletions: 1 },
    ])
    const rename = diff(merge, [oldPath, newPath])
    expect(rename).toContain(`rename from ${oldPath}`)
    expect(rename).toContain(`rename to ${newPath}`)
    expect(rename).toContain('+Changed line')
    expect(rename).not.toContain('Unrelated file')
    expect(diff(merge, ['outside.txt'])).toContain('+Outside the project folder')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
