import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { Browser } from 'playwright-core'
import { resolveProfiles } from '../../advisory/profile.ts'
import { loadWaivers } from '../../config.ts'
import { fileCache } from '../../core/cache.ts'
import { type CheckOptions, checkSnapshot, loweredCap } from '../../core/check.ts'
import { type FastCollection, fastCollectOptions, fastCollection, fastCoverage } from '../../core/fast.ts'
import { t } from '../../i18n.ts'
import { noModelNote, nothingJudgedNote } from '../../core/gate.ts'
import { type SiteCriteriaReport, type SitePage, type SiteReport, countReuse, findingSignatures, siteExitCode, summarizeSite } from '../../core/site.ts'
import { type Sibling, siblingsOf } from '../../core/siblings.ts'
import { Stopwatch } from '../../core/timings.ts'
import { pagePictureKeys, repeatedPictures } from '../../core/site-images.ts'
import type { Report } from '../../core/types.ts'
import { RampaError, errorMessage } from '../../core/util.ts'
import { resolveCriteria } from '../../criteria/index.ts'
import { emptyEngine } from '../../engine/axe.ts'
import { chooseModel } from '../../providers/detect.ts'
import type { ModelProvider } from '../../providers/types.ts'
import { colorsEnabled, paint } from '../../report/color.ts'
import { type SitePageRecord, judgeSiteQuestions, pageSetsOf, runSiteCriteria, siteFactsOf } from '../../site/index.ts'
import { withSiteCriteria } from '../../core/coverage.ts'
import { renderSiteReport } from '../../report/site.ts'
import { type BrowserOptions, addSiteCookies, contextOptions, describeConditions, webUrl } from '../../surfaces/browser-options.ts'
import {
  type CrawlOptions,
  Frontier,
  type SiteStart,
  SkipPage,
  type SkipReason,
  pageLinks,
  parseCrawlFlags,
  resolveSites,
  runCrawl,
  siteFetcher,
  sitemapLocations,
} from '../../surfaces/crawl.ts'
import { type FetchBytes, type SitemapRead, readSitemaps } from '../../surfaces/sitemap.ts'
import { recordingName } from '../../surfaces/targets.ts'
import { type Collected, collectWeb, launchBrowser } from '../../surfaces/web.ts'
import { VERSION } from '../../version.ts'
import type { GlobalContext } from '../context.ts'
import { type CheckCommandOptions, batchSetting, judgingLimits, resolveProvider, wcagOption } from './check.ts'
import { DEFAULT_WCAG, wcagTarget } from '../../wcag.ts'

const SKIP_ORDER: readonly SkipReason[] = ['robots', 'off-site', 'http', 'not-html', 'error']

interface SiteRun {
  browser: Browser
  fetch: FetchBytes
  crawl: CrawlOptions
  browserOptions: BrowserOptions
  options: CheckCommandOptions
  context: GlobalContext
  provider: ModelProvider | undefined
  check: Omit<CheckOptions, 'cache'>
  /** --time-limit per page, in milliseconds; undefined for none. */
  timeLimitMs: number | undefined
  needsImages: boolean
  progress: (message: string) => void
  /** The config's named sets of pages, checked before the crawl starts. */
  pageSets: Record<string, string[]> | undefined
  /** --fast: the shorter wait after load, the fewer captures and no contrast from pixels. */
  fast: FastCollection | undefined
}

/** `rampa check <url> --crawl`: the pages of a site, one summary for the site and a report per page. */
export async function runSiteCheck(targets: string[], options: CheckCommandOptions, context: GlobalContext, browserOptions: BrowserOptions): Promise<number> {
  const crawl = parseCrawlFlags(options)
  const starts = targets.map((target) => {
    const url = webUrl(target)
    if (!url) throw new RampaError('crawl-target', `--crawl needs http(s) URLs; got ${target}. A folder target already checks every .html file in it.`)
    return url
  })
  const criteria = resolveCriteria(options.criteria.split(','))
  // A mistake in the config's sets stops the run here, before any page is loaded or judged.
  const pageSets = pageSetsOf(context.config.pageSets)
  const spec = options.llm ? await chooseModel(options.model, context.config.model) : undefined
  const provider = await resolveProvider(spec, Boolean(options.offline), options.reasoning ?? context.config.reasoning)
  const { maxCandidates, timeLimitMs } = judgingLimits(options)
  const check: Omit<CheckOptions, 'cache'> = {
    criteria,
    llm: options.llm,
    provider,
    runs: Math.max(1, Number.parseInt(options.runs, 10) || 1),
    offline: Boolean(options.offline),
    locale: context.locale,
    minConfidence: options.minConfidence,
    concurrency: Math.max(1, Number.parseInt(options.concurrency, 10) || 4),
    waivers: await loadWaivers(),
    profiles: resolveProfiles(options.profile, context.config.profiles),
    coga: context.config.coga,
    wcag: wcagOption(options.wcag),
    maxCandidates,
    batch: batchSetting(options, context.config),
    // A crawl runs no probes and reads no link destinations either way: fast mode lists only what it changed.
    fast: options.fast ? fastCoverage({ criteria, llm: options.llm, probes: 0, linksSkipped: false, maxCandidates: loweredCap(maxCandidates), web: true }) : undefined,
  }
  const progress = (message: string) => {
    if (process.stderr.isTTY && options.format === 'pretty') process.stderr.write(`\x1b[2K${message}\r`)
  }

  const sites: SiteReport[] = []
  const browser = await launchBrowser()
  try {
    // robots.txt, sitemaps and start pages are fetched with the same session as the pages.
    const session = await browser.newContext(contextOptions(browserOptions))
    for (const start of starts) await addSiteCookies(session, start.href, browserOptions)
    const fetch = siteFetcher(session, browserOptions, starts, browserOptions.timeoutMs)
    progress('… robots.txt')
    const run: SiteRun = {
      browser,
      fetch,
      crawl,
      browserOptions,
      options,
      context,
      provider,
      check,
      timeLimitMs,
      needsImages: options.llm && criteria.some((criterion) => criterion.needs.vision),
      progress,
      pageSets,
      fast: options.fast ? fastCollection(criteria) : undefined,
    }
    for (const site of await resolveSites(targets, fetch)) sites.push(await checkSite(site, run))
  } finally {
    progress('')
    await browser.close()
  }

  // The gate in effect, next to each page's threshold, as a single check records it.
  for (const page of sites.flatMap((site) => site.pages)) page.failOn = options.failOn
  const json = `${JSON.stringify(sites.length === 1 ? sites[0] : sites, null, 2)}\n`
  if (options.format === 'json' && !options.output) process.stdout.write(json)
  if (options.format !== 'json') {
    const p = paint(colorsEnabled())
    const text = sites.map((site) => renderSiteReport(site, { verbose: Boolean(options.verbose), paint: p })).join('\n\n')
    process.stdout.write(`\n${text}\n`)
  }
  if (options.output) {
    await mkdir(dirname(options.output), { recursive: true })
    await writeFile(options.output, json, 'utf8')
  }
  // A page that asked for judgment and judged nothing makes the crawl exit 2: stderr says which, and why. With no model
  // it is every page for the same reason, so each site says it once.
  for (const site of sites) {
    const note = site.llm === 'no-model' ? noModelNote(site.pages, site.locale) : undefined
    if (note) process.stderr.write(`rampa: ${site.site}: ${options.format === 'json' ? note : t(site.locale, 'nothingJudgedNoModelShort')}\n`)
  }
  for (const page of sites.flatMap((site) => (site.llm === 'no-model' ? [] : site.pages))) {
    const nothing = nothingJudgedNote(page)
    if (nothing) process.stderr.write(`rampa: ${page.target}: ${nothing}\n`)
  }
  return siteExitCode(sites, options.failOn)
}

async function checkSite(site: SiteStart, run: SiteRun): Promise<SiteReport> {
  const { crawl, options } = run
  const frontier = new Frontier(site.origin, site.robots, crawl)
  frontier.skipped.push(...site.skipped)
  frontier.offer(
    site.starts.map((start) => start.url),
    0,
    undefined,
    true,
  )

  let sitemaps: SitemapRead = { urls: [], read: [], failed: [] }
  if (crawl.sitemap !== false && site.starts.length > 0) {
    run.progress('… sitemap')
    sitemaps = await readSitemaps(sitemapLocations(crawl.sitemap, site), run.fetch)
    if (sitemaps.read.length === 0) {
      const tried = sitemaps.failed.map((failure) => `${failure.url} (${failure.detail})`).join(', ')
      throw new RampaError('no-sitemap', `No sitemap could be read for ${site.origin}: ${tried}. Pass --sitemap <url>, or --crawl to follow links instead.`)
    }
    frontier.offer(sitemaps.urls, 1, 'sitemap')
  }

  const cache = countReuse(fileCache(options.cacheDir))
  const pages: Array<SitePage & { index: number }> = []
  const titles: Sibling[] = []
  // Which pages each captured picture showed on so far, so 1.4.5 can tell a site's own marks (a logo) from content.
  const pictures = new Map<string, Set<string>>()
  // What the criteria across pages (3.2.3, 3.2.6) read of each page, kept instead of the snapshot.
  const records: Array<SitePageRecord & { index: number }> = []
  // Pages load in parallel but are judged one at a time, in turn: a judgment made for one
  // page is in the cache before the next page asks for it, so a shared header costs one call.
  let judging: Promise<unknown> = Promise.resolve()
  let turns = 0

  await runCrawl(frontier, { concurrency: crawl.concurrency, delayMs: (site.robots.crawlDelaySeconds ?? 0) * 1000 }, async (task) => {
    run.progress(`… ${frontier.loaded}/${crawl.maxPages} ${task.url}`)
    let finalUrl = task.url
    let collected: Collected
    // Pages load in parallel and wait their turn to be judged: that wait is the timings' "other".
    const watch = options.timings ? new Stopwatch() : undefined
    try {
      collected = await collectWeb(run.browser, task.url, {
        timings: watch,
        runAxe: true,
        locale: run.context.locale,
        screenshotDir: options.screenshots ? '.rampa/screenshots' : undefined,
        captureImages: run.needsImages,
        browserOptions: run.browserOptions,
        wcag: run.check.wcag,
        presentation: run.check.profiles?.includes('cognitive'),
        ...fastCollectOptions(run.fast),
        inspect: async (page, response) => {
          finalUrl = page.url()
          const verdict = frontier.arrived(task, finalUrl, response?.status(), response?.headers()['content-type'])
          if (verdict) throw new SkipPage(verdict === 'duplicate' ? undefined : verdict)
          if (crawl.sitemap === false) frontier.offer(await pageLinks(page), task.depth + 1, finalUrl)
        },
      })
    } catch (error) {
      if (!(error instanceof SkipPage)) throw error
      if (error.skip) frontier.skipped.push(error.skip)
      return
    }
    const title = collected.snapshot.title?.trim()
    if (title) titles.push({ url: finalUrl, title })
    const pictureKeys = pagePictureKeys(collected.snapshot.root, finalUrl)
    for (const key of pictureKeys) {
      const pages = pictures.get(key) ?? new Set<string>()
      pages.add(finalUrl)
      pictures.set(key, pages)
    }
    let record: SitePageRecord | undefined
    try {
      record = siteFactsOf({ ...collected.snapshot, target: finalUrl })
    } catch {
      // A page the criteria across pages cannot read is left out of every set; its own report stands.
    }
    const turn = judging.then(async () => {
      cache.page = turns++
      // The titles of the pages read so far, so 2.4.2 can tell whether this page's title sets it apart from them.
      const siblings = siblingsOf(finalUrl, titles)
      // The pictures of this page the crawl has seen on other pages so far: on several, 1.4.5 takes them for the site's marks.
      const siteImages = repeatedPictures(pictureKeys, pictures, finalUrl)
      const snapshot = { ...collected.snapshot, target: finalUrl, ...(siblings.length > 0 ? { siblings } : {}), ...(siteImages ? { siteImages } : {}) }
      if (options.save) await saveRecording(options.save, snapshot, collected)
      // Pages are judged one at a time, so a page's time limit counts from its turn, not from its load.
      const deadline = run.timeLimitMs === undefined ? undefined : Date.now() + run.timeLimitMs
      const report = await checkSnapshot(snapshot, collected.engine, { ...run.check, cache, deadline, timings: watch })
      if (watch) report.timings = watch.result()
      return { snapshot, report }
    })
    judging = turn.catch(() => undefined)
    const { snapshot, report } = await turn
    pages.push({ url: finalUrl, report, signatures: findingSignatures(report.findings, snapshot), index: task.index })
    if (record) records.push({ ...record, index: task.index })
  })

  pages.sort((a, b) => a.index - b.index)
  records.sort((a, b) => a.index - b.index)
  const first: Report | undefined = pages[0]?.report
  let siteCriteria: SiteCriteriaReport | undefined
  try {
    siteCriteria = runSiteCriteria(records, {
      origin: site.origin,
      locale: run.context.locale,
      minConfidence: options.minConfidence,
      waivers: run.check.waivers,
      pageSets: run.pageSets,
      wcag: run.check.wcag ?? DEFAULT_WCAG,
    })
  } catch (error) {
    // The pages are checked and judged by now: a comparison that fails must not lose their report.
    process.stderr.write(`rampa: the criteria across pages (2.4.1, 2.4.2, 2.4.5, 3.2.3, 3.2.4, 3.2.6) did not run: ${errorMessage(error)}\n`)
  }
  // What the rules across pages left to a model (3.2.4 names on icon buttons, 3.2.6 help known by its text), three runs each.
  if (siteCriteria && options.llm && (run.provider || options.offline)) {
    run.progress('… questions across pages')
    try {
      await judgeSiteQuestions(siteCriteria, {
        provider: run.provider,
        cache,
        offline: Boolean(options.offline),
        locale: run.context.locale,
        concurrency: Math.min(2, run.check.concurrency),
        minConfidence: options.minConfidence,
        waivers: run.check.waivers,
        wcag: run.check.wcag ?? DEFAULT_WCAG,
      })
    } catch (error) {
      process.stderr.write(`rampa: the model questions across pages did not run: ${errorMessage(error)}\n`)
    }
  }
  const summary = summarizeSite(pages, cache.reused)
  const spent = siteCriteria?.usage
  if (spent) {
    summary.usage.calls += spent.calls
    summary.usage.cachedCalls += spent.cachedCalls
    summary.usage.inputTokens += spent.inputTokens
    summary.usage.outputTokens += spent.outputTokens
    summary.usage.latencyMs += spent.latencyMs
  }
  // The criteria across pages get a method of kind site, the status it gives, and leave "not checked" when they compared something.
  if (siteCriteria) {
    summary.coverage = withSiteCriteria(summary.coverage, siteCriteria, {
      version: run.check.wcag ?? DEFAULT_WCAG,
      locale: run.context.locale,
      minConfidence: options.minConfidence,
    })
  }
  return {
    schemaVersion: 1,
    kind: 'site',
    rampaVersion: VERSION,
    createdAt: new Date().toISOString(),
    site: site.origin,
    start: site.starts,
    crawl: {
      mode: crawl.sitemap === false ? 'links' : 'sitemap',
      maxPages: crawl.maxPages,
      maxDepth: crawl.maxDepth,
      concurrency: crawl.concurrency,
      include: crawl.include,
      exclude: crawl.exclude,
      ignoreQuery: crawl.ignoreQuery,
      robots: {
        url: site.robotsUrl,
        status: site.robots.status,
        group: site.robots.group,
        crawlDelaySeconds: site.robots.crawlDelaySeconds,
        detail: site.robots.detail,
      },
      sitemaps: sitemaps.read,
      sitemapErrors: sitemaps.failed,
    },
    browser: describeConditions(run.browserOptions),
    wcagTarget: wcagTarget(run.check.wcag ?? DEFAULT_WCAG),
    locale: run.context.locale,
    llm: first?.llm ?? (!options.llm ? 'off' : run.provider || options.offline ? 'on' : 'no-model'),
    model: run.provider?.id,
    engine: first?.engine ?? emptyEngine().engine,
    // Failures are recorded as pages finish loading; a fixed order keeps reports comparable between runs.
    notChecked: [...frontier.skipped].sort((a, b) => SKIP_ORDER.indexOf(a.reason) - SKIP_ORDER.indexOf(b.reason) || a.url.localeCompare(b.url)),
    notLoaded: frontier.notLoaded,
    beyondDepth: frontier.beyondDepth,
    summary,
    pages: pages.map((page) => page.report),
    siteCriteria,
  }
}

async function saveRecording(dir: string, snapshot: Collected['snapshot'], collected: Collected): Promise<void> {
  await mkdir(dir, { recursive: true })
  const name = recordingName(snapshot.target)
  await writeFile(join(dir, `${name}.snapshot.json`), `${JSON.stringify(snapshot)}\n`, 'utf8')
  await writeFile(join(dir, `${name}.engine.json`), `${JSON.stringify(collected.engine)}\n`, 'utf8')
}
