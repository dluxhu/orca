#!/usr/bin/env node
// Usage: lost-lines.mjs <upstream ref> <old>..<new> [<old>..<new> ...]
//        lost-lines.mjs --merged <old tag> <tag> <branch> [<branch> ...]
// Lists the lines of our own change that <new> no longer has (`+`; `+u`: upstream has the line now),
// and the upstream lines our change removed that are back (`-`). A merge can drop a fix without a
// conflict or a red test. Our own change is the diff from the merge base with <upstream ref>.
// --merged takes as <old> the branch before <tag> came in, against <old tag>. A line shows once, at
// the first branch: name the branches in release order.
import { execFileSync } from 'node:child_process'

const git = (...args) =>
  execFileSync('git', args, {
    encoding: 'utf8',
    maxBuffer: 1 << 30,
    stdio: ['ignore', 'pipe', 'ignore']
  })
const generated = [
  ':!*.generated.*',
  ':!pnpm-lock.yaml',
  ':(exclude,glob)**/locales/[!e]*.json',
  ':(exclude,glob)**/locales/es.json'
]

function ownChange(ref, upstream) {
  const base = git('merge-base', ref, upstream).trim()
  const change = { '+': new Map(), '-': new Map() }
  let file = ''
  for (const line of git('diff', '-M', '--unified=0', base, ref, '--', ...generated).split('\n')) {
    if (line.startsWith('--- ') || line.startsWith('+++ ')) {
      file = line === '+++ /dev/null' ? file : line.slice(6)
    } else if (line[0] === '+' || line[0] === '-') {
      const text = line.slice(1).trim()
      if (/\w.*\w.*\w/.test(text)) {
        change[line[0]].set(text, change[line[0]].get(text) ?? file)
      }
    }
  }
  return change
}

function linesOf(ref, files) {
  const blobs = execFileSync('git', ['cat-file', '--batch'], {
    input: [...files].map((file) => `${ref}:${file}\n`).join(''),
    encoding: 'utf8',
    maxBuffer: 1 << 30
  })
  return new Set(blobs.split('\n').map((line) => line.trim()))
}

const reported = new Set()

function report(name, old, next, upstream, oldUpstream = upstream) {
  const before = ownChange(old, oldUpstream)
  const after = ownChange(next, upstream)
  const kept = [...before['+']].filter(([text]) => !after['+'].has(text))
  const undone = [...before['-']].filter(([text]) => !after['-'].has(text))
  const files = new Set([...kept, ...undone, ...after['+']].map(([, file]) => file))
  const upstreamHas = linesOf(git('merge-base', next, upstream).trim(), files)
  const nextHas = linesOf(next, files)
  const rows = [
    ...kept
      .filter(([text]) => !nextHas.has(text) || upstreamHas.has(text))
      .map(([text, file]) => [upstreamHas.has(text) ? '+u' : '+', file, text]),
    ...undone.filter(([text]) => nextHas.has(text)).map(([text, file]) => ['-', file, text])
  ]
    .filter((row) => !reported.has(row.join()) && reported.add(row.join()))
    .sort((a, b) => a[1].localeCompare(b[1]))
  console.log(`=== ${name}: ${before['+'].size} own lines, ${rows.length} to look at`)
  let shown = ''
  for (const [mark, file, text] of rows) {
    if (file !== shown) {
      console.log(`  ${file}`)
      shown = file
    }
    console.log(`    ${mark} ${text.slice(0, 160)}`)
  }
}

const args = process.argv.slice(2)
if (args[0] === '--merged' && args.length > 3) {
  const [, oldTag, tag, ...branches] = args
  for (const branch of branches) {
    // The oldest first-parent commit that has <tag> brought it in, by itself or with a base branch.
    const since = `${tag}..${branch}`
    const withTag = new Set(git('rev-list', '--ancestry-path', since).split('\n'))
    const merge = git('rev-list', '--first-parent', since)
      .trim()
      .split('\n')
      .findLast((commit) => withTag.has(commit))
    if (merge) {
      report(branch, `${merge}^1`, branch, tag, oldTag)
    } else {
      console.log(`=== ${branch}: ${tag} was not merged into it`)
    }
  }
} else if (args.length > 1 && args.slice(1).every((pair) => pair.includes('..'))) {
  for (const pair of args.slice(1)) {
    report(pair, ...pair.split('..'), args[0])
  }
} else {
  console.error(
    'usage: lost-lines.mjs --merged <old tag> <tag> <branch>... | <upstream ref> <old>..<new>...'
  )
  process.exit(64)
}
