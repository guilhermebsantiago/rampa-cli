import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { check } from '../../api/check.ts'
import { RampaError } from '../../core/util.ts'
import { t } from '../../i18n.ts'
import { colorsEnabled, paint } from '../../report/color.ts'
import { formatReports } from '../../report/formats.ts'
import type { GlobalContext } from '../context.ts'

const RECORDED = join('demo', 'recorded')
const PAGE = 'examples-store-before.snapshot.json'
/** The model whose answers the recording holds: they are cached under its name. */
const RECORDED_MODEL = 'ollama:gemma4:12b'

/** The recording, which ships with the package: above src/ in a checkout, above dist/ once built. */
export function recordedDir(from = dirname(fileURLToPath(import.meta.url))): string {
  for (let dir = from; ; dir = dirname(dir)) {
    if (existsSync(join(dir, RECORDED, PAGE))) return join(dir, RECORDED)
    if (dirname(dir) === dir) throw new RampaError('demo-missing', `The recorded demo (${RECORDED}) is not in this install of rampa-cli.`)
  }
}

/**
 * rampa demo: a judged report before anything is set up. It replays the store page's recording, so it needs no model,
 * browser, key or network, and reads neither the project's config nor its waivers. It exits 0: it is not a check of
 * the user's pages.
 */
export async function runDemo(context: GlobalContext): Promise<number> {
  const { locale } = context
  const dir = recordedDir()
  const [report] = await check(join(dir, PAGE), {
    model: RECORDED_MODEL,
    offline: true,
    cacheDir: join(dir, 'cache'),
    config: false,
    waivers: [],
    locale,
  })
  if (!report) throw new RampaError('demo-missing', 'The recorded demo gave no report.')
  const p = paint(colorsEnabled())
  const fromEngine = report.findings.filter((finding) => finding.source === 'engine').length
  const summary = t(locale, 'demoSummary', { total: report.findings.length, engine: report.engine.name, fromEngine, added: report.findings.length - fromEngine })
  process.stdout.write(`\n${t(locale, 'demoIntro', { model: RECORDED_MODEL })}\n`)
  process.stdout.write(formatReports('pretty', [report], { verbose: false, paint: p }))
  process.stdout.write(`\n${p.bold(summary)}\n${t(locale, 'demoNext')}\n\n`)
  return 0
}
