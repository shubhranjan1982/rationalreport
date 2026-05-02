const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const SKIP_DIRS = new Set(['node_modules', '.git', 'uploads']);
const MAX_FILE_READ = 120_000;
const MAX_PROMPT_CHARS = 95_000;

function getAppRoot() {
  return path.resolve(__dirname, '..');
}

function walkFiles(root, relBase, acc) {
  let entries;
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of entries) {
    const full = path.join(root, ent.name);
    const rel = path.relative(relBase, full);
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue;
      walkFiles(full, relBase, acc);
    } else if (ent.isFile()) {
      acc.push({ full, rel: rel.split(path.sep).join('/') });
    }
  }
}

function collectProjectFiles() {
  const base = getAppRoot();
  const acc = [];
  walkFiles(base, base, acc);
  return acc.sort((a, b) => a.rel.localeCompare(b.rel));
}

function readFileSnippet(rel, full) {
  let st;
  try {
    st = fs.statSync(full);
  } catch {
    return { rel, error: 'not readable' };
  }
  if (st.size > MAX_FILE_READ) {
    return {
      rel,
      truncated: true,
      sizeBytes: st.size,
      head: safeReadHead(full, 4000),
    };
  }
  try {
    const text = fs.readFileSync(full, 'utf8');
    return { rel, text };
  } catch (e) {
    return { rel, error: e.message };
  }
}

function safeReadHead(full, maxLen) {
  const fd = fs.openSync(full, 'r');
  try {
    const buf = Buffer.alloc(Math.min(maxLen, fs.statSync(full).size));
    fs.readSync(fd, buf, 0, buf.length, 0);
    return buf.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

function checkJsSyntax(full, rel) {
  try {
    execFileSync(process.execPath, ['--check', full], {
      encoding: 'utf8',
      maxBuffer: 512 * 1024,
    });
    return null;
  } catch (err) {
    const stderr = (err.stderr && String(err.stderr)) || err.message || 'syntax check failed';
    return { file: rel, message: stderr.trim().slice(0, 2000) };
  }
}

function buildStaticReport() {
  const files = collectProjectFiles();
  const syntaxIssues = [];
  const snippets = [];
  let charBudget = MAX_PROMPT_CHARS;

  for (const { full, rel } of files) {
    if (rel.endsWith('.js')) {
      const syn = checkJsSyntax(full, rel);
      if (syn) syntaxIssues.push(syn);
    }
  }

  const textExtensions = new Set(['.js', '.html', '.css', '.sql', '.json']);
  for (const { full, rel } of files) {
    const ext = path.extname(rel).toLowerCase();
    if (!textExtensions.has(ext)) continue;
    if (rel === 'package-lock.json') continue;

    const piece = readFileSnippet(rel, full);
    if (piece.error) continue;

    let chunk;
    if (piece.truncated) {
      chunk = `\n--- FILE: ${piece.rel} (truncated, ${piece.sizeBytes} bytes)\n${piece.head}\n...(file too large; only start shown)\n`;
    } else {
      chunk = `\n--- FILE: ${piece.rel}\n${piece.text}\n`;
    }

    if (chunk.length > charBudget) {
      if (charBudget < 500) break;
      chunk = chunk.slice(0, charBudget) + '\n...(truncated for scan budget)\n';
    }
    charBudget -= chunk.length;
    snippets.push(chunk);
    if (charBudget <= 0) break;
  }

  return {
    scannedFileCount: files.length,
    syntaxIssues,
    codebaseText: snippets.join(''),
  };
}

function buildScanPrompt(staticReport) {
  const synJson = JSON.stringify(staticReport.syntaxIssues, null, 2);
  return `You are an automated code review agent for "TradeBot Pro", a Node.js + Express + MySQL web application (SEBI RA platform).

Your job:
1. Use the Node.js syntax check results below (authoritative for parse errors).
2. Review the source excerpts for logic bugs, security issues (injection, secrets, auth), error handling gaps, and inconsistent API usage.
3. Note frontend JS issues if visible in the excerpts.

Respond with ONLY valid JSON (no markdown fences) in this exact shape:
{
  "summary": "one short paragraph",
  "syntaxErrors": [ { "file": "path", "message": "text", "note": "optional" } ],
  "errors": [ { "file": "path", "line": null, "severity": "high|medium|low", "category": "security|bug|config", "message": "clear description" } ],
  "warnings": [ { "file": "path", "message": "..." } ],
  "suggestions": [ { "message": "..." } ]
}

Rules:
- Copy Node syntax issues from the given list into syntaxErrors (same files/messages); you may add a short "note" if helpful.
- If excerpts are truncated, only flag issues you can justify from visible code; say when uncertain in warnings.
- Do not invent line numbers unless you see them in excerpts; use null for line when unknown.

NODE SYNTAX CHECK RESULTS (empty array means no parse errors reported):
${synJson}

SOURCE EXCERPTS (may be truncated by size limits):
${staticReport.codebaseText}`;
}

/**
 * @param {(settings: object, prompt: string) => Promise<{ text?: string, error?: string }>} callAI
 * @param {object} settings row from analyst_settings (needs ai_api_key, ai_provider)
 */
async function runCodeScan(callAI, settings) {
  const staticReport = buildStaticReport();
  const prompt = buildScanPrompt(staticReport);
  const aiResult = await callAI(settings, prompt, []);

  if (aiResult.error) {
    return {
      ok: false,
      error: aiResult.error,
      scannedFileCount: staticReport.scannedFileCount,
      syntaxIssues: staticReport.syntaxIssues,
    };
  }

  let parsed = null;
  const raw = (aiResult.text || '').replace(/```json\s*/g, '').replace(/```\s*/g, '').trim();
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      ok: true,
      parseFailed: true,
      scannedFileCount: staticReport.scannedFileCount,
      syntaxIssues: staticReport.syntaxIssues,
      rawAiResponse: aiResult.text,
    };
  }

  return {
    ok: true,
    scannedFileCount: staticReport.scannedFileCount,
    syntaxIssues: staticReport.syntaxIssues,
    report: parsed,
  };
}

module.exports = {
  runCodeScan,
  buildStaticReport,
  getAppRoot,
};
