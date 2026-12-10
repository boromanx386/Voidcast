import { describe, expect, test } from 'vitest'
import {
  filterGitCommits,
  formatGitRelativeTime,
  parseGitCommitFilesText,
  parseGitDecorations,
  parseGitLogText,
} from '../src/lib/gitLogParse'

const FS = '\x1f'
const RS = '\x1e'

function record(parts: string[]): string {
  return parts.join(FS) + RS
}

describe('parseGitLogText', () => {
  test('parses records with head, tag and remote decorations', () => {
    const text =
      record([
        '0123456789abcdef0123456789abcdef01234567',
        'fedcba9876543210fedcba9876543210fedcba98',
        'Boroman',
        '2026-12-10T15:50:15+01:00',
        'HEAD -> main, tag: v2.15.1, origin/main',
        'feat: git history panel',
      ]) +
      '\n' +
      record([
        'fedcba9876543210fedcba9876543210fedcba98',
        '',
        'Someone Else',
        '2026-12-09T10:00:00+01:00',
        'origin/dev',
        'fix: thing',
      ])

    const commits = parseGitLogText(text)
    expect(commits).toHaveLength(2)
    expect(commits[0]).toMatchObject({
      hash: '0123456789abcdef0123456789abcdef01234567',
      shortHash: '0123456',
      parents: ['fedcba9876543210fedcba9876543210fedcba98'],
      author: 'Boroman',
      dateIso: '2026-12-10T15:50:15+01:00',
      subject: 'feat: git history panel',
      isHead: true,
    })
    expect(commits[0]!.refs).toEqual([
      { kind: 'head', label: 'main' },
      { kind: 'tag', label: 'v2.15.1' },
      { kind: 'remote', label: 'origin/main' },
    ])
    expect(commits[1]).toMatchObject({ parents: [], isHead: false, subject: 'fix: thing' })
    expect(commits[1]!.refs).toEqual([{ kind: 'remote', label: 'origin/dev' }])
  })

  test('detached HEAD is a head ref', () => {
    const text = record([
      'abc1234deadbeef',
      '',
      'A U Thor',
      '2026-01-01T00:00:00+00:00',
      'HEAD',
      'wip',
    ])
    const commits = parseGitLogText(text)
    expect(commits[0]!.isHead).toBe(true)
    expect(commits[0]!.refs).toEqual([{ kind: 'detached', label: 'HEAD' }])
  })

  test('empty and sentinel texts parse to no commits', () => {
    expect(parseGitLogText('')).toEqual([])
    expect(parseGitLogText('(no commits)')).toEqual([])
  })

  test('malformed records are skipped, bad dates become null', () => {
    const text =
      'too-few-fields' + RS + record(['abc1234deadbeef', '', 'A', 'not-a-date', '', 'ok subject'])
    const commits = parseGitLogText(text)
    expect(commits).toHaveLength(1)
    expect(commits[0]!.dateIso).toBeNull()
    expect(commits[0]!.subject).toBe('ok subject')
  })
})

describe('parseGitDecorations', () => {
  test('branch without slash is a local branch', () => {
    expect(parseGitDecorations('feature/x, main')).toEqual([
      { kind: 'remote', label: 'feature/x' },
      { kind: 'branch', label: 'main' },
    ])
  })

  test('empty decorations give no refs', () => {
    expect(parseGitDecorations('')).toEqual([])
  })
})

describe('formatGitRelativeTime', () => {
  const now = new Date('2026-12-10T16:00:00Z')

  test('buckets by age', () => {
    expect(formatGitRelativeTime('2026-12-10T15:59:30Z', now)).toBe('just now')
    expect(formatGitRelativeTime('2026-12-10T15:58:00Z', now)).toBe('2m ago')
    expect(formatGitRelativeTime('2026-12-10T09:00:00Z', now)).toBe('7h ago')
    expect(formatGitRelativeTime('2026-12-08T16:00:00Z', now)).toBe('2d ago')
    expect(formatGitRelativeTime('2026-11-12T16:00:00Z', now)).toBe('4w ago')
  })

  test('old commits show the date; invalid input shows a dash', () => {
    expect(formatGitRelativeTime('2025-11-05T16:00:00Z', now)).toBe('2025-11-05')
    expect(formatGitRelativeTime(null, now)).toBe('—')
    expect(formatGitRelativeTime('garbage', now)).toBe('—')
  })

  test('future timestamps read as just now', () => {
    expect(formatGitRelativeTime('2026-12-10T17:00:00Z', now)).toBe('just now')
  })
})

describe('parseGitCommitFilesText', () => {
  test('zips raw status/paths with numstat counts', () => {
    const text = [
      ':100644 100644 aaa bbb M',
      'src/a.ts',
      ':000000 100644 000 ccc A',
      'new/b.ts',
      ':100644 100755 ddd eee T',
      'bin/run.sh',
      ':100644 100644 fff 111 R074',
      'old/name.ts',
      'new/name.ts',
      '3\t1\tsrc/a.ts',
      '12\t0\tnew/b.ts',
      '-\t-\tbin/run.sh',
      '4\t4\t',
      'old/name.ts',
      'new/name.ts',
      '',
    ].join('\0')

    expect(parseGitCommitFilesText(text)).toEqual([
      { status: 'M', path: 'src/a.ts', additions: 3, deletions: 1 },
      { status: 'A', path: 'new/b.ts', additions: 12, deletions: 0 },
      { status: 'T', path: 'bin/run.sh', additions: null, deletions: null },
      {
        status: 'R',
        path: 'new/name.ts',
        previousPath: 'old/name.ts',
        additions: 4,
        deletions: 4,
      },
    ])
  })

  test('preserves whitespace, quotes and backslashes in literal paths', () => {
    const path = ' leading\tand\r\n"quoted"\\name '
    const text = [':100644 100644 aaa bbb M', path, `3\t1\t${path}`, ''].join('\0')
    expect(parseGitCommitFilesText(text)).toEqual([
      { status: 'M', path, additions: 3, deletions: 1 },
    ])
  })

  test('rejects incomplete or misaligned output', () => {
    expect(() => parseGitCommitFilesText(':100644 100644 aaa bbb M\0file')).toThrow()
    const text = [':100644 100644 aaa bbb M', 'file', '1\t1\tother', ''].join('\0')
    expect(() => parseGitCommitFilesText(text)).toThrow()
  })

  test('empty output gives no files', () => {
    expect(parseGitCommitFilesText('')).toEqual([])
  })
})

describe('filterGitCommits', () => {
  test('matches subject, author, hash and refs case-insensitively', () => {
    const commits = parseGitLogText(
      record([
        '0123456789abcdef0123456789abcdef01234567',
        '',
        'Boroman',
        '2026-12-10T15:50:15+01:00',
        'HEAD -> main',
        'feat: panel',
      ]) +
        record([
          '1111222233334444555566667777888899990000',
          '',
          'Ana',
          '2026-12-09T15:50:15+01:00',
          'tag: v1',
          'docs: readme',
        ]),
    )

    expect(filterGitCommits(commits, 'PANEL')).toHaveLength(1)
    expect(filterGitCommits(commits, 'ana')).toHaveLength(1)
    expect(filterGitCommits(commits, '11112222')).toHaveLength(1)
    expect(filterGitCommits(commits, 'v1')).toHaveLength(1)
    expect(filterGitCommits(commits, 'nope')).toHaveLength(0)
    expect(filterGitCommits(commits, '  ')).toHaveLength(2)
  })
})
