// Coverage report of `npm run test:coverage`, from the raw V8 files that c8 collected.
//
// Why not `c8 report`: Playwright (tests) and tsx (API, worker) compile the same source file into two different texts.
// c8 adds up the character positions of both and reads them with one source map: lines that ran are reported as not
// covered, and the total moves when a test file is added. Here each compiled text is reported alone, then the results
// are added by source line. Same settings and threshold as c8: .c8rc.json.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Report } from 'c8';

const settings = JSON.parse(readFileSync('.c8rc.json', 'utf8'));
const raw = join(settings['reports-dir'], 'tmp');
const work = mkdtempSync(join(tmpdir(), 'coverage-'));
const options = {
  ...settings,
  excludeAfterRemap: settings['exclude-after-remap'],
  reportsDirectory: settings['reports-dir'],
  resolve: '',
  wrapperLength: 0,
};

/** url -> the different compiled texts seen for it, recognised by the length of their lines. */
const variants = new Map();
const variantOf = (url, sourceMap) => {
  const text = JSON.stringify(sourceMap?.lineLengths);
  const known = variants.get(url) ?? [];
  if (!known.includes(text)) known.push(text);
  variants.set(url, known);
  return known.indexOf(text);
};

/** One folder of raw files for each variant: a folder never holds two texts of the same source file. */
for (const file of readdirSync(raw)) {
  const { result, 'source-map-cache': sourceMaps = {}, ...rest } = JSON.parse(readFileSync(join(raw, file), 'utf8'));
  const scripts = Map.groupBy(
    result.filter(({ url }) => url.includes('/services/')),
    ({ url }) => variantOf(url, sourceMaps[url]),
  );
  for (const [variant, result] of scripts) {
    mkdirSync(join(work, String(variant)), { recursive: true });
    const maps = Object.fromEntries(result.map(({ url }) => [url, sourceMaps[url]]).filter(([, map]) => map));
    const content = JSON.stringify({ ...rest, result, 'source-map-cache': maps });
    writeFileSync(join(work, String(variant), file), content);
  }
}

const reports = readdirSync(work).map(variant => new Report({ ...options, tempDirectory: join(work, variant) }));
if (reports.length === 0) throw new Error(`no coverage data in ${raw}`);
const [coverage, ...others] = await Promise.all(reports.map(report => report.getCoverageMapFromAllCoverageFiles()));
for (const other of others) coverage.merge(other);
rmSync(work, { recursive: true });

reports[0].getCoverageMapFromAllCoverageFiles = () => Promise.resolve(coverage);
await reports[0].run();

const { pct } = coverage.getCoverageSummary().lines;
if (pct < settings.lines) {
  console.error(`ERROR: Coverage for lines (${pct}%) does not meet global threshold (${settings.lines}%)`);
  process.exitCode = 1;
}
