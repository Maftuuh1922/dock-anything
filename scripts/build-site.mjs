#!/usr/bin/env node
/* `npm run build` entry — thin ESM wrapper over build-site.cjs */
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { buildSite } = require('./build-site.cjs');
const here = path.dirname(fileURLToPath(import.meta.url));

const out = process.argv[2] || path.join(here, '..', 'docs');
const res = await buildSite(out);
console.log(`built ${res.index} (${res.bytes} bytes)`);
console.log(`assets: ${res.assets.join(', ')}`);