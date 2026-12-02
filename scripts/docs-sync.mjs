#!/usr/bin/env node
// Which skills does a docs change touch? Every skill.json lists the pages it was built from
// (`sources`, paths in fingerprintjs/docs); docs-sync.lock.json holds the docs commit the skills
// were last synced to. Given a checkout of the docs repo at a newer commit, this diffs the two
// over the listed pages, writes a brief for the agent and a PR body under .docs-sync/, and moves
// the lock forward. Exits 0 either way; `changed` in $GITHUB_OUTPUT says whether a PR is due.
//
//   node scripts/docs-sync.mjs --docs .docs --commit <sha>
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, writeFileSync, existsSync, appendFileSync } from 'node:fs'
import { join } from 'node:path'

const args = Object.fromEntries(process.argv.slice(2).map((a, i, all) => (a.startsWith('--') ? [a.slice(2), all[i + 1]] : [])).filter((x) => x.length))
const docs = args.docs ?? '.docs'
const lock = JSON.parse(readFileSync('docs-sync.lock.json', 'utf8'))
const git = (...a) => execFileSync('git', ['-C', docs, ...a], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
const to = args.commit ?? git('rev-parse', 'HEAD').trim()
const from = lock.commit

const skills = readdirSync('skills')
  .map((id) => ({ id, ...JSON.parse(readFileSync(join('skills', id, 'skill.json'), 'utf8')) }))
  .filter((s) => Array.isArray(s.sources) && s.sources.length)
const watched = [...new Set(skills.flatMap((s) => s.sources))]

// A source that no longer exists at the new commit is a rename or a removal: still a change the
// skill owner must see, so it is reported rather than silently dropped.
const missing = watched.filter((p) => !existsSync(join(docs, p)))

let changedPaths
try {
  changedPaths = git('diff', '--name-only', from, to, '--', ...watched).split('\n').filter(Boolean)
} catch {
  // The lock commit is gone from history (force push): compare against the previous commit so
  // the run still reports something rather than nothing, and say so.
  changedPaths = git('diff', '--name-only', `${to}~1`, to, '--', ...watched).split('\n').filter(Boolean)
  console.warn(`lock commit ${from} not in docs history; diffed ${to}~1..${to} instead`)
}
const affected = skills.map((s) => ({ id: s.id, paths: s.sources.filter((p) => changedPaths.includes(p)) })).filter((s) => s.paths.length)

const out = (k, v) => {
  if (!process.env.GITHUB_OUTPUT) return console.log(`${k}=${v}`)
  const d = `EOF_${Math.random().toString(36).slice(2)}`
  appendFileSync(process.env.GITHUB_OUTPUT, `${k}<<${d}\n${v}\n${d}\n`)
}

if (!affected.length && !missing.length) {
  console.log(`no watched page changed between ${from.slice(0, 7)} and ${to.slice(0, 7)}`)
  out('changed', 'false')
  process.exit(0)
}

mkdirSync('.docs-sync', { recursive: true })
const compare = `https://github.com/${lock.repo}/compare/${from}...${to}`
const diff = changedPaths.length ? git('diff', from, to, '--', ...changedPaths) : ''
writeFileSync('.docs-sync/diff.patch', diff)

const pageList = affected.map((s) => `- \`${s.id}\`: ${s.paths.map((p) => `\`${p}\``).join(', ')}`).join('\n')
const missingList = missing.map((p) => `- \`${p}\` (no longer exists at ${to.slice(0, 7)}; listed by ${skills.filter((s) => s.sources.includes(p)).map((s) => `\`${s.id}\``).join(', ')})`).join('\n')

writeFileSync(
  '.docs-sync/brief.md',
  [
    `Pages in ${lock.repo} that these skills were built from changed between commits ${from} and ${to}.`,
    'Bring each affected skill in line with the new page text. The full new pages are checked out under',
    `\`${docs}/\`; the diff is in \`.docs-sync/diff.patch\`.`,
    '',
    '## Affected skills and the pages that changed',
    pageList,
    missingList ? `\n## Pages that no longer exist\n${missingList}\nSay so in the skill (a comment next to the stale link is enough) and do not guess a replacement.` : '',
    '',
    '## Rules',
    '- Edit only the skills listed above: their SKILL.md, snippets and skill.json. Touch nothing else, not the lock file, not `.docs/`.',
    '- Change only what the docs change calls for. Keep the skill\'s structure, tone and length; a docs rewording that changes no meaning needs no skill edit.',
    '- If `mintlify/docs/use-case-tutorials-overview.mdx` changed, set each `useCases[].summary` in skill.json to that tile\'s text on the overview, verbatim.',
    '- Snippets must keep working: a renamed field or option in the docs is renamed in the snippet too.',
    '- Do not add new use cases or skills; if the overview gained a tile no skill covers, note it in `.docs-sync/notes.md` instead.',
    '- Finish by writing `.docs-sync/notes.md`: one line per skill on what you changed, or "no edit needed" and why.',
  ].join('\n')
)

const MAX_DIFF = 40_000
const shownDiff = diff.length > MAX_DIFF ? `${diff.slice(0, MAX_DIFF)}\n… (truncated, ${diff.length} chars in full; see the compare link)` : diff
writeFileSync(
  '.docs-sync/pr-body.md',
  [
    `Pages these skills were built from changed in [${lock.repo}](${compare}) (${from.slice(0, 7)} → ${to.slice(0, 7)}).`,
    '',
    pageList,
    missingList ? `\nNo longer exist at the new commit:\n${missingList}` : '',
    '',
    '`docs-sync.lock.json` moves to the new commit in this PR, so merging it marks these pages as synced.',
    'Edits to the skills, if any, were drafted by the agent step from the diff below; review them against the page, not the diff alone.',
    '',
    '<details><summary>Docs diff</summary>',
    '',
    '```diff',
    shownDiff,
    '```',
    '',
    '</details>',
  ].join('\n')
)

const title = affected.map((s) => s.id.replace(/^fingerprint-/, '')).join(', ')
writeFileSync('docs-sync.lock.json', JSON.stringify({ ...lock, commit: to }, null, 2) + '\n')
out('changed', 'true')
out('title', title)
console.log(`changed: ${changedPaths.join(', ') || '(none)'}${missing.length ? `; missing: ${missing.join(', ')}` : ''}`)
console.log(`affected: ${title}`)
