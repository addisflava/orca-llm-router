// Native, dependency-free injection of the router provider into agents that
// build their model picker from their own config file. Mirrors what CCR and
// OmniRoute do with per-agent setup commands. Only URLs, model ids and the local
// gateway token are written — never a provider secret. Every write is atomic and
// backed up so disabling the agent restores the user's original file.
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { createHash } from 'node:crypto'
import { decodeSyntheticModelId } from './agent-catalog.mjs'

const home = (...parts) => join(process.env.HOME || homedir(), ...parts)
const xdgConfig = (name, ...parts) => join(process.env.XDG_CONFIG_HOME || home('.config'), name, ...parts)
const stateHome = process.env.XDG_STATE_HOME || (process.platform === 'win32' ? home('AppData', 'Local') : home('.local', 'state'))

// The plugin name in the managed block; the legacy spelling is still recognised
// so an upgrade can remove blocks written by older versions.
const BEGIN = '# BEGIN LLM Router for Orca agent provider'
const END = '# END LLM Router for Orca agent provider'
const LEGACY_BEGIN = '# BEGIN Orca LLM Router agent provider'
const LEGACY_END = '# END Orca LLM Router agent provider'
const BACKUP_DIR = join(stateHome, 'orca-llm-router', 'agent-config-backups')
const LEGACY_BACKUP_DIR = join(tmpdir(), 'orca-llm-router', 'agent-config-backups')
export const AGENT_CONFIG_BACKUP_DIR = BACKUP_DIR

export const AGENT_CONFIG_TARGETS = {
  claude: { settings: home('.claude', 'settings.json') },
  codebuddy: {
    settings: home('.codebuddy', 'settings.json'),
    models: home('.codebuddy', 'models.json')
  },
  gemini: { env: home('.gemini', '.env'), settings: home('.gemini', 'settings.json') },
  'qwen-code': { env: home('.qwen', '.env'), settings: home('.qwen', 'settings.json') },
  aider: { yaml: home('.aider.conf.yml') },
  goose: { yaml: xdgConfig('goose', 'config.yaml') },
  continue: { yaml: home('.continue', 'config.yaml') },
  kimi: { toml: home('.kimi', 'config.toml') },
  jcode: { toml: home('.jcode', 'config.toml') },
  crush: { json: xdgConfig('crush', 'crush.json') },
  droid: { json: home('.factory', 'settings.json') },
  openclaw: { json: home('.openclaw', 'openclaw.json') },
  ompModels: { yaml: home('.omp', 'agent', 'models.yml') },
  ompConfig: { yaml: home('.omp', 'agent', 'config.yml') },
  hermes: { yaml: home('.hermes', 'config.yaml'), env: home('.hermes', '.env') },
  kilo: { json: home('.local', 'share', 'kilo', 'auth.json') },
  kiloConfig: { json: xdgConfig('kilo', 'kilo.jsonc') },
  cline: { state: home('.cline', 'data', 'globalState.json'), secrets: home('.cline', 'data', 'secrets.json') }
}

// Pi reads its provider/model catalog from a "coding agent dir". CCR uses the
// same trick: write models.json there and point PI_CODING_AGENT_DIR at it at
// launch, so every router model appears in `pi --list-models` and /model picker.
export const PI_AGENT_DIR = join(tmpdir(), 'orca-llm-router', 'pi-agent')
export const PI_SESSION_DIR = join(PI_AGENT_DIR, 'sessions')

// Kilo is an OpenCode fork and honours KILO_CONFIG like OpenCode honours
// OPENCODE_CONFIG, so the full provider list can live in a generated file
// instead of the user's ~/.config/kilo/kilo.jsonc.
export const KILO_CONFIG_FILE = join(tmpdir(), 'orca-llm-router', 'kilo.json')

// One entry per agent the panel can switch on. `installed` decides whether the
// agent already has its own config home; the router never creates a folder for
// an agent that is not installed. `paths` is what a disable restores.
const AGENT_GROUPS = {
  // ~/.claude/settings.json is also written by Claude Code itself (model
  // choice, hooks, permissions), so it is restored key by key by
  // restoreClaudeGlobalEnv() instead of from a whole-file backup.
  claude: { installed: () => existsSync(home('.claude')), paths: [] },
  codebuddy: { installed: () => existsSync(home('.codebuddy')), paths: [AGENT_CONFIG_TARGETS.codebuddy.settings, AGENT_CONFIG_TARGETS.codebuddy.models] },
  gemini: { installed: () => existsSync(home('.gemini')), paths: [AGENT_CONFIG_TARGETS.gemini.env, AGENT_CONFIG_TARGETS.gemini.settings] },
  'qwen-code': { installed: () => existsSync(home('.qwen')), paths: [AGENT_CONFIG_TARGETS['qwen-code'].env, AGENT_CONFIG_TARGETS['qwen-code'].settings] },
  aider: { installed: () => existsSync(AGENT_CONFIG_TARGETS.aider.yaml) || existsSync(home('.aider')), paths: [AGENT_CONFIG_TARGETS.aider.yaml] },
  goose: { installed: () => existsSync(xdgConfig('goose')), paths: [AGENT_CONFIG_TARGETS.goose.yaml] },
  continue: { installed: () => existsSync(home('.continue')), paths: [AGENT_CONFIG_TARGETS.continue.yaml] },
  kimi: { installed: () => existsSync(home('.kimi')), paths: [AGENT_CONFIG_TARGETS.kimi.toml] },
  jcode: { installed: () => existsSync(home('.jcode')), paths: [AGENT_CONFIG_TARGETS.jcode.toml] },
  crush: { installed: () => existsSync(xdgConfig('crush')), paths: [AGENT_CONFIG_TARGETS.crush.json] },
  droid: { installed: () => existsSync(home('.factory')), paths: [AGENT_CONFIG_TARGETS.droid.json] },
  openclaw: { installed: () => existsSync(home('.openclaw')), paths: [AGENT_CONFIG_TARGETS.openclaw.json] },
  omp: { installed: () => existsSync(home('.omp')), paths: [AGENT_CONFIG_TARGETS.ompModels.yaml, AGENT_CONFIG_TARGETS.ompConfig.yaml] },
  hermes: { installed: () => existsSync(home('.hermes')), paths: [AGENT_CONFIG_TARGETS.hermes.yaml, AGENT_CONFIG_TARGETS.hermes.env] },
  kilo: { installed: () => existsSync(home('.local', 'share', 'kilo')) || existsSync(xdgConfig('kilo')), paths: [AGENT_CONFIG_TARGETS.kilo.json, AGENT_CONFIG_TARGETS.kiloConfig.json] },
  cline: { installed: () => existsSync(home('.cline')), paths: [AGENT_CONFIG_TARGETS.cline.state, AGENT_CONFIG_TARGETS.cline.secrets] }
}
export const AGENT_CONFIG_AGENT_IDS = Object.keys(AGENT_GROUPS)

/** Whether an agent already has its own config home on this machine. */
export function agentConfigInstalled(agentId) {
  return AGENT_GROUPS[agentId]?.installed?.() ?? false
}

// Some agents leave a directory where we expect a config file (or a symlink to
// one). Never try to read/write through it — skip that agent instead of
// aborting the whole publish.
function isFile(path) {
  try { return existsSync(path) && statSync(path).isFile() } catch { return false }
}

function atomicWrite(path, text) {
  // Follow an existing symlink so a config file that is linked into place stays
  // a link, and keep the file's mode instead of widening it to the default.
  let target = path
  try {
    if (lstatSync(path).isSymbolicLink()) target = realpathSync(path)
  } catch { /* a new file or a broken link */ }
  let mode = 0o600
  try { mode = statSync(target).mode & 0o777 } catch { /* new file */ }
  mkdirSync(dirname(target), { recursive: true })
  const temporary = `${target}.${process.pid}.tmp`
  writeFileSync(temporary, text, { mode })
  try { chmodSync(temporary, mode) } catch { /* best effort */ }
  renameSync(temporary, target)
  updateCreatedHash(path, text)
}

const MANIFEST = join(BACKUP_DIR, 'created.json')

function backupPath(path) {
  return join(BACKUP_DIR, Buffer.from(path, 'utf8').toString('hex'))
}

const hashText = (text) => createHash('sha256').update(String(text)).digest('hex')

function hashFile(path) {
  try { return hashText(readFileSync(path, 'utf8')) } catch { return null }
}

function readManifest() {
  try {
    const raw = JSON.parse(readFileSync(MANIFEST, 'utf8'))
    if (!Array.isArray(raw)) return []
    return raw.map((item) => {
      if (typeof item === 'string') return { path: item, hash: null }
      if (item && typeof item.path === 'string') {
        return { path: item.path, hash: typeof item.hash === 'string' ? item.hash : null }
      }
      return null
    }).filter(Boolean)
  } catch {
    return []
  }
}

function createdEntry(entries, path) {
  return entries.find((entry) => entry.path === path) ?? null
}

function ensureBackupDir() {
  mkdirSync(BACKUP_DIR, { recursive: true, mode: 0o700 })
  try { chmodSync(BACKUP_DIR, 0o700) } catch { /* best effort on platforms without chmod */ }
  for (const name of readdirSafe(BACKUP_DIR)) {
    if (!/^[0-9a-f]+$/i.test(name)) continue
    try { chmodSync(join(BACKUP_DIR, name), 0o600) } catch { /* best effort */ }
  }
}

function writeManifest(paths) {
  ensureBackupDir()
  writeFileSync(MANIFEST, JSON.stringify(paths), { mode: 0o600 })
  try { chmodSync(MANIFEST, 0o600) } catch { /* best effort */ }
}

function remember(path) {
  ensureBackupDir()
  const backup = backupPath(path)
  const created = readManifest()
  const hasBackup = existsSync(backup)
  // A file we created has no user content to restore. Backing it up would make
  // the next disable restore our own managed block instead of removing it.
  if (!hasBackup && existsSync(path) && !createdEntry(created, path)) {
    writeFileSync(backup, readFileSync(path), { mode: 0o600 })
  }
  // Only a file we created goes into the manifest. A file deleted after we
  // edited it still has a backup; recording it as created would later delete
  // the user's restored copy.
  if (!existsSync(path) && !hasBackup) markCreated(path)
}

function markCreated(path) {
  const created = readManifest()
  if (!createdEntry(created, path)) writeManifest([...created, { path, hash: null }])
}

function updateCreatedHash(path, text) {
  const created = readManifest()
  const entry = createdEntry(created, path)
  if (!entry) return
  entry.hash = hashText(text)
  writeManifest(created)
}

// Copy backups written by older versions out of the OS temp folder. The old
// path is left in place; it is harmless and may still be used by a nearby
// downgrade.
function migrateLegacyBackups() {
  if (!existsSync(LEGACY_BACKUP_DIR)) return
  ensureBackupDir()
  for (const name of readdirSafe(LEGACY_BACKUP_DIR)) {
    if (name !== 'created.json' && !/^[0-9a-f]+$/i.test(name)) continue
    const target = join(BACKUP_DIR, name)
    const source = join(LEGACY_BACKUP_DIR, name)
    try {
      if (!existsSync(target)) {
        copyFileSync(join(LEGACY_BACKUP_DIR, name), target)
        chmodSync(target, 0o600)
      }
      rmSync(source, { force: true })
    } catch {
      /* leave this one for a later attempt */
    }
  }
  // Import once. Leaving the tmp copies in place makes every later save reapply
  // pre-upgrade content over edits the user made after the upgrade.
  try { rmdirSync(LEGACY_BACKUP_DIR) } catch { /* non-empty or already gone */ }
}

function stripManagedFile(path) {
  if (!isFile(path)) return
  try {
    const original = readFileSync(path, 'utf8')
    const hasMarker = original.split('\n').some((line) => {
      const text = line.trim()
      return text === BEGIN || text === LEGACY_BEGIN
    })
    if (!hasMarker) return
    const next = stripManaged(original)
    if (next !== original) atomicWrite(path, next ? `${next}\n` : '')
  } catch { /* a config we cannot read is not ours to rewrite */ }
}

// Restore the files of one agent after it is switched off. Files we created are
// removed; files we edited are put back from the persistent backup. A path we
// never touched is left alone, except that a stale managed block is stripped.
function removeFileOnly(path) {
  try {
    const info = lstatSync(path)
    if (info.isFile() || info.isSymbolicLink()) rmSync(path, { force: true })
  } catch { /* already gone or a directory we do not own */ }
}

function restorePaths(paths) {
  if (!paths?.length) return
  const created = readManifest()
  let next = created
  for (const path of paths) {
    const backup = backupPath(path)
    const hadBackup = existsSync(backup)
    const entry = createdEntry(created, path)
    if (entry) {
      // Only delete a file that still has exactly the content we last wrote.
      // An agent that rewrote its own config keeps its data.
      if (entry.hash && entry.hash === hashFile(path)) removeFileOnly(path)
      else if (!entry.hash && hadBackup && isFile(path)) atomicWrite(path, readFileSync(backup, 'utf8'))
      else stripManagedFile(path)
      if (hadBackup) rmSync(backup, { force: true })
      next = next.filter((item) => item.path !== path)
    } else if (hadBackup) {
      if (isFile(path)) atomicWrite(path, readFileSync(backup, 'utf8'))
      rmSync(backup, { force: true })
    } else {
      stripManagedFile(path)
    }
  }
  if (next.length !== created.length) writeManifest(next)
}

function stripManaged(text) {
  const lines = String(text ?? '').split('\n')
  const out = []
  let inside = false
  for (const line of lines) {
    if (line.trim() === BEGIN || line.trim() === LEGACY_BEGIN) { inside = true; continue }
    if (line.trim() === END || line.trim() === LEGACY_END) { inside = false; continue }
    if (!inside) out.push(line)
  }
  return out.join('\n').replace(/\n+$/, '')
}

function managed(lines) {
  return ['', BEGIN, ...lines, END, ''].join('\n')
}

function applyEnvFile(path, assignments) {
  if (existsSync(path) && !isFile(path)) return
  const original = isFile(path) ? readFileSync(path, 'utf8') : ''
  const next = `${stripManaged(original)}${managed(assignments.map(([key, value]) => `${key}=${JSON.stringify(String(value))}`))}\n`
  if (next !== original) { remember(path); atomicWrite(path, next) }
}

function applyYaml(path, lines) {
  if (existsSync(path) && !isFile(path)) return
  const original = isFile(path) ? readFileSync(path, 'utf8') : ''
  const next = `${stripManaged(original)}${managed(lines)}\n`
  if (next !== original) { remember(path); atomicWrite(path, next) }
}

function applyJson(path, change) {
  if (existsSync(path) && !isFile(path)) return
  let existing = {}
  if (isFile(path)) {
    try { existing = JSON.parse(readFileSync(path, 'utf8')) } catch { return }
  }
  const original = isFile(path) ? readFileSync(path, 'utf8') : ''
  const next = `${JSON.stringify(change(existing), null, 2)}\n`
  if (next !== original) { remember(path); atomicWrite(path, next) }
}

function readJsonFile(path) {
  if (existsSync(path) && !isFile(path)) return { ok: false, value: {} }
  if (!isFile(path)) return { ok: true, value: {} }
  try {
    const value = JSON.parse(readFileSync(path, 'utf8'))
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, value: {} }
    return { ok: true, value }
  } catch {
    return { ok: false, value: {} }
  }
}

/** Rewrite a text config in place; the original file is backed up first. */
function transformFile(path, transform) {
  if (existsSync(path) && !isFile(path)) return false
  const original = isFile(path) ? readFileSync(path, 'utf8') : ''
  let next
  try { next = transform(original) } catch { return false }
  if (typeof next !== 'string' || next === original) return false
  remember(path)
  atomicWrite(path, next.endsWith('\n') ? next : `${next}\n`)
  return true
}

// --- Model ownership -------------------------------------------------------
// Agents' pickers write their own model choice back to these files (Cline's
// globalState, OMP's config.yml, Hermes' config.yaml, ...). The router only
// seeds the value when it is empty, takes over on first write, and repairs a
// value the router itself published after that model disappears. It never
// re-pins the first router model on every sync.
const MODEL_STATE_FILE = join(BACKUP_DIR, 'agent-model-state.json')
const MODEL_STATE_CORRUPT = '__corrupt__'

function readModelState() {
  if (!existsSync(MODEL_STATE_FILE)) return {}
  try {
    const raw = JSON.parse(readFileSync(MODEL_STATE_FILE, 'utf8'))
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('not an object')
    return raw
  } catch {
    // A corrupt state file must not turn every user-picked model into a
    // "first write" takeover. Treat every agent as already managed and let
    // the next successful save replace the file.
    return { [MODEL_STATE_CORRUPT]: true }
  }
}

function saveModelState(state) {
  if (!Object.keys(state).length) {
    try { rmSync(MODEL_STATE_FILE, { force: true }) } catch { /* already gone */ }
    return
  }
  ensureBackupDir()
  try {
    const temporary = `${MODEL_STATE_FILE}.${process.pid}.tmp`
    writeFileSync(temporary, JSON.stringify(state), { mode: 0o600 })
    renameSync(temporary, MODEL_STATE_FILE)
  } catch {
    try { rmSync(`${MODEL_STATE_FILE}.${process.pid}.tmp`, { force: true }) } catch { /* best effort */ }
  }
}

function modelContext(state, id, rawModelIds = []) {
  const prior = state[id] && typeof state[id] === 'object' && !Array.isArray(state[id]) ? state[id] : null
  const entry = prior
    ? { ...prior, applied: { ...(prior.applied && typeof prior.applied === 'object' ? prior.applied : {}) } }
    : { published: [], applied: {} }
  const published = new Set([...(Array.isArray(entry.published) ? entry.published : []), ...rawModelIds.filter(Boolean)])
  entry.published = [...published]
  state[id] = entry
  return { prior, entry, published, applied: entry.applied, managed: Boolean(prior) || state[MODEL_STATE_CORRUPT] === true }
}

function planAgentModel({ current, rawModelIds = [], fallback = '', context }) {
  const value = String(current ?? '').trim()
  const next = String(fallback ?? '').trim()
  if (!value) return { state: 'empty', write: Boolean(next), value: next || value }
  if (rawModelIds.includes(value)) return { state: 'routable', write: false, value }
  const ours = context.published.has(value) || Object.values(context.applied).includes(value)
  if (ours) return { state: 'gone', write: Boolean(next), value: next || value }
  if (!context.managed) return { state: 'takeover', write: Boolean(next), value: next || value }
  return { state: 'foreign', write: false, value }
}

function rememberApplied(context, slot, value) {
  if (value) context.applied[slot] = value
}

function lastApplied(context, slot) {
  return context.applied?.[slot] ?? null
}

function fallbackModel(config, modelIds = []) {
  // The configured agent-facing order decides the starter model: its first
  // entry is what "first" means for Pi and the other seeders. Unknown or stale
  // entries cannot reach here (modelIds is the routable list), so fall
  // through to the first routable model.
  const order = Array.isArray(config?.modelOrder) ? config.modelOrder : []
  for (const entry of order) {
    const wanted = String(entry ?? '').trim()
    if (!wanted) continue
    if (modelIds.includes(wanted)) return wanted
    const matched = modelIds.find((id) => id.endsWith(`/${wanted}`))
    if (matched) return matched
  }
  return modelIds[0] ?? ''
}

// --- Minimal block-YAML helpers -------------------------------------------
// The plugin has no YAML dependency. These helpers only touch simple block
// mappings/lists (what these agent configs use) and refuse anything they do
// not understand instead of corrupting it.
function yamlScalarValue(raw) {
  const text = String(raw ?? '').trim()
  if (!text) return ''
  if (text.startsWith('"')) {
    const match = /^"((?:\\.|[^"\\])*)"/.exec(text)
    if (match) return match[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\')
  }
  if (text.startsWith("'")) {
    const match = /^'((?:''|[^'])*)'/.exec(text)
    if (match) return match[1].replace(/''/g, "'")
  }
  const comment = /\s+#.*$/.exec(text)
  return (comment ? text.slice(0, comment.index) : text).trim()
}

function yamlTrailingComment(raw) {
  const text = String(raw ?? '').trimEnd()
  if (!text) return ''
  if (text.trimStart().startsWith('"') || text.trimStart().startsWith("'")) return ''
  const match = /\s+(#.*)$/.exec(text)
  return match ? ` ${match[1]}` : ''
}

const YAML_TOP_KEY = /^([A-Za-z0-9_.-]+):(.*)$/
const YAML_MAP_LINE = /^(\s+)([A-Za-z0-9_.-]+):(.*)$/
const YAML_LIST_ITEM = /^(\s*)-\s+/

function splitYaml(text) {
  const lines = String(text ?? '').split('\n')
  if (lines.length && lines[lines.length - 1] === '') lines.pop()
  return lines
}

function joinYaml(lines) {
  while (lines.length && lines[lines.length - 1].trim() === '') lines.pop()
  return lines.length ? `${lines.join('\n')}\n` : ''
}

function yamlSectionRange(lines, key) {
  let start = -1
  for (let i = 0; i < lines.length; i++) {
    const m = YAML_TOP_KEY.exec(lines[i])
    if (m && m[1] === key) { start = i; break }
  }
  if (start === -1) return null
  const after = YAML_TOP_KEY.exec(lines[start])[2].trim()
  const bare = after.replace(/\s+#.*$/, '').trim()
  if (bare === '[]' || bare === '{}') return { start, end: start + 1, inline: false, empty: true }
  if (after && !after.startsWith('#')) return { start, end: start, inline: true }
  let end = start + 1
  while (end < lines.length) {
    const line = lines[end]
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#') || /^\s/.test(line) || /^-\s/.test(line) || /^(---|\.\.\.)\s*$/.test(line)) { end++; continue }
    break
  }
  return { start, end, inline: false }
}

function yamlTopLevelScalar(text, key) {
  for (const line of splitYaml(text)) {
    const m = YAML_TOP_KEY.exec(line)
    if (!m || m[1] !== key) continue
    const after = m[2].trim()
    if (!after || after.startsWith('#')) return ''
    return yamlScalarValue(after)
  }
  return ''
}

function yamlSectionScalar(text, section, child) {
  const lines = splitYaml(text)
  let value = ''
  for (let start = 0; start < lines.length; start++) {
    const m = YAML_TOP_KEY.exec(lines[start])
    if (!m || m[1] !== section) continue
    const after = m[2].trim()
    if (after && !after.startsWith('#')) continue
    let end = start + 1
    while (end < lines.length) {
      const line = lines[end]
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#') || /^\s/.test(line) || /^-\s/.test(line) || /^(---|\.\.\.)\s*$/.test(line)) { end++; continue }
      break
    }
    let directIndent = Infinity
    for (let i = start + 1; i < end; i++) {
      const mm = YAML_MAP_LINE.exec(lines[i])
      if (mm) directIndent = Math.min(directIndent, mm[1].length)
    }
    for (let i = start + 1; i < end; i++) {
      const mm = YAML_MAP_LINE.exec(lines[i])
      if (mm && mm[1].length === directIndent && mm[2] === child) value = yamlScalarValue(mm[3])
    }
    start = end - 1
  }
  return value
}

function yamlListChunkHasValue(chunk, key, value) {
  let fieldIndent = Infinity
  for (const line of chunk) {
    const m = YAML_MAP_LINE.exec(line)
    if (m) fieldIndent = Math.min(fieldIndent, m[1].length)
  }
  if (!Number.isFinite(fieldIndent)) return false
  return chunk.some((line) => {
    const m = YAML_MAP_LINE.exec(line)
    return Boolean(m) && m[1].length === fieldIndent && m[2] === key && yamlScalarValue(m[3]) === value
  })
}

function reindentYamlBlock(block, indent) {
  if (indent === 2) return block
  const delta = indent - 2
  return block.map((line) => {
    const match = /^(\s*)(.*)$/.exec(line)
    return `${' '.repeat(Math.max(0, match[1].length + delta))}${match[2]}`
  })
}

function nextYamlContentIndex(lines, from) {
  for (let i = from; i < lines.length; i++) {
    const trimmed = lines[i].trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    return i
  }
  return -1
}

function upsertYamlScalar(text, key, value) {
  const lines = splitYaml(text)
  const index = lines.findIndex((line) => {
    const m = YAML_TOP_KEY.exec(line)
    return m && m[1] === key
  })
  if (index !== -1) {
    const match = YAML_TOP_KEY.exec(lines[index])
    const after = match[2].trim()
    if (!after || after.startsWith('#')) {
      const next = nextYamlContentIndex(lines, index + 1)
      if (next !== -1 && (/^\s/.test(lines[next]) || /^-\s/.test(lines[next]))) return null
    }
    lines[index] = `${key}: ${value}${yamlTrailingComment(match[2])}`
  } else {
    lines.push(`${key}: ${value}`)
  }
  return joinYaml(lines)
}

function upsertYamlSectionScalar(text, section, child, value) {
  const lines = splitYaml(text)
  const range = yamlSectionRange(lines, section)
  if (!range) {
    if (lines.length && lines[lines.length - 1].trim() !== '') lines.push('')
    lines.push(`${section}:`, `  ${child}: ${value}`)
    return joinYaml(lines)
  }
  if (range.inline) return null
  if (range.empty) lines[range.start] = `${section}:`
  let directIndent = Infinity
  for (let i = range.start + 1; i < range.end; i++) {
    const m = YAML_MAP_LINE.exec(lines[i])
    if (m) directIndent = Math.min(directIndent, m[1].length)
  }
  let childIndex = -1
  let childIndent = ''
  for (let i = range.start + 1; i < range.end; i++) {
    const m = YAML_MAP_LINE.exec(lines[i])
    if (!m || m[1].length !== directIndent) continue
    if (m[2] === child) { childIndex = i; childIndent = m[1] }
  }
  if (childIndex !== -1) {
    const match = YAML_MAP_LINE.exec(lines[childIndex])
    lines[childIndex] = `${childIndent}${child}: ${value}${yamlTrailingComment(match?.[3] ?? '')}`
  } else {
    const indent = Number.isFinite(directIndent) ? ' '.repeat(directIndent) : '  '
    lines.splice(range.start + 1, 0, `${indent}${child}: ${value}`)
  }
  return joinYaml(lines)
}

function yamlListChunks(body) {
  let itemIndent = Infinity
  for (const line of body) {
    const match = YAML_LIST_ITEM.exec(line)
    if (match) itemIndent = Math.min(itemIndent, match[1].length)
  }
  const chunks = []
  let prefix = []
  let current = null
  for (const line of body) {
    const match = YAML_LIST_ITEM.exec(line)
    if (match && match[1].length === itemIndent) {
      if (current) chunks.push(current)
      else if (prefix.length) { chunks.push(prefix); prefix = [] }
      current = [line]
    } else if (current) {
      current.push(line)
    } else {
      prefix.push(line)
    }
  }
  if (current) chunks.push(current)
  else if (prefix.length) chunks.push(prefix)
  return chunks
}

function upsertYamlListEntry(text, section, match, entryLines) {
  const lines = splitYaml(text)
  const range = yamlSectionRange(lines, section)
  if (!range) {
    if (!entryLines.length) return joinYaml(lines)
    if (lines.length && lines[lines.length - 1].trim() !== '') lines.push('')
    lines.push(`${section}:`, ...entryLines)
    return joinYaml(lines)
  }
  if (range.inline) return null
  if (range.empty) lines[range.start] = `${section}:`
  const body = lines.slice(range.start + 1, range.end)
  const chunks = yamlListChunks(body)
  const itemIndent = (() => {
    for (const chunk of chunks) {
      const m = YAML_LIST_ITEM.exec(chunk[0] ?? '')
      if (m) return m[1]
    }
    return '  '
  })()
  const kept = []
  for (const chunk of chunks) {
    if (YAML_LIST_ITEM.test(chunk[0] ?? '') && match(chunk)) continue
    kept.push(chunk)
  }
  while (kept.length && kept[kept.length - 1].every((line) => line.trim() === '')) kept.pop()
  const indent = itemIndent.length
  const block = reindentYamlBlock(entryLines, indent)
  const nextBody = [...kept.flat(), ...block]
  if (!nextBody.length) {
    lines[range.start] = `${section}: []`
    lines.splice(range.start + 1, range.end - range.start - 1)
    return joinYaml(lines)
  }
  lines.splice(range.start + 1, range.end - range.start - 1, ...nextBody)
  return joinYaml(lines)
}

function upsertYamlSectionMapEntry(text, section, child, entryLines) {
  const lines = splitYaml(text)
  const range = yamlSectionRange(lines, section)
  if (!range) {
    if (lines.length && lines[lines.length - 1].trim() !== '') lines.push('')
    lines.push(`${section}:`, ...entryLines)
    return joinYaml(lines)
  }
  if (range.inline) return null
  if (range.empty) lines[range.start] = `${section}:`
  const body = lines.slice(range.start + 1, range.end)
  let directIndent = Infinity
  for (const line of body) {
    const m = YAML_MAP_LINE.exec(line)
    if (m) directIndent = Math.min(directIndent, m[1].length)
  }
  let childKey = -1
  let childIndent = -1
  for (let i = 0; i < body.length; i++) {
    const m = YAML_MAP_LINE.exec(body[i])
    if (!m || m[1].length !== directIndent) continue
    if (m[2] === child) { childKey = i; childIndent = m[1].length }
  }
  let nextBody
  if (childKey !== -1) {
    let end = childKey + 1
    while (end < body.length) {
      const line = body[end]
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) {
        let probe = end
        while (probe < body.length) {
          const candidate = body[probe].trim()
          if (candidate && !candidate.startsWith('#')) break
          probe++
        }
        if (probe >= body.length) break
        if (/^\s*/.exec(body[probe])[0].length <= childIndent) break
        end = probe
        continue
      }
      if (/^\s*/.exec(line)[0].length <= childIndent) break
      end++
    }
    nextBody = [...body.slice(0, childKey), ...reindentYamlBlock(entryLines, childIndent), ...body.slice(end)]
  } else {
    const indent = Number.isFinite(directIndent) ? directIndent : 2
    nextBody = [...body, ...reindentYamlBlock(entryLines, indent)]
  }
  lines.splice(range.start + 1, range.end - range.start - 1, ...nextBody)
  return joinYaml(lines)
}

// --- Minimal TOML helpers (JCode) ------------------------------------------
const TOML_TABLE = /^\s*\[([^\]]+)\]\s*(#.*)?$/
const TOML_ANY_TABLE = /^\s*\[\[?[^\]]+\]\]?\s*(#.*)?$/
const TOML_KEY = /^\s*([A-Za-z0-9_.-]+)\s*=\s*(.*)$/

function tomlTableRange(lines, table) {
  const start = lines.findIndex((line) => {
    const m = TOML_TABLE.exec(line)
    return m && m[1] === table
  })
  if (start === -1) return null
  let end = start + 1
  while (end < lines.length && !TOML_ANY_TABLE.test(lines[end])) end++
  return { start, end }
}

function tomlUnquote(raw) {
  const text = String(raw ?? '').trim()
  if (text.startsWith('"')) {
    const m = /^"((?:\\.|[^"\\])*)"/.exec(text)
    if (m) return m[1].replace(/\\"/g, '"').replace(/\\\\/g, '\\')
  }
  if (text.startsWith("'")) {
    const m = /^'([^']*)'/.exec(text)
    if (m) return m[1]
  }
  return text.replace(/\s+#.*$/, '').trim()
}

function tomlTableValue(text, table, key) {
  const lines = splitYaml(text)
  const range = tomlTableRange(lines, table)
  if (!range) return ''
  let value = ''
  for (let i = range.start + 1; i < range.end; i++) {
    const m = TOML_KEY.exec(lines[i])
    if (m && m[1] === key) value = tomlUnquote(m[2])
  }
  return value
}

function upsertTomlTable(text, table, bodyLines) {
  const lines = splitYaml(text)
  const range = tomlTableRange(lines, table)
  if (!range) {
    if (lines.length && lines[lines.length - 1].trim() !== '') lines.push('')
    lines.push(`[${table}]`, ...bodyLines)
    return joinYaml(lines)
  }
  lines.splice(range.start + 1, range.end - range.start - 1, ...bodyLines)
  return joinYaml(lines)
}

function upsertTomlTableKey(text, table, key, rawValue) {
  const lines = splitYaml(text)
  const range = tomlTableRange(lines, table)
  if (!range) {
    if (lines.length && lines[lines.length - 1].trim() !== '') lines.push('')
    lines.push(`[${table}]`, `${key} = ${rawValue}`)
    return joinYaml(lines)
  }
  for (let i = range.start + 1; i < range.end; i++) {
    const m = TOML_KEY.exec(lines[i])
    if (m && m[1] === key) {
      lines[i] = `${key} = ${rawValue}`
      return joinYaml(lines)
    }
  }
  lines.splice(range.start + 1, 0, `${key} = ${rawValue}`)
  return joinYaml(lines)
}

// --- OpenCode's own model history ------------------------------------------
// OpenCode keeps its last-used model in ~/.local/state/opencode/model.json.
// The router never writes a default there, but when a provider model is
// removed the recent/variant entry it left behind is dead. Drop only entries
// that point at orca-router and name a model the router no longer lists.
const OPENCODE_MODEL_STATE = join(stateHome, 'opencode', 'model.json')

export function pruneOpenCodeModelState(modelIds = []) {
  if (!isFile(OPENCODE_MODEL_STATE)) return
  let state
  try { state = JSON.parse(readFileSync(OPENCODE_MODEL_STATE, 'utf8')) } catch { return }
  if (!state || typeof state !== 'object' || Array.isArray(state)) return
  const known = new Set(modelIds)
  const stale = (providerId, modelId) => providerId === 'orca-router' && !known.has(String(modelId ?? ''))
  let changed = false
  if (Array.isArray(state.recent)) {
    const recent = state.recent.filter((item) => {
      if (stale(item?.providerID, item?.modelID)) { changed = true; return false }
      return true
    })
    state.recent = recent
  }
  if (Array.isArray(state.favorite)) {
    state.favorite = state.favorite.filter((item) => {
      if (typeof item === 'string') {
        if (!item.startsWith('orca-router/')) return true
        const dead = !known.has(item.slice('orca-router/'.length))
        if (dead) changed = true
        return !dead
      }
      if (stale(item?.providerID, item?.modelID)) { changed = true; return false }
      return true
    })
  }
  for (const field of ['variant', 'speed']) {
    if (!state[field] || typeof state[field] !== 'object' || Array.isArray(state[field])) continue
    for (const key of Object.keys(state[field])) {
      if (!key.startsWith('orca-router/')) continue
      if (known.has(key.slice('orca-router/'.length))) continue
      delete state[field][key]
      changed = true
    }
  }
  if (!changed) return
  try {
    const info = statSync(OPENCODE_MODEL_STATE)
    const temporary = `${OPENCODE_MODEL_STATE}.${process.pid}.tmp`
    writeFileSync(temporary, `${JSON.stringify(state)}\n`, { mode: info.mode & 0o777 })
    renameSync(temporary, OPENCODE_MODEL_STATE)
  } catch { /* OpenCode's state is best-effort; never fail a sync */ }
}

function tomlString(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

// --- Claude Code global settings -------------------------------------------
// ~/.claude/settings.json is shared with Claude Code itself (model choice,
// hooks, permissions, theme), so it cannot use the whole-file backup the other
// agents use: switching the router off must undo only the values this writer
// changed and leave later edits alone. A small state record remembers the
// values we applied and the values they replaced.
const CLAUDE_STATE_FILE = join(BACKUP_DIR, 'claude-settings-state.json')

function readClaudeState(path) {
  try {
    const state = JSON.parse(readFileSync(CLAUDE_STATE_FILE, 'utf8'))
    return state && state.path === path ? state : null
  } catch {
    return null
  }
}

function writeClaudeState(state) {
  ensureBackupDir()
  try {
    writeFileSync(CLAUDE_STATE_FILE, JSON.stringify(state), { mode: 0o600 })
  } catch { /* best effort */ }
}

/** Merge the launch env into ~/.claude/settings.json. False when the file is not readable JSON. */
function writeClaudeGlobalEnv(path, claudeEnv, modelIds = []) {
  if (existsSync(path) && !isFile(path)) return false
  const original = isFile(path) ? readFileSync(path, 'utf8') : null
  let existing = {}
  if (original !== null) {
    try { existing = JSON.parse(original) } catch { return false }
  }
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) return false
  const state = readClaudeState(path) ?? {
    path,
    created: original === null,
    prior: {
      env: {},
      hadEnv: Boolean(existing.env && typeof existing.env === 'object'),
      apiKeyHelper: 'apiKeyHelper' in existing ? existing.apiKeyHelper : null
    },
    applied: { env: {} }
  }
  const prior = state.prior
  const previous = state.applied ?? { env: {} }
  const env = existing.env && typeof existing.env === 'object' ? { ...existing.env } : {}
  // Undo keys an earlier sync wrote that this sync no longer sets.
  for (const [key, value] of Object.entries(previous.env ?? {})) {
    if (key in claudeEnv || env[key] !== value) continue
    const before = prior.env?.[key]
    if (before === null || before === undefined) delete env[key]
    else env[key] = before
  }
  for (const [key, value] of Object.entries(claudeEnv)) {
    if (!(key in (prior.env ?? {}))) {
      prior.env = prior.env ?? {}
      prior.env[key] = key in env ? env[key] : null
    }
    env[key] = String(value)
  }
  const next = { ...existing, env }
  // Another router's helper must not outrank the token this plugin injects.
  next.apiKeyHelper = ''
  // A gateway model picked in Claude Code is a synthetic anthropic/claude-
  // orca-h<hex> id only the router understands: keep the choice as the real
  // selector, or drop it once the router no longer lists that model.
  let appliedModel = previous.model
  const decoded = decodeSyntheticModelId(existing.model)
  if (decoded !== existing.model) {
    if (!('model' in prior)) prior.model = 'model' in existing ? existing.model : null
    if (modelIds.includes(decoded)) next.model = decoded
    else delete next.model
    appliedModel = next.model === undefined ? null : next.model
  } else if (
    typeof existing.model === 'string' &&
    existing.model &&
    previous.model === existing.model &&
    !modelIds.includes(existing.model)
  ) {
    // The synthetic id above was converted to this real selector on an
    // earlier sync; drop it once the router stops listing that model.
    if (!('model' in prior)) prior.model = 'model' in existing ? existing.model : null
    delete next.model
    appliedModel = null
  }
  const applied = { env: { ...claudeEnv }, apiKeyHelper: next.apiKeyHelper }
  if (appliedModel !== undefined) applied.model = appliedModel
  const text = `${JSON.stringify(next, null, 2)}\n`
  if (text !== original) atomicWrite(path, text)
  writeClaudeState({ path, created: state.created, prior, applied })
  return true
}

/** Undo the keys this writer changed; anything edited since is left alone. */
function restoreClaudeGlobalEnv(path) {
  const state = readClaudeState(path)
  if (!state) return false
  rmSync(CLAUDE_STATE_FILE, { force: true })
  if (!isFile(path)) return false
  let existing
  try { existing = JSON.parse(readFileSync(path, 'utf8')) } catch { return false }
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) return false
  const applied = state.applied ?? {}
  const prior = state.prior ?? {}
  let touched = false
  if (existing.env && typeof existing.env === 'object') {
    const env = { ...existing.env }
    for (const [key, value] of Object.entries(applied.env ?? {})) {
      if (env[key] !== value) continue
      const before = prior.env?.[key]
      if (before === null || before === undefined) delete env[key]
      else env[key] = before
      touched = true
    }
    if (touched) {
      if (Object.keys(env).length === 0 && !prior.hadEnv) delete existing.env
      else existing.env = env
    }
  }
  if ('apiKeyHelper' in applied && existing.apiKeyHelper === applied.apiKeyHelper) {
    if (prior.apiKeyHelper === null || prior.apiKeyHelper === undefined) delete existing.apiKeyHelper
    else existing.apiKeyHelper = prior.apiKeyHelper
    touched = true
  }
  if ('model' in applied) {
    const unchanged = applied.model === null ? !('model' in existing) : existing.model === applied.model
    if (unchanged) {
      if (prior.model === null || prior.model === undefined) delete existing.model
      else existing.model = prior.model
      touched = true
    }
  }
  if (touched) {
    if (state.created && Object.keys(existing).length === 0) removeFileOnly(path)
    else atomicWrite(path, `${JSON.stringify(existing, null, 2)}\n`)
  }
  return touched
}

/**
 * Publish the gateway to agents that read their provider from a config file.
 * `modelIds` are real router ids from /v1/models; the list is refreshed on every
 * config change so adding/removing models in the Providers tab propagates here.
 */
export function writeAgentConfigs(config, { base, token, modelIds = [], agents = [], claudeEnv = null } = {}) {
  migrateLegacyBackups()
  const root = String(base).replace(/\/+$/, '')
  const v1 = `${root}/v1`
  const first = fallbackModel(config, modelIds)
  const targets = AGENT_CONFIG_TARGETS
  const written = []
  const active = new Set(agents)
  const on = (id) => active.has(id) && agentConfigInstalled(id)
  const modelState = readModelState()
  // A switch-off restores that agent's files instead of leaving a managed block
  // behind. Agents that are not enabled or not installed are never written.
  for (const [id, group] of Object.entries(AGENT_GROUPS)) {
    if (!on(id)) restorePaths(group.paths)
  }
  // ~/.claude/settings.json is shared with Claude Code, so it is restored key
  // by key instead of from a whole-file backup.
  if (!on('claude')) restoreClaudeGlobalEnv(targets.claude.settings)
  // Pi and Kilo read their provider from a generated coding-agent dir at
  // launch. These live in the OS temp folder, never in the user's config, so
  // they are refreshed even when the agent's global toggle is off.
  writePiFiles({ v1, token, modelIds, first })
  writeKiloLaunchConfig(config, { base: root, token, modelIds })

  // Orca does not run the launch hook for restored sessions or for `claude`
  // spawned inside another agent's shell, and Claude Code reads its own
  // settings over the process env. Publishing the same env into
  // ~/.claude/settings.json keeps those sessions on the gateway.
  if (on('claude') && claudeEnv && Object.keys(claudeEnv).length) {
    if (writeClaudeGlobalEnv(targets.claude.settings, claudeEnv, modelIds)) written.push('claude')
  }

  if (on('codebuddy')) {
    // CodeBuddy is a Claude Code fork with its own env keys in settings.json.
    const read = readJsonFile(targets.codebuddy.settings)
    if (read.ok) {
      const context = modelContext(modelState, 'codebuddy', modelIds)
      const plan = planAgentModel({
        current: typeof read.value.model === 'string' ? read.value.model : read.value.env?.CODEBUDDY_MODEL,
        rawModelIds: modelIds,
        fallback: first,
        context
      })
      applyJson(targets.codebuddy.settings, (existing) => {
        const env = { ...(existing.env && typeof existing.env === 'object' ? existing.env : {}) }
        env.CODEBUDDY_BASE_URL = root
        env.CODEBUDDY_API_KEY = token
        if (plan.write && plan.value) {
          env.CODEBUDDY_MODEL = plan.value
          rememberApplied(context, 'env', plan.value)
        } else if (typeof existing.model === 'string' && existing.model && env.CODEBUDDY_MODEL && (
          env.CODEBUDDY_MODEL === lastApplied(context, 'env') ||
          !context.managed ||
          context.published.has(env.CODEBUDDY_MODEL)
        )) {
          delete env.CODEBUDDY_MODEL
        }
        return { ...existing, env }
      })
    }
    // Its product config enables the CustomModelsJSON feature, so a models.json
    // adds every router model to the picker (url is the /v1 base, like CCR's
    // WorkBuddy writer).
    applyJson(targets.codebuddy.models, () => ({
      models: modelIds.map((id) => ({
        id,
        name: id,
        url: v1,
        apiKey: token,
        vendor: 'openai',
        supportsImages: true,
        maxInputTokens: 128000,
        tags: ['chat', 'custom']
      })),
      availableModels: modelIds
    }))
    written.push('codebuddy')
  }

  // Gemini CLI throttles to `model.name` in settings.json when its picker
  // remembers a model, and its env block outranks that key. Seed GEMINI_MODEL
  // only when the agent has no choice of its own, and drop our env override if
  // the person later picks a model in Gemini.
  if (on('gemini')) {
    const read = readJsonFile(targets.gemini.settings)
    if (read.ok) {
      const context = modelContext(modelState, 'gemini', modelIds)
      const plan = planAgentModel({
        current: read.value.model?.name || read.value.env?.GEMINI_MODEL,
        rawModelIds: modelIds,
        fallback: first,
        context
      })
      const assignments = [
        ['GOOGLE_GEMINI_BASE_URL', root],
        ['GEMINI_DEFAULT_AUTH_TYPE', 'openai'],
        ['GEMINI_API_KEY', token],
        ...(plan.write && plan.value ? [['GEMINI_MODEL', plan.value]] : [])
      ]
      applyEnvFile(targets.gemini.env, assignments)
      applyJson(targets.gemini.settings, (existing) => {
        const env = { ...(existing.env && typeof existing.env === 'object' ? existing.env : {}) }
        env.GOOGLE_GEMINI_BASE_URL = root
        env.GEMINI_DEFAULT_AUTH_TYPE = 'openai'
        env.GEMINI_API_KEY = token
        if (plan.write && plan.value) {
          env.GEMINI_MODEL = plan.value
          rememberApplied(context, 'env', plan.value)
        } else if (existing.model?.name && env.GEMINI_MODEL && (
          env.GEMINI_MODEL === lastApplied(context, 'env') ||
          !context.managed ||
          context.published.has(env.GEMINI_MODEL)
        )) {
          delete env.GEMINI_MODEL
        }
        return { ...existing, env }
      })
    }
    written.push('gemini')
  }

  // Qwen Code's `modelProviders` setting is what its /model picker reads, so
  // publish the whole router catalog there. Keep any provider entries the user
  // already pointed somewhere else; only replace ones aimed at our gateway.
  if (on('qwen-code')) {
    const read = readJsonFile(targets['qwen-code'].settings)
    if (read.ok) {
      const existing = read.value
      const context = modelContext(modelState, 'qwen-code', modelIds)
      const plan = planAgentModel({
        current: existing.model?.name || existing.env?.OPENAI_MODEL,
        rawModelIds: modelIds,
        fallback: first,
        context
      })
      const assignments = [
        ['OPENAI_BASE_URL', v1],
        ['OPENAI_API_KEY', token],
        ...(plan.write && plan.value ? [['OPENAI_MODEL', plan.value]] : [])
      ]
      applyEnvFile(targets['qwen-code'].env, assignments)
      applyJson(targets['qwen-code'].settings, (current) => {
        const env = { ...(current.env && typeof current.env === 'object' ? current.env : {}) }
        env.OPENAI_BASE_URL = v1
        env.OPENAI_API_KEY = token
        if (plan.write && plan.value) {
          env.OPENAI_MODEL = plan.value
          rememberApplied(context, 'env', plan.value)
        } else if (current.model?.name && env.OPENAI_MODEL && (
          env.OPENAI_MODEL === lastApplied(context, 'env') ||
          !context.managed ||
          context.published.has(env.OPENAI_MODEL)
        )) {
          delete env.OPENAI_MODEL
        }
        const providers = { ...(current.modelProviders ?? {}) }
        const prior = Array.isArray(providers.openai) ? providers.openai : []
        const kept = prior.filter((model) => model?.baseUrl !== v1)
        const security = { ...(current.security ?? {}) }
        const next = {
          ...current,
          env,
          modelProviders: {
            ...providers,
            openai: [
              ...modelIds.map((id) => ({ id, name: id, baseUrl: v1, envKey: 'OPENAI_API_KEY' })),
              ...kept
            ]
          },
          security: { ...security, auth: { ...(security.auth ?? {}), selectedType: 'openai' } }
        }
        if (plan.write && plan.value) {
          next.model = {
            ...(current.model && typeof current.model === 'object' ? current.model : {}),
            name: plan.value
          }
          rememberApplied(context, 'model', plan.value)
        }
        return next
      })
    }
    written.push('qwen-code')
  }

  // Aider (LiteLLM) and Goose take a ROOT url — they append /v1 themselves.
  if (on('aider')) {
    const rawModelIds = modelIds.map((id) => `openai/${id}`)
    const fallback = first ? `openai/${first}` : ''
    transformFile(targets.aider.yaml, (text) => {
      const clean = stripManaged(text)
      const context = modelContext(modelState, 'aider', rawModelIds)
      const currentModel = yamlTopLevelScalar(clean, 'model') || yamlTopLevelScalar(text, 'model')
      const plan = planAgentModel({ current: currentModel, rawModelIds, fallback, context })
      let next = upsertYamlScalar(clean, 'openai-api-base', root)
      if (next === null) return text
      next = upsertYamlScalar(next, 'openai-api-key', token)
      if (next === null) return text
      const keep = plan.write ? plan.value : currentModel
      if (keep && yamlTopLevelScalar(next, 'model') !== keep) {
        next = upsertYamlScalar(next, 'model', keep)
        if (next === null) return text
      }
      if (plan.write && plan.value) rememberApplied(context, 'model', plan.value)
      return next
    })
    written.push('aider')
  }
  if (on('goose')) {
    transformFile(targets.goose.yaml, (text) => {
      const clean = stripManaged(text)
      const context = modelContext(modelState, 'goose', modelIds)
      const currentModel = yamlTopLevelScalar(clean, 'GOOSE_MODEL') || yamlTopLevelScalar(text, 'GOOSE_MODEL')
      const plan = planAgentModel({ current: currentModel, rawModelIds: modelIds, fallback: first, context })
      let next = upsertYamlScalar(clean, 'OPENAI_HOST', root)
      if (next === null) return text
      next = upsertYamlScalar(next, 'OPENAI_API_KEY', token)
      if (next === null) return text
      const provider = yamlTopLevelScalar(next, 'GOOSE_PROVIDER')
      const keep = plan.write ? plan.value : currentModel
      if (keep) {
        if (plan.write || (plan.state === 'routable' && (!provider || provider === 'openai'))) {
          next = upsertYamlScalar(next, 'GOOSE_PROVIDER', 'openai')
          if (next === null) return text
        }
        if (yamlTopLevelScalar(next, 'GOOSE_MODEL') !== keep) {
          next = upsertYamlScalar(next, 'GOOSE_MODEL', keep)
          if (next === null) return text
        }
      }
      if (plan.write && plan.value) rememberApplied(context, 'model', plan.value)
      return next
    })
    written.push('goose')
  }

  // Continue has a real model list, so its picker can show the whole catalog.
  if (on('continue')) {
    const entries = modelIds.flatMap((id) => [
      `  - name: ${id}`,
      '    provider: openai',
      `    model: ${id}`,
      `    apiBase: ${v1}`,
      `    apiKey: ${token}`
    ])
    transformFile(targets.continue.yaml, (text) => {
      const clean = stripManaged(text)
      const context = modelContext(modelState, 'continue', [])
      const previousBase = lastApplied(context, 'apiBase')
      const next = upsertYamlListEntry(
        clean,
        'models',
        (chunk) => yamlListChunkHasValue(chunk, 'apiBase', v1) ||
          (previousBase ? yamlListChunkHasValue(chunk, 'apiBase', previousBase) : false),
        entries
      )
      if (next !== null) rememberApplied(context, 'apiBase', v1)
      return next ?? text
    })
    written.push('continue')
  }

  // Kimi keeps a full model map in config.toml (schema verified from kimi_cli).
  const kimiLines = [
    '[providers.orca-router]',
    'type = "openai_responses"',
    `base_url = ${tomlString(v1)}`,
    `api_key = ${tomlString(token)}`,
    ...modelIds.flatMap((id) => [
      '',
      `[models.${tomlString(id)}]`,
      'provider = "orca-router"',
      `model = ${tomlString(id)}`,
      'max_context_size = 128000',
      `display_name = ${tomlString(id)}`
    ])
  ]
  if (on('kimi')) {
    applyYaml(targets.kimi.toml, kimiLines)
    written.push('kimi')
  }

  // Kilo CLI and Cline CLI keep an OpenAI-compatible provider in JSON configs.
  if (on('kilo')) {
    const read = readJsonFile(targets.kilo.json)
    if (read.ok) {
      const context = modelContext(modelState, 'kilo', modelIds)
      const plan = planAgentModel({
        current: read.value['openai-compatible']?.model,
        rawModelIds: modelIds,
        fallback: first,
        context
      })
      applyJson(targets.kilo.json, (existing) => ({
        ...existing,
        'openai-compatible': {
          ...(existing['openai-compatible'] ?? {}),
          apiKey: token,
          baseUrl: v1,
          ...(plan.write && plan.value ? { model: plan.value } : {})
        }
      }))
      if (plan.write && plan.value) rememberApplied(context, 'model', plan.value)
    }
    // Kilo's config schema has a real provider block with a model map (the same
    // shape OpenCode uses).
    const kiloProvider = {
      npm: '@ai-sdk/openai-compatible',
      package: '@ai-sdk/openai-compatible',
      name: 'LLM Router for Orca',
      options: { baseURL: v1, apiKey: token },
      models: Object.fromEntries(modelIds.map((id) => [id, { name: id }]))
    }
    applyJson(targets.kiloConfig.json, (existing) => ({
      ...existing,
      provider: { ...(existing.provider ?? {}), 'orca-router': kiloProvider }
    }))
    written.push('kilo')
  }
  if (on('cline')) {
    const read = readJsonFile(targets.cline.state)
    if (read.ok) {
      const existing = read.value
      const context = modelContext(modelState, 'cline', modelIds)
      const act = planAgentModel({
        current: existing.openAiModelId,
        rawModelIds: modelIds,
        fallback: first,
        context
      })
      const planMode = planAgentModel({
        current: existing.planModeOpenAiModelId,
        rawModelIds: modelIds,
        fallback: first,
        context
      })
      // Follow the agent's own provider switch once it has been changed away
      // from the one this writer published, instead of forcing it back on
      // every sync.
      const appliedProvider = context.applied.provider
      const actProvider = existing.actModeApiProvider
      const planProvider = existing.planModeApiProvider
      const actOurs = !actProvider || actProvider === appliedProvider || appliedProvider === undefined
      const planOurs = !planProvider || planProvider === appliedProvider || appliedProvider === undefined
      applyJson(targets.cline.state, (current) => ({
        ...current,
        openAiBaseUrl: root,
        ...(actOurs ? { actModeApiProvider: 'openai' } : {}),
        ...(planOurs ? { planModeApiProvider: 'openai' } : {}),
        ...(actOurs && act.write && act.value ? { openAiModelId: act.value } : {}),
        ...(planOurs && planMode.write && planMode.value ? { planModeOpenAiModelId: planMode.value } : {})
      }))
      if (actOurs || planOurs) rememberApplied(context, 'provider', 'openai')
      if (actOurs && act.write && act.value) rememberApplied(context, 'act', act.value)
      if (planOurs && planMode.write && planMode.value) rememberApplied(context, 'plan', planMode.value)
    }
    applyJson(targets.cline.secrets, (existing) => ({ ...existing, openAiApiKey: token }))
    written.push('cline')
  }

  // The rest are OmniRoute's config-writer agents, adapted to our provider id.
  // Crush enumerates every advertised model from /v1/models.
  if (on('crush')) {
    applyJson(targets.crush.json, (existing) => ({
      ...existing,
      providers: {
        ...(existing.providers ?? {}),
        'orca-router': {
          type: 'openai-compat',
          base_url: v1,
          api_key: '$LLM_ROUTER_API_KEY',
          models: modelIds.map((id) => ({ id, name: id }))
        }
      }
    }))
    written.push('crush')
  }
  // Droid CLI reads a customModels array and shows all of them in its picker.
  if (on('droid')) {
    applyJson(targets.droid.json, (existing) => {
      const prior = Array.isArray(existing.customModels) ? existing.customModels : []
      // Keep the user's own custom models; replace only the entries this
      // writer published (same id prefix, or the same router endpoint).
      const kept = prior.filter((item) => {
        if (typeof item?.id === 'string' && item.id.startsWith('custom:orca-router-')) return false
        return item?.baseUrl !== v1
      })
      const maxIndex = kept.reduce((max, item) => (Number.isFinite(item?.index) ? Math.max(max, item.index) : max), -1)
      const ours = modelIds.map((id, offset) => {
        const index = maxIndex + 1 + offset
        return {
          model: id,
          id: `custom:orca-router-${index}`,
          index,
          baseUrl: v1,
          apiKey: token,
          displayName: id,
          provider: 'openai'
        }
      })
      return { ...existing, customModels: [...kept, ...ours] }
    })
    written.push('droid')
  }
  // OpenClaw's provider map carries the model list; pin the first as default.
  if (on('openclaw')) {
    const read = readJsonFile(targets.openclaw.json)
    if (read.ok) {
      const existing = read.value
      const rawModelIds = modelIds.map((id) => `orca-router/${id}`)
      const fallback = first ? `orca-router/${first}` : ''
      const context = modelContext(modelState, 'openclaw', rawModelIds)
      const currentModel = existing.agents?.defaults?.model
      const plan = planAgentModel({
        current: typeof currentModel === 'string' ? currentModel : currentModel?.primary,
        rawModelIds,
        fallback,
        context
      })
      applyJson(targets.openclaw.json, (current) => {
        const next = {
          ...current,
          models: {
            ...(current.models ?? {}),
            providers: {
              ...(current.models?.providers ?? {}),
              'orca-router': {
                baseUrl: v1,
                apiKey: token,
                api: 'openai-completions',
                models: modelIds.map((id) => ({ id, name: id.split('/').pop() || id }))
              }
            }
          }
        }
        if (plan.write && plan.value) {
          const prior = current.agents?.defaults?.model
          next.agents = {
            ...(current.agents ?? {}),
            defaults: {
              ...(current.agents?.defaults ?? {}),
              model: {
                ...(prior && typeof prior === 'object' && !Array.isArray(prior) ? prior : {}),
                primary: plan.value
              }
            }
          }
          rememberApplied(context, 'model', plan.value)
        }
        return next
      })
    }
    written.push('openclaw')
  }
  // OMP discovers models itself with `openai-models-list`, so its picker always
  // reflects the gateway's current /v1/models.
  if (on('omp')) {
    transformFile(targets.ompModels.yaml, (text) => {
      const clean = stripManaged(text)
      const provider = [
        '  orca-router:',
        `    baseUrl: ${v1}`,
        `    apiKey: ${token}`,
        '    api: openai-completions',
        '    authHeader: true',
        '    discovery:',
        '      type: openai-models-list',
        '      injectV1: false'
      ]
      return upsertYamlSectionMapEntry(clean, 'providers', 'orca-router', provider) ?? text
    })
    transformFile(targets.ompConfig.yaml, (text) => {
      const clean = stripManaged(text)
      const rawModelIds = modelIds.map((id) => `orca-router/${id}`)
      const context = modelContext(modelState, 'omp', rawModelIds)
      const currentModel = yamlSectionScalar(clean, 'modelRoles', 'default') || yamlSectionScalar(text, 'modelRoles', 'default')
      const plan = planAgentModel({
        current: currentModel,
        rawModelIds,
        fallback: first ? `orca-router/${first}` : '',
        context
      })
      const keep = plan.write ? plan.value : currentModel
      if (!keep) return clean
      if (yamlSectionScalar(clean, 'modelRoles', 'default') === keep) return clean
      const next = upsertYamlSectionScalar(clean, 'modelRoles', 'default', keep)
      if (next === null) return text
      if (plan.write && plan.value) rememberApplied(context, 'model', plan.value)
      return next
    })
    written.push('omp')
  }
  // Hermes reads custom_providers with a model map plus per-role pins.
  if (on('hermes')) {
    transformFile(targets.hermes.yaml, (text) => {
      const clean = stripManaged(text)
      const context = modelContext(modelState, 'hermes', modelIds)
      const currentModel = yamlSectionScalar(clean, 'model', 'default') || yamlSectionScalar(text, 'model', 'default')
      const plan = planAgentModel({ current: currentModel, rawModelIds: modelIds, fallback: first, context })
      let next = clean
      const keep = plan.write ? plan.value : currentModel
      if (keep && yamlSectionScalar(next, 'model', 'default') !== keep) {
        next = upsertYamlSectionScalar(next, 'model', 'default', keep)
        if (next === null) return text
      }
      if (keep) {
        const provider = yamlSectionScalar(next, 'model', 'provider')
        if (provider !== 'orca-router' && (plan.write || (plan.state === 'routable' && !provider))) {
          next = upsertYamlSectionScalar(next, 'model', 'provider', 'orca-router')
          if (next === null) return text
        }
      }
      const providerLines = [
        '  - name: orca-router',
        `    base_url: ${v1}`,
        '    key_env: LLM_ROUTER_API_KEY',
        '    models:',
        ...(modelIds.length ? modelIds.map((id) => `      ${JSON.stringify(id)}: {}`) : ['      {}'])
      ]
      next = upsertYamlListEntry(
        next,
        'custom_providers',
        (chunk) => chunk.some((line) => /name:\s*['"]?orca-router['"]?(?:\s+#.*)?\s*$/.test(line.trim())),
        providerLines
      )
      if (next === null) return text
      if (plan.write && plan.value) rememberApplied(context, 'model', plan.value)
      return next
    })
    applyEnvFile(targets.hermes.env, [['LLM_ROUTER_API_KEY', token]])
    written.push('hermes')
  }
  // jcode keeps provider profiles in TOML. Its default model lives under
  // [provider] (default_provider/default_model), not inside the provider table.
  if (on('jcode')) {
    transformFile(targets.jcode.toml, (text) => {
      const clean = stripManaged(text)
      const context = modelContext(modelState, 'jcode', modelIds)
      const currentModel = tomlTableValue(clean, 'provider', 'default_model') || tomlTableValue(text, 'provider', 'default_model')
      const currentProvider = tomlTableValue(clean, 'provider', 'default_provider') || tomlTableValue(text, 'provider', 'default_provider')
      const plan = planAgentModel({ current: currentModel, rawModelIds: modelIds, fallback: first, context })
      let next = upsertTomlTable(clean, 'providers.orca-router', [
        'type = "openai-compatible"',
        `base_url = ${tomlString(v1)}`,
        `api_key = ${tomlString(token)}`,
        'requires_api_key = false'
      ])
      const appliedProvider = context.applied.provider
      const providerOurs = !currentProvider || currentProvider === appliedProvider || appliedProvider === undefined
      if (plan.write && plan.value && providerOurs) {
        next = upsertTomlTableKey(next, 'provider', 'default_provider', tomlString('orca-router'))
        next = upsertTomlTableKey(next, 'provider', 'default_model', tomlString(plan.value))
        rememberApplied(context, 'provider', 'orca-router')
        rememberApplied(context, 'model', plan.value)
      } else if (currentModel) {
        const provider = tomlTableValue(next, 'provider', 'default_provider')
        if (provider === 'orca-router' && tomlTableValue(next, 'provider', 'default_model') !== currentModel) {
          next = upsertTomlTableKey(next, 'provider', 'default_model', tomlString(currentModel))
        }
      }
      return next
    })
    written.push('jcode')
  }

  for (const id of Object.keys(modelState)) {
    if (id !== MODEL_STATE_CORRUPT && !on(id)) delete modelState[id]
  }
  if (modelState[MODEL_STATE_CORRUPT]) {
    // Keep the fail-safe durable for every active agent, including one whose
    // config could not be read this run, then drop the marker once every
    // active agent has its own entry.
    for (const id of AGENT_CONFIG_AGENT_IDS) {
      if (on(id) && !modelState[id]) modelState[id] = { published: [], applied: {} }
    }
    if (AGENT_CONFIG_AGENT_IDS.some((id) => on(id) && modelState[id])) delete modelState[MODEL_STATE_CORRUPT]
  }
  saveModelState(modelState)
  return written
}

function writePiFiles({ v1, token, modelIds = [], first = '' }) {
  const piModels = { providers: { 'orca-router': {
    api: 'openai-responses',
    apiKey: token,
    authHeader: true,
    baseUrl: v1,
    models: modelIds.map((id) => ({ id, name: id }))
  } } }
  markCreated(join(PI_AGENT_DIR, 'models.json'))
  markCreated(join(PI_AGENT_DIR, 'settings.json'))
  markCreated(join(PI_AGENT_DIR, 'auth.json'))
  atomicWrite(join(PI_AGENT_DIR, 'models.json'), `${JSON.stringify(piModels, null, 2)}\n`)
  const originalSettings = home('.pi', 'agent', 'settings.json')
  let piSettings = {}
  if (existsSync(originalSettings)) {
    try { piSettings = JSON.parse(readFileSync(originalSettings, 'utf8')) } catch { /* ignore */ }
  }
  // Keep the user's look-and-feel prefs but not their package list: Pi would
  // otherwise re-download every package into our throwaway agent dir.
  const { packages: _packages, ...piPrefs } = piSettings
  atomicWrite(join(PI_AGENT_DIR, 'settings.json'), `${JSON.stringify({
    ...piPrefs,
    defaultProvider: 'orca-router',
    ...(first ? { defaultModel: `orca-router/${first}` } : {})
  }, null, 2)}\n`)
  atomicWrite(join(PI_AGENT_DIR, 'auth.json'), '{}\n')
  mkdirSync(PI_SESSION_DIR, { recursive: true })
}

/** Write the generated Pi agent dir used by an Orca-launched Pi. */
export function writePiLaunchConfig(config, { base, token, modelIds = [] } = {}) {
  const v1 = `${String(base).replace(/\/+$/, '')}/v1`
  writePiFiles({ v1, token, modelIds, first: fallbackModel(config, modelIds) })
  return PI_AGENT_DIR
}

/** Write the generated Kilo provider block used by an Orca-launched Kilo. */
export function writeKiloLaunchConfig(config, { base, token, modelIds = [] } = {}) {
  const v1 = `${String(base).replace(/\/+$/, '')}/v1`
  const provider = {
    npm: '@ai-sdk/openai-compatible',
    package: '@ai-sdk/openai-compatible',
    name: 'LLM Router for Orca',
    options: { baseURL: v1, apiKey: token },
    models: Object.fromEntries(modelIds.map((id) => [id, { name: id }]))
  }
  markCreated(KILO_CONFIG_FILE)
  atomicWrite(KILO_CONFIG_FILE, `${JSON.stringify({ provider: { 'orca-router': provider } }, null, 2)}\n`)
  return KILO_CONFIG_FILE
}

/** Env additions and command pin needed to launch Pi against the gateway. */
export function piLaunchInfo(modelIds = []) {
  return {
    env: {
      PI_CODING_AGENT_DIR: PI_AGENT_DIR,
      PI_CODING_AGENT_SESSION_DIR: PI_SESSION_DIR
    },
    provider: 'orca-router',
    model: modelIds[0] ?? ''
  }
}

/** Restore every file we touched. Safe to call repeatedly. */
export function restoreAgentConfigs() {
  migrateLegacyBackups()
  const restored = []
  const manifest = readManifest()
  const entryPaths = new Set()
  for (const entry of manifest) {
    if (!isAbsolute(entry.path)) continue
    entryPaths.add(entry.path)
    const backup = backupPath(entry.path)
    // Remove a file only while it still has exactly the content we wrote. If
    // the agent changed it, keep its data and strip only our text block.
    if (entry.hash && entry.hash === hashFile(entry.path)) {
      removeFileOnly(entry.path)
      restored.push(entry.path)
    } else if (!entry.hash && existsSync(backup) && isFile(entry.path)) {
      atomicWrite(entry.path, readFileSync(backup, 'utf8'))
    } else {
      stripManagedFile(entry.path)
    }
    rmSync(backup, { force: true })
  }
  rmSync(MANIFEST, { force: true })
  rmSync(MODEL_STATE_FILE, { force: true })
  for (const backup of readdirSafe(BACKUP_DIR)) {
    // Only hex-encoded absolute paths are ours. `.DS_Store`, `created.json`
    // and stray files must never become an empty path that writes in the CWD.
    if (!/^[0-9a-f]+$/i.test(backup) || backup.length % 2) continue
    const path = Buffer.from(backup, 'hex').toString('utf8')
    if (!isAbsolute(path)) continue
    if (entryPaths.has(path)) continue
    const source = join(BACKUP_DIR, backup)
    if (existsSync(source)) {
      // Never recreate a config folder the user uninstalled.
      if (isFile(path)) {
        atomicWrite(path, readFileSync(source, 'utf8'))
        restored.push(path)
      }
    }
    rmSync(source, { force: true })
  }
  for (const group of Object.values(AGENT_GROUPS)) {
    for (const path of group.paths) stripManagedFile(path)
  }
  restoreClaudeGlobalEnv(AGENT_CONFIG_TARGETS.claude.settings)
  return restored
}

function readdirSafe(path) {
  try { return readdirSync(path) } catch { return [] }
}
