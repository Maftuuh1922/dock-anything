#!/usr/bin/env node
/*
 * LaTeX → Markdown for the importer. Not a TeX engine: it maps the constructs
 * a document is made of (sections, emphasis, lists, quotes, verbatim, simple
 * tables) so the block model keeps the original order and hierarchy.
 */
'use strict';

function stripComments(src) {
  return src.split('\n').map((line) => {
    let out = '';
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '%' && line[i - 1] !== '\\') break;
      out += line[i];
    }
    return out;
  }).join('\n');
}

function inline(s) {
  let out = String(s);
  out = out.replace(/\\textbf\{([^{}]*)\}/g, '$1');
  out = out.replace(/\\textit\{([^{}]*)\}/g, '$1');
  out = out.replace(/\\emph\{([^{}]*)\}/g, '$1');
  out = out.replace(/\\texttt\{([^{}]*)\}/g, '$1');
  out = out.replace(/\\underline\{([^{}]*)\}/g, '$1');
  out = out.replace(/\\footnote\{([^{}]*)\}/g, ' ($1)');
  out = out.replace(/\\cite\{([^{}]*)\}/g, '[$1]');
  out = out.replace(/\\ref\{([^{}]*)\}/g, '$1');
  out = out.replace(/\\label\{[^{}]*\}/g, '');
  out = out.replace(/\\href\{([^{}]*)\}\{([^{}]*)\}/g, '[$2]($1)');
  out = out.replace(/\\url\{([^{}]*)\}/g, '<$1>');
  out = out.replace(/\\\\(\[[^\]]*\])?/g, '\n');
  out = out.replace(/\\[a-zA-Z]+\*?(\[[^\]]*\])?(\{[^{}]*\})?/g, '');
  out = out.replace(/[{}]/g, '');
  out = out.replace(/~/g, ' ');
  return out.replace(/[ \t]+/g, ' ').trim();
}

function convert(src) {
  const text = stripComments(String(src || ''));
  const lines = text.split('\n');
  const out = [];
  let inVerb = false;
  let inMath = false;
  let listStack = [];

  const push = (s) => { out.push(s); };

  for (let raw of lines) {
    const line = raw.trim();
    if (inVerb) {
      if (/\\end\{verbatim\}/.test(line)) { inVerb = false; push('```'); }
      else push(raw);
      continue;
    }
    if (/\\begin\{verbatim\}/.test(line)) { inVerb = true; push('```'); continue; }
    if (inMath) {
      if (/\\end\{(equation|align|eqnarray)\*?\}/.test(line)) { inMath = false; }
      if (line) push('    ' + line.replace(/\\\\/g, ' ').trim());
      continue;
    }
    if (/\\begin\{(equation|align|eqnarray)\*?\}/.test(line)) { inMath = true; push(''); continue; }
    if (!line) { push(''); continue; }
    if (/^\\(documentclass|usepackage|begin\{document\}|end\{document\}|maketitle|tableofcontents|bibliography|bibliographystyle|pagestyle|thispagestyle|setlength|newcommand|renewcommand|include|input)\b/.test(line)) continue;

    const sec = /^\\(part|chapter|section|subsection|subsubsection)\*?\{(.+?)\}/.exec(line);
    if (sec) {
      const level = { part: 1, chapter: 1, section: 1, subsection: 2, subsubsection: 3 }[sec[1]];
      push('');
      push('#'.repeat(level) + ' ' + inline(sec[2]));
      push('');
      continue;
    }
    if (/^\\title\{(.+?)\}/.test(line)) { push('# ' + inline(line.match(/^\\title\{(.+?)\}/)[1])); continue; }
    if (/^\\author\{(.+?)\}/.test(line)) { push('*' + inline(line.match(/^\\author\{(.+?)\}/)[1]) + '*'); continue; }

    if (/\\begin\{itemize\}/.test(line)) { listStack.push('ul'); push(''); continue; }
    if (/\\begin\{enumerate\}/.test(line)) { listStack.push('ol'); push(''); continue; }
    if (/\\end\{itemize\}|\\end\{enumerate\}/.test(line)) { listStack.pop(); push(''); continue; }
    const item = /^\\item\s*(.*)$/.exec(line);
    if (item) {
      const depth = Math.max(0, listStack.length - 1);
      push('  '.repeat(depth) + (listStack[listStack.length - 1] === 'ol' ? '1. ' : '- ') + inline(item[1]));
      continue;
    }
    if (/\\begin\{quote\}/.test(line) || /\\begin\{quotation\}/.test(line)) { push(''); continue; }
    if (/\\end\{quote\}/.test(line) || /\\end\{quotation\}/.test(line)) { push(''); continue; }
    if (/^>/.test(line)) { push('> ' + inline(line.replace(/^>\s*/, ''))); continue; }

    if (/\\begin\{(tabular|table)\}/.test(line)) { push(''); continue; }
    if (/\\end\{(tabular|table)\}/.test(line)) { push(''); continue; }
    if (/&/.test(line) && /\\\\/.test(line)) {
      const cells = line.replace(/\\\\/g, '').split('&').map((c) => inline(c));
      push('| ' + cells.join(' | ') + ' |');
      continue;
    }
    if (/^\\hline/.test(line)) continue;

    push(inline(line));
  }

  const md = out.join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/\|\s*\|\n(?!\|)/g, '\n');
  return md.trim() + '\n';
}

module.exports = { convert };
