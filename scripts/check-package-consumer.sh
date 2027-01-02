#!/bin/sh
# Run from the repo root with a populated pnpm cache. See docs/package-consumer.md.
set -eu
export COREPACK_ENABLE_NETWORK=0 PNPM_CONFIG_IGNORE_SCRIPTS=true PNPM_CONFIG_OFFLINE=true
unset NODE_OPTIONS NODE_PATH
tsc="$PWD/node_modules/typescript/bin/tsc"
consumer=$(mktemp -d)
trap 'rm -rf "$consumer"' EXIT
checksums=$(node scripts/check-package-files.ts "$consumer" "$@")
node --input-type=module - "$consumer" <<'JS'
import { deepStrictEqual } from 'node:assert'
import { readdirSync, writeFileSync } from 'node:fs'
import root from './package.json' with { type: 'json' }
const dir = process.argv[2]
const files = readdirSync(dir).sort()
deepStrictEqual(files, ['converters.tgz', 'engines.tgz', 'recipe-schema.tgz', 'reference-data.tgz', 'techniques.tgz'])
const dependencies = Object.fromEntries(files.map(file =>
  ['@honestonions/' + file.slice(0, -4), 'file:' + file]))
writeFileSync(dir + '/package.json', JSON.stringify({ private: true, packageManager: root.packageManager, dependencies }))
JS
(
  cd "$consumer"
  printf 'overrides:\n  "@honestonions/recipe-schema": file:recipe-schema.tgz\n  "@honestonions/reference-data": file:reference-data.tgz\n' > pnpm-workspace.yaml
  pnpm install --offline --ignore-scripts --prod --no-frozen-lockfile
  cat > consumer.mts <<'TS'
import { fromSchemaOrg } from '@honestonions/converters'
import { buildLibrary, expand } from '@honestonions/engines/core'
import { lintImplementation } from '@honestonions/engines/lint'
import { renderShopping } from '@honestonions/engines/render'
import { shoppingList } from '@honestonions/engines/scale'
import { scheduleProblem } from '@honestonions/engines/schedule'
import type { Bundle } from '@honestonions/recipe-schema'
import { loadLexicon } from '@honestonions/techniques'

declare const input: unknown
const bundle: Bundle = fromSchemaOrg(input, { retrieved: '2026-12-24' })
const library = buildLibrary([bundle])
for (const impl of bundle.implementations) {
  lintImplementation(impl, library)
  const expansion = expand(library, impl.id)
  const list: string = renderShopping(shoppingList(expansion, library), library)
  const problem = scheduleProblem(expansion, library, { lexicon: loadLexicon() })
  const deadline: number | undefined = problem.tasks[0]?.deadline?.at
}
TS
  node "$tsc" --ignoreConfig --module NodeNext --target ES2024 --strict --noEmit \
    --skipLibCheck false --listFiles consumer.mts > checked.txt || { cat checked.txt >&2; exit 1; }
  node --permission --allow-fs-read="$PWD" --no-global-search-paths --input-type=module <<'JS'
import { deepStrictEqual, ok } from 'node:assert'
import { readFileSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import project from './package.json' with { type: 'json' }
import { bundleJsonSchema, StorageConditions } from '@honestonions/recipe-schema'
import schema from '@honestonions/recipe-schema/schema/recipe-graph-2.schema.json' with { type: 'json' }
import conditions from '@honestonions/reference-data/storage-conditions.json' with { type: 'json' }

deepStrictEqual(schema, bundleJsonSchema())
StorageConditions.parse(conditions)

const checked = new Set(readFileSync('checked.txt', 'utf8').trimEnd().split(/\r?\n/))
for (const name of Object.keys(project.dependencies)) {
  const root = realpathSync('node_modules/' + name)
  const pkg = JSON.parse(readFileSync(root + '/package.json'))
  for (const file of pkg.files) {
    if (file.endsWith('.ts') && !file.endsWith('.d.ts')) {
      ok(!checked.has(resolve(root, file)), 'TypeScript read source ' + name + '/' + file)
    }
  }
  for (const [path, target] of Object.entries(pkg.exports)) {
    if (target.types) ok(checked.has(resolve(root, target.types)), 'Unchecked declaration ' + target.types)
    const spec = name + path.slice(1).replace('*', 'typical-us-apartment')
    try {
      if (spec.endsWith('.jsonld')) JSON.parse(readFileSync(new URL(import.meta.resolve(spec))))
      else await import(spec, spec.endsWith('.json') ? { with: { type: 'json' } } : {})
      console.log(spec, 'OK')
    } catch (error) {
      console.error(spec, error.code || error.message)
      process.exitCode = 1
    }
  }
}
JS
)
printf '%s\n' "$checksums"
