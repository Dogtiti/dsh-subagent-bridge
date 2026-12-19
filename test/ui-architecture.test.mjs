import assert from 'node:assert/strict'
import test from 'node:test'
import { checkUI } from '../integration/ui-architecture.mjs'

function check(extra) {
  return checkUI(new Map(Object.entries({
    'client.tsx': "import { Studio } from '@/app/Studio'",
    'app/Studio.tsx': "import { Space } from '@/features/collaboration'",
    'features/collaboration/index.ts': "export { Space } from './Space'",
    'features/collaboration/Space.tsx': "import { useOrbit } from './hooks/useOrbit'",
    'features/collaboration/hooks/useOrbit.ts': "import type { Cue } from '@/graphics/types'",
    'features/tasks/index.ts': '',
    'features/topology/index.ts': '',
    'features/insights/index.ts': '',
    'graphics/types.ts': "import type { SceneEvent } from '../../shared/collaboration.js'",
    ...extra,
  })))
}

test('Studio keeps one root entry, named page exports and private hooks', () => {
  assert.deepEqual(check({}), [])
  const invalid = check({
    'Extra.tsx': '',
    'components/controls.tsx': '',
    'features/tasks/components/item.tsx': '',
    'features/tasks/PrivateCard.tsx': '',
    'features/tasks/hooks/counter.ts': '',
    'features/tasks/useFilters.ts': '',
    'features/tasks/page.css': '',
  })
  assert.equal(invalid.length, 7)
  for (const message of invalid) assert.match(message, /Invalid UI path/)
})

test('cross-feature dependencies and imports of private page files fail through aliases and relative paths', () => {
  for (const code of [
    "import { Space } from '@/features/collaboration'",
    "export * from '../collaboration/hooks/useOrbit'",
    "type Data = import('../collaboration/Space.js').SpaceData",
    "const view = import('@/features/collaboration/Space')",
    "const p = '../collaboration/Space'; require(p)",
    "import '../collaboration/space.module.css'",
    "import '../../../server/workflows.js'",
  ]) {
    assert.match(check({ 'features/tasks/model.ts': code }).join(), /Forbidden dependency/, code)
  }
  assert.match(check({ 'app/Studio.tsx': "export * from '../features/tasks/components/Drawer'" }).join(), /Forbidden/)
  assert.match(check({ 'app/Studio.tsx': 'import(path)' }).join(), /literal import/)
})

test('shared code cannot depend on features or the shell and pages do not fetch directly', () => {
  assert.match(check({ 'graphics/orbit.ts': "import '@/features/collaboration/replay'" }).join(), /Forbidden/)
  assert.match(check({ 'components/ui/Button.tsx': "import '@/app/context'" }).join(), /Forbidden/)
  assert.match(check({ 'services/runtime.ts': "import '../app/Studio'" }).join(), /Forbidden/)
  assert.match(check({ 'features/tasks/Tasks.tsx': "window.fetch('/data')" }).join(), /services/)
  assert.deepEqual(check({ 'services/runtime.ts': "fetch('/data')" }), [])
})

test('CSS Modules validate scope and class ownership, including selectors left behind by a move', () => {
  const page = {
    'features/tasks/Tasks.tsx': "import s from './tasks.module.css'; const el = <div className={s.row} />",
    'features/tasks/tasks.module.css': '.row { opacity: .75 }',
  }
  assert.deepEqual(check({ ...page, 'features/tasks/Tasks.tsx': page['features/tasks/Tasks.tsx'] + '; const f = s => s.missing' }), [])
  assert.match(check({ ...page, 'features/tasks/tasks.module.css': '.row + .tools {}' }).join(), /unused local class .tools/)
  assert.match(check({ ...page, 'features/tasks/tasks.module.css': '.card {}' }).join(), /Unknown class row/)
  assert.match(check({ ...page, 'styles/tasks.module.css': '' }).join(), /Duplicate CSS module/)
  assert.match(check({ 'styles/extra.module.css': ':global(body) {}' }).join(), /keep CSS Modules local/)
})
