import assert from 'node:assert/strict'
import { readFile, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

assert.equal(process.argv.length, 2, 'This verifier takes no arguments')
const root = fileURLToPath(new URL('../docs/specs/storage-workbench/', import.meta.url))
const files = (await readdir(root)).filter((name) => name.endsWith('.md')).sort()
const documents = []
const definitions = new Map()
const failures = []
const identifier = /\b(?:REQ-\d{3}|NFR-\d{2}|MOD-\d{2}|DS-\d{2}|WP-\d{2}|AT-\d{3}|ADR-\d{2})\b/g
const definition = /^(?:#{2,3}\s+|\|\s*)((?:REQ-\d{3}|NFR-\d{2}|MOD-\d{2}|DS-\d{2}|WP-\d{2}|AT-\d{3}|ADR-\d{2}))(?=\s|\|)/

for (const name of files) {
  const bytes = await readFile(path.join(root, name))
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    failures.push(`${name}: invalid UTF-8`)
    continue
  }
  if (text.includes('\ufffd')) failures.push(`${name}: replacement character`)
  const lines = text.split(/\r?\n/)
  let fence = null
  const prose = []
  for (const [index, line] of lines.entries()) {
    const marker = line.match(/^\s{0,3}(`{3,}|~{3,})(.*)$/)
    if (marker) {
      if (!fence) fence = { character: marker[1][0], length: marker[1].length }
      else if (marker[1][0] === fence.character && marker[1].length >= fence.length && !marker[2].trim()) fence = null
      continue
    }
    if (fence) continue
    const location = `${name}:${index + 1}`
    prose.push({ line, location })
    const match = line.match(definition)
    if (match) {
      const previous = definitions.get(match[1])
      if (previous) failures.push(`${location}: duplicate ${match[1]} (first: ${previous})`)
      else definitions.set(match[1], location)
    }
  }
  if (fence) failures.push(`${name}: unclosed Markdown fence`)
  documents.push({ name, prose })
}

let references = 0
let links = 0
for (const { name, prose } of documents) {
  for (const { line, location } of prose) {
    for (const [reference] of line.matchAll(identifier)) {
      references += 1
      if (!definitions.has(reference)) failures.push(`${location}: undefined ${reference}`)
    }
    for (const match of line.matchAll(/\[[^\]]*\]\(([^\s)]+)\)/g)) {
      const target = match[1]
      if (/^[a-z][a-z\d+.-]*:/i.test(target) || target.startsWith('#')) continue
      links += 1
      try {
        const destination = path.resolve(root, path.dirname(name), decodeURIComponent(target.split('#')[0]))
        await stat(destination)
      } catch {
        failures.push(`${location}: missing local link ${target}`)
      }
    }
    if (name === '01-requirements.md' && /^\| (?:REQ-\d{3}|NFR-\d{2})\b/.test(line) && !/AT-\d{3}/.test(line)) {
      failures.push(`${location}: requirement has no acceptance reference`)
    }
  }
}

if (failures.length) {
  console.error(failures.join('\n'))
  process.exitCode = 1
} else {
  console.log(`Storage specs: ${documents.length} documents, ${definitions.size} definitions, ${references} references, ${links} local links passed.`)
  console.log('Checked UTF-8, definition uniqueness, explicit reference closure, requirement-to-acceptance links and fenced code blocks. Remote URLs, anchors and semantic correctness are not checked.')
}
