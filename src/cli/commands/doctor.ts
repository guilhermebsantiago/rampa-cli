import { createRequire } from 'node:module'
import { errorMessage } from '../../core/util.ts'
import { chooseModel, detectEnvironment } from '../../providers/detect.ts'
import { findOnPath } from '../../providers/cli/process.ts'
import { findProvider, hasGoogleAdc, lmStudioUrl, ollamaUrl } from '../../providers/registry.ts'
import { colorsEnabled, paint } from '../../report/color.ts'
import { adbVersion } from '../../surfaces/android/adb.ts'
import { launchBrowser } from '../../surfaces/web.ts'
import { VERSION } from '../../version.ts'
import type { GlobalContext } from '../context.ts'

const require = createRequire(import.meta.url)

interface SetupState {
  failures: number
  model: string | undefined
  ollama: { installed: boolean; reachable: boolean }
}

/** What to do after doctor's list, in order: only what this machine still lacks. */
export function nextSteps({ failures, model, ollama }: SetupState): { title: string; steps: string[] } {
  if (failures > 0) return { title: 'Next', steps: ['Fix the lines marked ✗ above, then run rampa doctor again.'] }
  if (model) return { title: 'Ready', steps: ['rampa check <url>'] }
  const local = ollama.reachable
    ? 'ollama pull gemma4:12b'
    : ollama.installed
      ? 'start Ollama, which is installed but not running (ollama serve); if the model is not there yet: ollama pull gemma4:12b'
      : 'install Ollama (https://ollama.com), then: ollama pull gemma4:12b'
  return {
    title: 'Next: give Rampa a model, one of these',
    steps: [
      `Local, free:  ${local} (an 8 GB download, about 9 GB of GPU memory)`,
      "Hosted:       set the provider's key, such as OPENAI_API_KEY, or put it in .env (rampa models lists them)",
      'Until then:   rampa demo shows a judged report, and rampa check <url> --no-llm runs the deterministic checks',
    ],
  }
}

export async function runDoctor(context: GlobalContext): Promise<number> {
  const p = paint(colorsEnabled())
  const ok = (label: string, detail: string) => console.log(`  ${p.green('✓')} ${label.padEnd(22)} ${detail}`)
  const bad = (label: string, detail: string) => console.log(`  ${p.red('✗')} ${label.padEnd(22)} ${detail}`)
  const info = (label: string, detail: string) => console.log(`  ${p.yellow('•')} ${label.padEnd(22)} ${detail}`)
  let failures = 0

  console.log(`\n  ${p.bold(`rampa ${VERSION} doctor`)}\n`)

  const [major = 0, minor = 0] = process.versions.node.split('.').map(Number)
  if (major > 22 || (major === 22 && minor >= 12)) ok('Node.js', process.versions.node)
  else {
    bad('Node.js', `${process.versions.node} (needs 22.12 or newer)`)
    failures++
  }

  try {
    const axe = require('axe-core/package.json') as { version: string }
    ok('axe-core', axe.version)
  } catch (error) {
    bad('axe-core', errorMessage(error))
    failures++
  }

  try {
    const browser = await launchBrowser()
    ok('Browser', `${browser.browserType().name()} ${browser.version()}`)
    await browser.close()
  } catch (error) {
    bad('Browser', errorMessage(error))
    failures++
  }

  const adb = await adbVersion()
  if (adb) ok('adb', `platform-tools ${adb} (for android: targets)`)
  else info('adb', 'not found (optional, for android: targets; see docs/android.md)')

  const env = await detectEnvironment()
  if (env.ollama.reachable) {
    ok('Ollama', env.ollama.models.length > 0 ? env.ollama.models.join(', ') : 'running, no models pulled (try: ollama pull gemma4:12b)')
  } else info('Ollama', `not reachable at ${ollamaUrl()} (optional, for local models)`)
  if (env.lmStudio.reachable) {
    ok('LM Studio', env.lmStudio.models.length > 0 ? env.lmStudio.models.join(', ') : `running at ${lmStudioUrl()}, no model loaded`)
  }

  const api = env.providers.filter((provider) => provider.where === 'api')
  for (const provider of api.filter((candidate) => candidate.ready)) {
    let detail = provider.set.join(', ')
    if ((provider.id === 'vertex' || provider.id === 'vertex-anthropic') && !process.env.GOOGLE_VERTEX_API_KEY) {
      detail += hasGoogleAdc() ? ' · Application Default Credentials' : ' · no Application Default Credentials found (gcloud auth application-default login)'
    }
    ok(provider.name, detail)
  }
  for (const provider of api.filter((candidate) => !candidate.ready && candidate.set.length > 0)) {
    info(provider.name, `needs ${provider.missing.join(' and ')}`)
  }
  if (!api.some((provider) => provider.ready)) {
    info('API providers', 'none configured (optional with a local model); rampa models lists them')
  }

  // Subscription CLIs: only the ones installed here; doctor never calls a model to find out more.
  const subscriptions = env.providers.filter((provider) => provider.where === 'subscription' && provider.cli?.installed)
  for (const provider of subscriptions) {
    const definition = findProvider(provider.id)
    const version = provider.cli?.version ? `${provider.cli.version} · ` : ''
    const signIn = provider.cli?.signIn
    if (signIn?.signedIn === false) info(provider.name, `${version}not signed in: ${definition?.cli?.signInHint ?? 'sign in to it'}`)
    else if (signIn?.subscription === false) info(provider.name, `${version}signed in with an API key or a cloud account (${signIn.detail}), not a subscription`)
    else {
      const state = signIn?.signedIn ? `signed in${signIn.detail ? ` (${signIn.detail})` : ''}` : 'installed; sign-in not checked'
      ok(provider.name, `${version}${state} · --model ${provider.id}:${definition?.example ?? 'default'}`)
    }
  }
  if (subscriptions.length === 0) {
    info('Subscriptions', 'no agent CLI found (optional: Codex CLI or Gemini CLI, signed in to your plan)')
  }

  const model = await chooseModel(undefined, context.config.model)
  if (model) ok('Model', `${model} ${p.dim('(when --model is not given)')}`)
  else info('Model', 'none available: rampa check cannot judge anything and exits 2, unless it runs with --no-llm')

  const ollamaInstalled = env.ollama.reachable || findOnPath('ollama') !== undefined
  const next = nextSteps({ failures, model, ollama: { reachable: env.ollama.reachable, installed: ollamaInstalled } })
  console.log(`\n  ${p.bold(next.title)}`)
  for (const step of next.steps) console.log(`  ${step}`)
  console.log('')
  return failures > 0 ? 1 : 0
}
