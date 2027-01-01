// npm run karate:dashboard: reports/karate/index.html, from the results in tests/karate/target. scripts/karate.sh runs it
// after every suite, green or red.
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { page } from './page';
import { readAll } from './results';

const target = 'tests/karate/target';
const file = join('reports', 'karate', 'index.html');
mkdirSync(dirname(file), { recursive: true });
writeFileSync(file, page(readAll(target), relative(dirname(file), target)));
console.log(`Karate dashboard: ${file}`);
