// Fails when a string passed to t(), translate() or msg() has no entry in the translation dictionaries.
//
//   node scripts/i18n-check.mjs          check
//   node scripts/i18n-check.mjs --list   print every key that is missing (for translators)
//
// Portuguese is the source language: `en.ts` maps Portuguese text to English. A few older strings were written in
// English; `pt.ts` maps those to Portuguese. A key that reads the same in both languages is listed in `en.ts`
// with an identical value.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const root = fileURLToPath(new URL('..', import.meta.url))
const ts = createRequire(import.meta.url)('typescript')

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) return entry.name === 'i18n' || entry.name === 'demo' ? [] : files(full)
    return /\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [full] : []
  })
}

const used = new Map()
for (const file of files(join(root, 'src'))) {
  const text = readFileSync(file, 'utf8')
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
  const visit = (node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^(t|translate|msg)$/.test(node.expression.text)) {
      const [first] = node.arguments
      if (first && (ts.isStringLiteral(first) || ts.isNoSubstitutionTemplateLiteral(first))) {
        if (!used.has(first.text)) used.set(first.text, relative(root, file).replace(/\\/g, '/'))
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
}

const load = async (name) => {
  // The dictionaries are plain TypeScript objects; strip the types and evaluate them.
  const code = readFileSync(join(root, 'src', 'i18n', `${name}.ts`), 'utf8')
  const js = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } }).outputText
  const module = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`)
  return module[name]
}
const en = await load('en')
const pt = await load('pt')

const missing = [...used].filter(([key]) => !(key in en) && !(key in pt))
const unused = [...Object.keys(en), ...Object.keys(pt)].filter((key) => !used.has(key))

if (process.argv.includes('--list')) {
  for (const [key, file] of missing) console.log(`${file}\t${key}`)
}
if (missing.length) {
  console.error(`i18n: ${missing.length} string(s) have no translation. Run with --list to see them.`)
  process.exit(1)
}
console.log(`i18n: ${used.size} strings, all translated${unused.length ? ` (${unused.length} dictionary entries are not used in code)` : ''}.`)
