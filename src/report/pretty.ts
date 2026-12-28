import { relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { adoptionLines, noNewFindings } from '../adoption/render.ts'
import { am } from '../advisory/messages.ts'
import { unjudgedCandidates } from '../core/gate.ts'
import { type GroupOf, reportGroups } from '../core/groups.ts'
import type { Finding, Report } from '../core/types.ts'
import { type Locale, t } from '../i18n.ts'
import { estimateCostUsd, subscriptionOf } from '../providers/models.ts'
import { compareCriteria, criterionLabel, criteriaFor, versionOf } from '../wcag.ts'
import { advisoryLines, cogaCoverage } from './advisory.ts'
import type { Painter } from './color.ts'
import { captureLines, confirmationText, coverageRows, entriesOf, groupWhy, memberAbout, methodsText, plural, readingText, reviewGroups, statusText, thresholdLevel } from './common.ts'
import { timingLines } from './timings.ts'

export interface PrettyOptions {
  verbose: boolean
  paint: Painter
}

export function renderReport(report: Report, options: PrettyOptions): string {
  const { paint: p, verbose } = options
  const locale = report.locale
  const lines: string[] = []

  lines.push(p.bold(displayTarget(report.target)))
  const version = versionOf(report.wcagTarget)
  const meta = [`${t(locale, 'surface')}: ${report.surface}`, t(locale, 'wcagTarget', { version }), `${report.engine.name} ${report.engine.version}`]
  if (report.model) meta.push(`${t(locale, 'model')}: ${report.model}`)
  // Fast mode says so up front; what it left out is in the coverage.
  if (report.coverage.fast) meta.push(t(locale, 'fastMode'))
  lines.push(p.dim(meta.join(' · ')))
  // Forms the probe submitted (--allow-submit) come first: the run wrote to a server.
  const submitted = submissionLine(report)
  if (submitted) lines.push(p.bold(p.yellow(submitted)))
  lines.push('')

  if (report.findings.length === 0) {
    // A page the site replaced with a bot check, or a target that could not be loaded, was not checked at all: "no failures" would read as a pass.
    const unchecked = report.notLoaded ? 'notLoadedHeadline' : report.blocked ? 'blockedHeadline' : undefined
    lines.push(unchecked ? p.bold(p.yellow(t(locale, unchecked))) : p.green(noNewFindings(report) ?? t(locale, 'noFindings')))
    lines.push('')
  }

  // A burst of near-identical findings is one entry: the group, an example and its elements (core/groups.ts).
  const grouped = reportGroups(report)
  const byCriterion = (findings: readonly Finding[], below?: { level: string }) => {
    const groups = new Map<string, Finding[]>()
    for (const finding of findings) groups.set(finding.criterion, [...(groups.get(finding.criterion) ?? []), finding])
    for (const criterion of [...groups.keys()].sort(compareCriteria)) {
      lines.push(p.bold(criterionLabel(criterion, locale)))
      for (const entry of entriesOf(groups.get(criterion) ?? [], grouped)) {
        lines.push(...(entry.group ? renderGroup(entry.group, locale, p, { below, verbose }) : renderFinding(entry.finding, locale, p, below)))
      }
      lines.push('')
    }
  }
  byCriterion(report.findings)
  // --verbose: the findings below the threshold, under a heading of their own and each one marked, never as confirmed ones.
  if (verbose && report.belowThreshold.length > 0) {
    const level = thresholdLevel(report)
    lines.push(p.bold(p.yellow(t(locale, 'belowThresholdTitle', { level }))), '')
    byCriterion(report.belowThreshold, { level })
  }
  // Advisories of a --profile come after the WCAG findings, in a section of their own.
  lines.push(...advisoryLines(report, verbose, p))

  const review = reviewGroups(report)
  if (review.length > 0) {
    lines.push(p.bold(t(locale, 'reviewTitle')), p.dim(t(locale, 'reviewIntro', { engine: report.engine.name })))
    for (const group of review) {
      lines.push(`  ${p.yellow('?')} ${criterionLabel(group.criterion, locale)}: ${plural(locale, 'reviewElements', group.items.length)} · ${group.ruleId}`)
      lines.push(p.dim(`    ${group.reason}`))
      if (verbose) {
        for (const item of group.items.slice(0, 20)) {
          const said = item.message !== group.reason ? `: ${item.message}${item.model && item.evidence ? ` ${item.evidence}` : ''}` : ''
          lines.push(p.dim(`    ${item.ref ?? item.target ?? ''}${said}`))
        }
      }
    }
    lines.push('')
  }

  const notes = notesOf(report, verbose)
  if (notes.length > 0) {
    for (const note of notes) lines.push(p.yellow(note))
    lines.push('')
  }
  // How the page was read, from the capture record, next to the notes and with or without --verbose; nothing when it has nothing to say.
  const capture = captureLines(report, locale)
  if (capture.length > 0) lines.push(p.bold(t(locale, 'captureTitle')), ...capture.map((line) => `  ${line}`), '')
  const adoption = adoptionLines(report, verbose, p)
  if (adoption.length > 0) lines.push(...adoption, '')

  if (verbose && report.discarded.length > 0) {
    lines.push(p.bold(t(locale, 'discardedTitle')))
    for (const item of report.discarded) {
      lines.push(`  ${p.gray(item.ref)}  ${item.reason}`)
      const claim = (item.output ?? {}) as Record<string, unknown>
      const parts = [claim.verdict, claim.detectedLanguage && `${t(locale, 'detected')} ${claim.detectedLanguage}`, claim.problem !== 'none' && claim.problem]
        .filter((part): part is string => typeof part === 'string' && part !== '')
      if (typeof claim.evidence === 'string') parts.push(`"${claim.evidence.length > 70 ? `${claim.evidence.slice(0, 69)}…` : claim.evidence}"`)
      if (parts.length > 0) lines.push(p.dim(`    ${t(locale, 'modelSaid')}: ${parts.join(' · ')}`))
    }
    lines.push('')
  }

  const usage = usageLine(report)
  if (usage) lines.push(p.dim(usage), '')
  // --timings: where the page's time went, before the coverage it bought.
  const timings = timingLines(report, p)
  if (timings.length > 0) lines.push(...timings, '')

  lines.push(p.bold(t(locale, 'coverageTitle')))
  const rows = coverageRows(report)
  const width = Math.max(...rows.map((row) => row.label.length)) + 2
  for (const row of rows) {
    const text =
      row.key !== 'notChecked'
        ? row.text
        : verbose
          ? list(row.criteria)
          : t(locale, 'coverageNotCheckedCount', { count: row.criteria.length, total: criteriaFor(version).length, version })
    lines.push(`  ${row.label.padEnd(width)}${text}`)
    // Under the probed line, one line per criterion a probe rule checked: the method, its conditions and what it found.
    if (row.key === 'probes') for (const line of probeCoverageLines(report).slice(1)) lines.push(`  ${line}`)
  }
  lines.push(p.dim(`  ${t(locale, version === '2.1' ? 'coverageParsing21' : 'coverageParsing22')}`))
  // The cognitive profile's coverage, after the WCAG lines: what it screened, never a verdict.
  const coga = cogaCoverage(report, verbose)
  if (coga && 'off' in coga) lines.push(p.dim(`  ${coga.off}`))
  else if (coga) lines.push(`  ${coga.title}`, ...coga.lines.map((line) => `    ${line}`))
  if (verbose) lines.push(...criteriaLines(report, p))
  lines.push(p.bold(t(locale, report.surface === 'web' ? 'disclaimer' : report.surface === 'image' ? 'disclaimerImage' : 'disclaimerScreen')))
  lines.push(p.dim(t(locale, 'manualReview')))
  if (report.advisory) lines.push(p.dim(am(locale, 'cogaPeople')))
  return lines.join('\n')
}

/** What the judgment took: model calls, tokens and the estimated price, counting cached results at what they cost. */
export function usageLine(report: Report): string | undefined {
  const { usage, locale } = report
  if (usage.calls + usage.cachedCalls === 0) return undefined
  const decimal = (value: number, digits: number) => {
    const text = value.toFixed(digits)
    return locale === 'pt-BR' ? text.replace('.', ',') : text
  }
  const line = t(locale, 'usage', {
    calls: usage.calls,
    cached: usage.cachedCalls,
    input: decimal(usage.inputTokens / 1000, 1),
    output: decimal(usage.outputTokens / 1000, 1),
  })
  // A subscription has no per-token price to show; the usage counts against the plan's limits instead.
  const subscription = subscriptionOf(report.model)
  if (subscription) return `${line} · ${t(locale, 'usageSubscription', subscription)}`
  const cost = estimateCostUsd(report.model, usage.inputTokens, usage.outputTokens)
  if (cost === undefined) return line
  if (cost === 0) return `${line} · ${t(locale, 'usageLocal')}`
  return `${line} · ${cost < 0.0001 ? `< US$ ${decimal(0.0001, 4)}` : `≈ US$ ${decimal(cost, 4)}`}`
}

/**
 * One finding: its element, message, evidence, patch, and a line with its confidence, method and id. `below` marks one
 * below the confidence threshold (--verbose), with the threshold, so it never reads as a confirmed failure.
 */
export function renderFinding(finding: Finding, locale: Locale, p: Painter, below?: { level: string }): string[] {
  const lines: string[] = []
  lines.push(`  ${below ? p.yellow('~') : p.redBold('✗')} ${finding.ref ?? finding.target ?? ''}`)
  lines.push(`    ${finding.message}`)
  if (finding.evidence) lines.push(`    ${t(locale, 'evidence')}: "${finding.evidence}"`)
  if (finding.patch?.before && finding.patch.after) {
    lines.push(`    ${t(locale, 'patch')}:`)
    lines.push(`      ${p.red(`- ${finding.patch.before}`)}`)
    lines.push(`      ${p.green(`+ ${finding.patch.after}`)}`)
  }
  // A screenshot has no tree: the element was placed by a model, and the reader should know.
  if (finding.locatedBy) lines.push(p.dim(`    ${t(locale, 'locatedBy', { model: finding.locatedBy })}${finding.html ? ` · ${finding.html}` : ''}`))
  // Probe findings are always experimental; any other finding says so when its method is (Finding.experimental).
  const experimental = finding.experimental || finding.source === 'probe' ? [t(locale, 'experimental')] : []
  // The id is what a waiver names, so every finding prints it.
  const tail = [...(below ? [t(locale, 'belowThresholdShort', { level: below.level })] : []), `id ${finding.fingerprint}`]
  let parts: string[]
  if (finding.source === 'probe') {
    parts = [`${t(locale, 'confidence')} ${t(locale, finding.confidence)}`, ...experimental, `${t(locale, 'probeRule')} ${finding.ruleId}`]
    if (finding.beyondTarget) parts.push(t(locale, 'probeBeyondTarget'))
  } else if (finding.source === 'engine') {
    parts = [t(locale, finding.confidence), ...experimental, `${t(locale, 'engineRule')} ${finding.ruleId}`]
  } else if (finding.source === 'rule') {
    parts = [`${t(locale, 'confidence')} ${t(locale, finding.confidence)}`, ...experimental, `${t(locale, 'rampaRule')} ${finding.ruleId}`]
  } else {
    parts = [`${t(locale, 'confidence')} ${t(locale, finding.confidence)}`, ...experimental]
    if (finding.agreement) parts.push(`${finding.agreement.votes}/${finding.agreement.total} ${t(locale, 'runs')}`)
    parts.push(t(locale, 'verified'))
    if (finding.confirmation) parts.push(confirmationText(finding.confirmation, locale))
  }
  lines.push(p.dim(`    ${[...parts, ...tail].join(' · ')}`))
  // The documented reading the claim applies (Finding.techniques), after the second pass's words.
  const reading = readingText(finding.techniques, locale)
  if (reading) lines.push(p.dim(`    ${reading}`))
  return lines
}

/** Elements of a group the terminal lists without --verbose; the JSON report has every member. */
const LISTED_MEMBERS = 10

/**
 * A group of near-identical findings as one entry: how many, why they are together and that each is a finding, one
 * example as a finding is shown, then its elements with their ids (all of them with --verbose).
 */
export function renderGroup(entry: GroupOf, locale: Locale, p: Painter, options: { below?: { level: string } | undefined; verbose?: boolean | undefined } = {}): string[] {
  const { group, members } = entry
  const [example] = members
  if (!example) return []
  const lines = [`  ${options.below ? p.yellow('~') : p.redBold('✗')} ${p.bold(t(locale, 'groupTitle', { count: group.count }))}`, `    ${groupWhy(group, locale)}`]
  // The example as a finding is shown, one step in: its element's line becomes "Example: <element>".
  const [, ...rest] = renderFinding(example, locale, p, options.below)
  lines.push(`    ${t(locale, 'groupExample')}: ${example.ref ?? example.target ?? ''}`, ...rest.map((line) => `  ${line}`))
  lines.push(`    ${plural(locale, 'reviewElements', members.length)}:`)
  const listed = options.verbose ? members : members.slice(0, LISTED_MEMBERS)
  for (const member of listed) {
    const about = memberAbout(member)
    lines.push(p.dim(`      ${member.ref ?? member.target ?? ''}${about ? ` · "${about}"` : ''} · id ${member.fingerprint}`))
  }
  if (listed.length < members.length) lines.push(p.dim(`      ${t(locale, 'groupMore', { count: members.length - listed.length })}`))
  lines.push(p.dim(`    ${t(locale, 'groupLabel')} ${group.id}`))
  return lines
}

/** One line per criterion a probe rule checked: the method, its conditions and what it found. */
export function probeCoverageLines(report: Report): string[] {
  const { locale } = report
  const rows = report.coverage.probes ?? []
  if (rows.length === 0) return []
  const lines = [t(locale, 'coverageProbed')]
  for (const row of [...rows].sort((a, b) => compareCriteria(a.criterion, b.criterion))) {
    const status = row.inventory
      ? t(locale, 'probeStatusInventory')
      : row.status === 'failures'
        ? t(locale, 'probeStatusFailures', { count: row.failures })
        : row.status === 'needs-review'
          ? t(locale, 'probeStatusReview', { count: row.review })
          : row.status === 'no-failure-found'
            ? t(locale, 'probeStatusClean')
            : t(locale, 'probeStatusNotChecked')
    // Experimental failures sit below the threshold: the line says so, next to "No confirmed failures".
    const listed = [...report.findings, ...(report.baseline?.known ?? [])]
    const hidden = row.failures > 0 && !listed.some((f) => f.source === 'probe' && f.criterion === row.criterion && f.ruleId === row.rule && !report.belowThreshold.includes(f))
    const extra = [
      hidden ? t(locale, 'probeBelowThreshold') : undefined,
      row.status !== 'not-checked' ? t(locale, 'probeApplicable', { count: row.applicable }) : undefined,
      row.failures > 0 && row.review > 0 ? t(locale, 'probeStatusReview', { count: row.review }) : undefined,
      row.unmatched > 0 ? t(locale, 'probeUnmatched', { count: row.unmatched }) : undefined,
      row.beyondTarget ? t(locale, 'probeBeyondTarget') : undefined,
      row.note,
    ].filter(Boolean)
    lines.push(`  ${row.criterion.padEnd(7)} ${row.method} (${row.rule}) · ${row.conditions}: ${status}${extra.length > 0 ? ` · ${extra.join(' · ')}` : ''}`)
  }
  return lines
}

/**
 * What the form probe submitted (--allow-submit) or would have (--submit-dry-run): every format prints it in its header
 * (the terminal under the target, Markdown under the summary, HTML at the top of the page's section).
 */
export function submissionLine(report: Report): string | undefined {
  const submissions = report.submissions
  if (!submissions) return undefined
  const origins = submissions.allowed.join(', ') || '—'
  if (submissions.dryRun) return t(report.locale, 'submissionsDryRun')
  if (submissions.skipped !== undefined || submissions.sent === 0) return t(report.locale, 'submissionsNone', { origins, reason: (submissions.skipped ?? 'no form could be submitted').replace(/; nothing (more )?was submitted$/, '') })
  return t(report.locale, 'submissionsSent', { origins, sent: submissions.sent, blocked: submissions.blocked })
}

export function notesOf(report: Report, verbose: boolean): string[] {
  const locale = report.locale
  // What the collector could not see comes first: it frames everything below it.
  const notes: string[] = [...(report.notes ?? [])]
  const sum = (key: 'discarded' | 'cannotTell' | 'offlineMisses' | 'errors' | 'candidates') =>
    report.criteria.reduce((total, c) => total + c[key], 0)
  if (report.llm === 'off') {
    const candidates = sum('candidates')
    if (candidates > 0) {
      notes.push(t(locale, 'judgmentSkipped', { count: candidates, criteria: report.criteria.map((c) => c.criterion).join(', ') }))
    }
  }
  // With candidates left unjudged, the report's own note already says it, and how to set a model up (core/gate.ts).
  if (report.llm === 'no-model' && unjudgedCandidates(report) === undefined) notes.push(t(locale, 'noModel'))
  if (sum('discarded') > 0) notes.push(t(locale, 'discarded', { count: sum('discarded') }))
  if (sum('cannotTell') > 0) notes.push(t(locale, 'cannotTell', { count: sum('cannotTell') }))
  if (sum('offlineMisses') > 0) notes.push(t(locale, 'offlineMisses', { count: sum('offlineMisses') }))
  if (sum('errors') > 0) notes.push(t(locale, 'judgmentErrors', { count: sum('errors'), error: report.errors[0] ?? '' }))
  // Always counted, with the threshold: without --verbose they are left out, with it they are listed apart and marked.
  if (report.belowThreshold.length > 0) {
    notes.push(t(locale, verbose ? 'belowThresholdListed' : 'belowThreshold', { count: report.belowThreshold.length, level: thresholdLevel(report) }))
  }
  const beyond = beyondTargetNote(report)
  if (beyond) notes.push(beyond)
  return notes
}

/** Findings on WCAG 2.2 criteria in a 2.1 run, counted by criterion; undefined when there are none. */
export function beyondTargetNote(report: Report): string | undefined {
  const beyond = report.beyondTarget ?? []
  if (beyond.length === 0) return undefined
  const counts = new Map<string, number>()
  for (const finding of beyond) counts.set(finding.criterion, (counts.get(finding.criterion) ?? 0) + 1)
  const list = [...counts].sort(([a], [b]) => compareCriteria(a, b)).map(([criterion, count]) => `${criterion} (${count})`)
  return t(report.locale, 'beyondTarget', { count: beyond.length, list: list.join(', ') })
}

/** --verbose: each criterion with its status and the methods behind it, then what stays manual. */
function criteriaLines(report: Report, p: Painter): string[] {
  const records = report.coverage.criteria ?? []
  if (records.length === 0) return []
  const { locale } = report
  const lines = ['', p.bold(`  ${t(locale, 'coverageCriteria')}`)]
  for (const record of records) {
    const status = `${statusText(record.status, locale)}${record.target === 'beyond' ? ` (${t(locale, 'statusBeyond')})` : ''}`
    lines.push(`  ${record.id.padEnd(7)}${status.padEnd(26)} ${methodsText(record, report)}`)
    lines.push(p.dim(`         ${t(locale, 'manualLabel')}: ${record.manual}`))
  }
  return lines
}

/** Local files show relative to the working directory, never as an absolute path. */
export function displayTarget(target: string): string {
  if (!target.startsWith('file://')) return target
  try {
    const path = relative(process.cwd(), fileURLToPath(target))
    return path.startsWith('..') ? target : path.split(sep).join('/')
  } catch {
    return target
  }
}

function list(items: readonly string[]): string {
  return items.length === 0 ? '—' : items.join(', ')
}
