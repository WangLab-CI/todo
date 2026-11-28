// Deploy step: add ?v=<version> to every local script, stylesheet and module
// import in the site, so browsers load the new files after each deploy instead
// of mixing a fresh page with stale cached modules. Every reference gets the
// same version string, so each module is still loaded exactly once.
//   node scripts/version-assets.mjs <siteDir> <version>
import fs from 'node:fs';
import path from 'node:path';

const [dir, version] = process.argv.slice(2);
if (!dir || !/^[\w.-]+$/.test(version || '')) {
  console.error('usage: node scripts/version-assets.mjs <siteDir> <version>');
  process.exit(1);
}
const v = `?v=${version}`;
let files = 0, refs = 0;

// relative module specifiers: import x from './a.js', export * from '../b.js', import('./c.js')
const JS_RE = /((?:\bfrom|\bimport)\s*\(?\s*)(['"])(\.{1,2}\/[^'"?#]+\.js)\2/g;
// local <script src> and <link href> in HTML (absolute http(s) URLs are left alone)
const HTML_RE = /(<(?:script|link)\b[^>]*?\b(?:src|href)=)(["'])(?!https?:|\/\/|data:)([^"'?#]+\.(?:js|css))\2/g;

function walk(d) {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p);
    else if (/\.(js|mjs|html)$/.test(e.name)) {
      const src = fs.readFileSync(p, 'utf8');
      const re = e.name.endsWith('.html') ? HTML_RE : JS_RE;
      let n = 0;
      const out = src.replace(re, (_, pre, q, spec) => { n++; return `${pre}${q}${spec}${v}${q}`; });
      if (n) { fs.writeFileSync(p, out); files++; refs += n; }
    }
  }
}
walk(dir);
console.log(`Versioned ${refs} references in ${files} files with ${v}`);
