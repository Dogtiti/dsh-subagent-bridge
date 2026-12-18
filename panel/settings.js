import { diagnostic, locale, setText, t, translate } from './subagent-bridge?asset=i18n.js'
import { msg, problem, option, $, el, button, types, typeName, call, error, folder, glyph } from './subagent-bridge?asset=common.js'

// The overview shows the effective assignment. Only the open editor owns a
// working copy. Closing it never changes the draft or writes a policy.
const routeIcons = {
  coding: 'm6 5-4 5 4 5m8-10 4 5-4 5M12 3 8 17',
  ui: 'M3 3h14v14H3zM3 7h14m-9 0v10',
  documentation: 'M4 2h8l4 4v12H4zM12 2v5h4M7 10h6m-6 4h4',
  review: 'M10 2c2 2 5 2 7 3v5q0 5-7 8-7-3-7-8V5q4-1 7-3ZM7 10l2 2 4-4',
  complex: 'm10 2 8 5-8 5-8-5zM2 11l8 5 8-5',
  research: 'M14 8.5a5.5 5.5 0 1 1-11 0 5.5 5.5 0 0 1 11 0ZM13 13l5 5',
  other: 'M4 5h12M4 10h12M4 15h12',
}
const shortName = (model) => model.slice(model.indexOf('/') + 1)
const candidate = (entry) => typeof entry === 'string' ? { model: entry } : { ...entry }
function pool(route) {
  return {
    pool: (route?.pool ?? (Array.isArray(route) ? route : route ? [route] : [])).map(candidate),
    fallback: (route?.fallback ?? []).map(candidate),
    strategy: route?.strategy === 'random' ? 'random' : 'round_robin',
  }
}
let catalog = [], planner, executor, routes, scope, dirty
const editor = $('editor')
function changed() {
  dirty = true
  $('notice').className = ''
  setText($('notice'), msg('unsaved'))
}
function assignment(node, route) {
  const names = route.pool.map((m) => m.model)
  node.title = names.join(', ')
  setText(node, names.length ? shortName(names[0]) + (names.length > 1 ? '  +' + (names.length - 1) : '') : msg('pickExecutor'))
}
function renderRoles() {
  if (planner === 'caller') {
    setText($('planName'), msg('caller'))
    $('planName').title = ''
  } else assignment($('planName'), pool(planner))
  assignment($('execName'), executor)
  $('executor').classList.toggle('unset', !executor.pool.length)
  for (const row of $('routes').children) {
    const route = routes[row.dataset.route]
    const inherited = !route.pool.length
    row.querySelector('small').hidden = !inherited
    if (inherited) row.title = executor.pool.map((m) => m.model).join(', ')
    else row.removeAttribute('title')
    const name = row.querySelector('strong')
    name.hidden = inherited && !executor.pool.length
    assignment(name, inherited ? executor : route)
  }
}
function editRole(kind, key) {
  const planning = kind === 'planner'
  const data = pool(planning ? planner === 'caller' ? null : planner : key ? routes[key] : executor)
  let list = data.pool
  const search = $('findModel')
  const choices = $('models')
  setText($('editTitle'), key ? () => typeName(key) : msg(planning ? 'planning' : 'execution'))
  $('poolTools').hidden = planning
  $('resetRoute').hidden = !key
  $('strategy').value = data.strategy
  search.value = ''

  function select(model) {
    if (planning) list.length = 0
    if (model) list.push({ model })
    search.value = ''
    renderSelection()
    search.focus()
  }
  function filterModels() {
    const query = search.value.trim()
    const match = (name) => name.toLowerCase().includes(query.toLowerCase())
    choices.replaceChildren()
    function choice(model, name) {
      const picked = model ? list.some(m => m.model === model) : !list.length
      const option = button(null, () => select(model))
      option.append(el('span', name), glyph(picked ? 'M3 10l5 5 9-10' : 'M4 10h12M10 4v12'))
      option.disabled = picked || list.length >= 32
      if (model) {
        option.title = model
        option.setAttribute('aria-label', model)
      }
      choices.append(option)
    }
    if (planning && match('codex ' + t('caller'))) choice(null, msg('caller'))
    if (/^[^/\s]+\/\S+$/.test(query) && !catalog.includes(query)) choice(query, msg('useModel', query))
    let provider
    for (const model of catalog) {
      if (!match(model)) continue
      const next = model.split('/')[0]
      if (next !== provider) choices.append(el('h3', next))
      provider = next
      choice(model, shortName(model))
    }
    if (!choices.childElementCount) choices.append(el('p', msg('modelHint')))
    choices.scrollTop = 0
  }
  function renderSelection() {
    const reserve = list === data.fallback
    setText($('primaryPool'), () => [t('candidates'), data.pool.length || ''].join(' ').trim())
    setText($('reservePool'), () => [t('reserves'), data.fallback.length || ''].join(' ').trim())
    $('primaryPool').setAttribute('aria-pressed', String(!reserve))
    $('reservePool').setAttribute('aria-pressed', String(reserve))
    $('reservePool').disabled = !data.pool.length && !data.fallback.length
    $('strategy').hidden = reserve || data.pool.length < 2
    const selected = $('selectedModels')
    selected.replaceChildren()
    if (!list.length) selected.append(el('p', msg(planning ? 'caller' : reserve ? 'fallback' : key ? 'routeHint' : 'executionHelp')))
    list.forEach((entry, index) => {
      const row = el('div', null, 'model')
      const name = el('span', entry.model)
      name.title = entry.model
      const effort = el('select')
      effort.dataset.label = 'effort'
      translate(effort)
      for (const level of new Set(['', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', entry.reasoningEffort ?? '']))
        effort.add(option(level || 'defaultEffort', level))
      effort.value = entry.reasoningEffort ?? ''
      effort.onchange = () => { entry.reasoningEffort = effort.value || undefined }
      const remove = button(null, () => {
        list.splice(index, 1)
        renderSelection()
        search.focus()
      }, 'remove')
      remove.append(glyph('M5 5l10 10M15 5 5 15'))
      remove.dataset.label = 'remove'
      translate(remove)
      row.append(name, effort, remove)
      selected.append(row)
    })
    const missingPrimary = !data.pool.length && !!data.fallback.length
    $('applyEdit').disabled = missingPrimary
    $('poolWarning').hidden = !missingPrimary
    filterModels()
  }
  for (const [id, items] of [['primaryPool', data.pool], ['reservePool', data.fallback]]) {
    $(id).onclick = () => {
      list = items
      search.value = ''
      renderSelection()
    }
  }
  search.oninput = filterModels
  editor.onkeydown = e => {
    if (e.isComposing || (e.target !== search && !choices.contains(e.target))) return
    const buttons = [...choices.querySelectorAll('button:enabled')]
    if (e.target === search && e.key === 'Enter') {
      e.preventDefault()
      if (search.value.trim()) buttons[0]?.click()
    } else if (['ArrowUp', 'ArrowDown'].includes(e.key)) {
      e.preventDefault()
      const next = buttons.indexOf(e.target) + (e.key === 'ArrowUp' ? -1 : 1)
      const target = buttons[next] ?? search
      target.focus()
    }
  }
  function apply() {
    data.strategy = $('strategy').value
    if (planning) planner = data.pool[0] || 'caller'
    else if (key) routes[key] = data
    else executor = data
    renderRoles()
    changed()
    editor.close()
  }
  $('resetRoute').onclick = () => {
    data.pool.length = data.fallback.length = 0
    apply()
  }
  $('applyEdit').onclick = apply
  renderSelection()
  editor.showModal()
}
$('closeEditor').onclick = $('cancelEdit').onclick = () => editor.close()
$('planner').onclick = () => editRole('planner')
$('executor').onclick = () => editRole('executor')
$('profile').oninput = changed
for (const input of document.querySelectorAll('.stepper input')) {
  for (const increase of [false, true]) {
    const control = button(null, () => {
      if (increase) input.stepUp()
      else input.stepDown()
      changed()
    })
    control.append(glyph(increase ? 'M4 10h12M10 4v12' : 'M4 10h12'))
    control.dataset.label = (increase ? 'increase' : 'decrease') + (input.id === 'revisions' ? 'Revisions' : 'Concurrency')
    translate(control)
    if (increase) input.after(control)
    else input.before(control)
  }
}
const modeInputs = $('profile').elements.namedItem('mode')
function describeMode() {
  setText($('modeHelp'), msg(modeInputs.value + 'Help'))
}
for (const input of modeInputs) input.onchange = describeMode

let checkingHooks = false
async function updateHooks(action) {
  if (checkingHooks) return
  if (action === 'remove' && !confirm(t('removePrompt'))) return
  checkingHooks = true
  const state = $('hookState'),
    help = $('hookHelp'),
    install = $('installHooks'),
    remove = $('removeHooks')
  $('checkHooks').disabled = install.disabled = remove.disabled = true
  try {
    const data = await call('codexHooks', { action, confirm: action !== 'status' })
    const seen = data.installed && data.lastSeenAt && !data.needsUpdate
    setText(
      state,
      msg(data.needsUpdate ? 'updateNeeded' : seen ? 'received' : data.installed ? 'installed' : 'unconfigured'),
    )
    state.className = 'phase ' + (seen ? 'completed' : data.installed ? 'waiting' : '')
    install.hidden = data.installed && !data.needsUpdate
    setText(install, msg(data.needsUpdate ? 'update' : 'installHooks'))
    remove.hidden = !data.installed
    install.disabled = !!data.issue
    setText(help, () => {
      if (data.issue) return diagnostic(data.issue)
      if (data.needsUpdate) return t('updateHelp')
      if (seen) return t('seen', new Date(data.lastSeenAt).toLocaleString(locale))
      if (data.installed) return t('trust')
      return (action === 'remove' ? t('removed') : '') + t('setupHelp')
    })
  } catch (e) {
    setText(state, msg('checkFailed'))
    state.className = 'phase danger'
    setText(help, problem(e))
  } finally {
    checkingHooks = false
    $('checkHooks').disabled = remove.disabled = false
  }
}
$('checkHooks').onclick = () => updateHooks('status')
$('installHooks').onclick = () => updateHooks('install')
$('removeHooks').onclick = () => updateHooks('remove')

async function loadProfile(cwd = '') {
  const { profile: p } = await call('policy', { cwd })
  displayProfile(p, cwd)
}
function displayProfile(p, cwd) {
  scope = cwd
  dirty = false
  setText($('scopeName'), scope ? folder(scope) : msg('allProjects'))
  $('scopeName').title = scope
  modeInputs.value = p.mode ?? 'auto'
  describeMode()
  setText($('notice'), '')
  planner = p.planner ?? 'caller'
  executor = pool(p.executor)
  routes = Object.create(null)
  $('routes').replaceChildren()
  for (const key of new Set([...types, ...Object.keys(p.routes)])) {
    routes[key] = pool(p.routes[key])
    const row = button(null, () => editRole('route', key))
    row.dataset.route = key
    row.setAttribute('aria-haspopup', 'dialog')
    row.append(glyph(routeIcons[key] ?? routeIcons.other), el('span', () => typeName(key)),
      el('small', msg('defaultRoute')), el('strong'), glyph('m8 5 5 5-5 5'))
    $('routes').append(row)
  }
  renderRoles()
  $('revisions').value = p.maxRevisions
  $('concurrency').value = p.concurrency
  $('independent').checked = !!p.independentReview
  $('escalate').checked = !!p.escalate
  $('save').disabled = false
  $('profile').inert = false
}
$('changeScope').onclick = () => {
  $('project').value = scope ?? ''
  $('scopeDialog').showModal()
}
$('scopeForm').querySelector('button').onclick = () => $('scopeDialog').close()
$('scopeForm').onsubmit = async (e) => {
  e.preventDefault()
  if (dirty && !confirm(t('discardPrompt'))) return
  $('load').disabled = true
  try {
    await loadProfile($('project').value.trim())
    error()
  } catch (e) {
    error(e)
  } finally {
    $('load').disabled = false
    $('scopeDialog').close()
  }
}
$('profile').onsubmit = async (e) => {
  e.preventDefault()
  const notice = $('notice')
  const invalid = (key) => {
    setText(notice, msg(key))
    notice.className = 'danger'
  }
  $('save').disabled = true
  $('profile').inert = $('changeScope').disabled = true
  try {
    const mode = modeInputs.value
    if (mode !== 'off' && !executor.pool.length) return invalid('needDefaultExecutor')
    if (!planner) return invalid('needPlanner')
    const effective = await call('configure', {
      cwd: scope,
      profile: {
        mode,
        planner,
        executor: executor.pool.length ? executor : undefined,
        routes: Object.fromEntries(Object.entries(routes).filter(([, route]) => route.pool.length)),
        concurrency: +$('concurrency').value,
        maxRevisions: +$('revisions').value,
        independentReview: $('independent').checked,
        escalate: $('escalate').checked,
      },
    })
    // Clearing a project override can reveal a parent route.
    displayProfile(effective, scope)
    setText(notice, msg('saved'))
    notice.className = 'success'
  } catch (e) {
    setText(notice, problem(e))
    notice.className = 'danger'
  } finally {
    $('profile').inert = $('changeScope').disabled = false
    $('save').disabled = false
  }
}

let loaded
export async function enter() {
  void updateHooks('status')
  if (!loaded) {
    loaded = loadProfile().then(async () => {
      catalog = await call('models')
      if (editor.open) $('findModel').oninput()
    }).catch(e => { loaded = undefined; throw e })
  }
  await loaded
}
export function update({ projects }) {
  $('knownProjects').replaceChildren(...projects.map(path => new Option(path, path)))
}
