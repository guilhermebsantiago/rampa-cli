import { spawnSync } from 'node:child_process'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import pkg from '../package.json' with { type: 'json' }
import { nextSteps } from '../src/cli/commands/doctor.ts'
import { noModelNote } from '../src/core/gate.ts'
import { PROVIDERS } from '../src/providers/registry.ts'

const CLI = resolve('src/cli.ts')
const RECORDED = resolve('demo/recorded/examples-store-before.snapshot.json')

/** The CLI on a machine with no model at all: no key, and no server at Ollama's or LM Studio's address. */
function bare(args: string[], cwd = process.cwd()) {
  const env: NodeJS.ProcessEnv = { ...process.env, RAMPA_LOCALE: 'en', NO_COLOR: '1' }
  for (const name of ['RAMPA_MODEL', ...PROVIDERS.flatMap((provider) => provider.env)]) env[name] = ''
  env.OLLAMA_BASE_URL = 'http://127.0.0.1:9'
  env.LMSTUDIO_BASE_URL = 'http://127.0.0.1:9/v1'
  const run = spawnSync(process.execPath, [CLI, ...args], { cwd, env, encoding: 'utf8', maxBuffer: 20_000_000 })
  return { code: run.status, out: run.stdout, err: run.stderr }
}

const count = (text: string, part: string) => text.split(part).length - 1

describe('rampa demo', () => {
  it('shows a judged report in any folder, past a config that does not load, and exits 0', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rampa-demo-'))
    await writeFile(join(dir, 'rampa.config.json'), '{ not json')
    const run = bare(['demo'], dir)
    expect(run.err).toBe('')
    expect(run.code).toBe(0)
    expect(run.out).toContain('is a file name or a placeholder')
    expect(run.out).toContain('Model calls: 0 new')
    expect(run.out).toContain('9 confirmed failures on this page: axe-core alone reports 1, and Rampa adds 8.')
    expect(run.out).not.toContain('no cached judgment')
  }, 60_000)

  it('ships its recording, and only the page it shows', () => {
    expect(pkg.files).toContain('demo/recorded/cache')
    expect(pkg.files).toContain('demo/recorded/examples-store-before.*')
  })
})

describe('a first check with no model', () => {
  it('says once how to set a model up, keeps stderr to a short line, and exits 2', () => {
    const run = bare(['check', RECORDED])
    expect(run.code).toBe(2)
    expect(count(run.out, 'No model is set up')).toBe(1)
    expect(run.out).toContain('ollama pull gemma4:12b')
    expect(run.out).toContain('--no-llm')
    expect(run.err.trim().split('\n')).toHaveLength(1)
    expect(run.err).toContain('exit 2: no model is set up')
  }, 60_000)

  it('gives the whole message on stderr when stdout is not the terminal report', () => {
    const run = bare(['check', RECORDED, '--format', 'json'])
    expect(run.code).toBe(2)
    expect(run.err).toContain('ollama pull gemma4:12b')
    expect(JSON.parse(run.out).notes).toContainEqual(expect.stringContaining('No model is set up'))
  }, 60_000)

  it('adds up a crawl in one note, and says nothing when no page needed a model', () => {
    const criterion = { criterion: '2.4.4', applicable: true, candidates: 3, judged: 0, failed: 0, passed: 0, cannotTell: 0, discarded: 0, errors: 0, offlineMisses: 0 }
    const page = { llm: 'no-model' as const, criteria: [criterion] }
    expect(noModelNote([page, page], 'en')).toContain('the 6 candidate(s)')
    expect(noModelNote([{ llm: 'no-model', criteria: [] }], 'en')).toBeUndefined()
  })
})

describe("doctor's next step", () => {
  const none = { failures: 0, model: undefined }
  const text = (state: Parameters<typeof nextSteps>[0]) => nextSteps(state).steps.join('\n')

  it('installs, starts or fills Ollama, whichever is missing', () => {
    expect(text({ ...none, ollama: { installed: false, reachable: false } })).toContain('install Ollama')
    expect(text({ ...none, ollama: { installed: true, reachable: false } })).toContain('installed but not running')
    const running = text({ ...none, ollama: { installed: true, reachable: true } })
    expect(running).toContain('ollama pull gemma4:12b')
    expect(running).not.toMatch(/install Ollama|not running/)
  })

  it('is a check once a model is ready, and the failures first', () => {
    const ollama = { installed: true, reachable: true }
    expect(text({ failures: 0, model: 'ollama:gemma4:12b', ollama })).toBe('rampa check <url>')
    expect(text({ failures: 1, model: 'ollama:gemma4:12b', ollama })).toContain('✗')
  })
})
