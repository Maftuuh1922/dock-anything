/*
 * DockAnything — session / project bindings + undo-redo history.
 *
 * A project file (<name>.dock.json) binds one .docx to a snapshot history
 * stored in <name>.dock/history/ (snapshots are byte copies of the .docx
 * taken BEFORE each mutation, named 0001.docx, 0002.docx, ...).
 *
 *   project JSON: { version, docx, createdAt, updatedAt, seq, history, redo }
 *     history: snapshot filenames, oldest first (undo pops from the end)
 *     redo:    snapshot filenames holding states undone by `undo`
 *
 * History is capped at 50 levels; the oldest snapshot file is deleted when
 * the cap is exceeded. A new snapshot clears the redo stack (and its files).
 * Project JSON is written atomically (tmp file + rename).
 *
 * All functions take the project file path (absolute or relative to cwd).
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MAX_LEVELS = 50;

function historyDirFor(projectPath) {
  // foo.dock.json -> foo.dock/history
  return path.join(projectPath.replace(/\.json$/i, ''), 'history');
}

function writeAtomic(file, text) {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function saveProject(projectPath, project) {
  project.updatedAt = new Date().toISOString();
  writeAtomic(projectPath, JSON.stringify(project, null, 2) + '\n');
}

function loadProject(projectPath) {
  const abs = path.resolve(projectPath);
  if (!fs.existsSync(abs)) throw new Error(`project not found: ${projectPath}`);
  let project;
  try {
    project = JSON.parse(fs.readFileSync(abs, 'utf8'));
  } catch (e) {
    throw new Error(`project is not valid JSON: ${projectPath} (${e.message})`);
  }
  if (!project || typeof project !== 'object' || !project.docx) {
    throw new Error(`project is missing its docx binding: ${projectPath}`);
  }
  project.docx = path.resolve(path.dirname(abs), project.docx);
  project._path = abs;
  return project;
}

function createProject(docxPath, projectPath) {
  const docxAbs = path.resolve(docxPath);
  if (!fs.existsSync(docxAbs)) throw new Error(`docx not found: ${docxPath}`);
  const projAbs = path.resolve(projectPath ||
    docxAbs.replace(/\.docx$/i, '') + '.dock.json');
  fs.mkdirSync(path.dirname(projAbs), { recursive: true });
  fs.mkdirSync(historyDirFor(projAbs), { recursive: true });
  const project = {
    version: 1,
    docx: path.relative(path.dirname(projAbs), docxAbs) || path.basename(docxAbs),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    seq: 0,
    history: [],
    redo: [],
  };
  saveProject(projAbs, project);
  return loadProject(projAbs);
}

/** Snapshot the CURRENT docx bytes before a mutation. Clears the redo stack. */
function snapshot(projectPath) {
  const project = loadProject(projectPath);
  const dir = historyDirFor(project._path);
  fs.mkdirSync(dir, { recursive: true });
  // A new mutation invalidates redo: drop its files.
  for (const f of project.redo || []) {
    try { fs.unlinkSync(path.join(dir, f)); } catch (e) { /* already gone */ }
  }
  project.redo = [];
  const bytes = fs.readFileSync(project.docx);
  project.seq = (project.seq || 0) + 1;
  const name = String(project.seq).padStart(4, '0') + '.docx';
  fs.writeFileSync(path.join(dir, name), bytes);
  project.history.push(name);
  while (project.history.length > MAX_LEVELS) {
    const old = project.history.shift();
    try { fs.unlinkSync(path.join(dir, old)); } catch (e) { /* already gone */ }
  }
  saveProject(project._path, project);
  return { snapshot: name, levels: project.history.length };
}

function undo(projectPath) {
  const project = loadProject(projectPath);
  if (!project.history.length) throw new Error('nothing to undo: history is empty');
  const dir = historyDirFor(project._path);
  const name = project.history.pop();
  const snapPath = path.join(dir, name);
  if (!fs.existsSync(snapPath)) throw new Error(`snapshot missing on disk: ${name}`);
  // Park the current state on the redo stack before restoring.
  const current = fs.readFileSync(project.docx);
  project.seq = (project.seq || 0) + 1;
  const redoName = 'redo-' + String(project.seq).padStart(4, '0') + '.docx';
  fs.writeFileSync(path.join(dir, redoName), current);
  project.redo.push(redoName);
  fs.writeFileSync(project.docx, fs.readFileSync(snapPath));
  saveProject(project._path, project);
  return { restored: name, levels: project.history.length, redoLevels: project.redo.length };
}

function redo(projectPath) {
  const project = loadProject(projectPath);
  if (!project.redo || !project.redo.length) throw new Error('nothing to redo: redo stack is empty');
  const dir = historyDirFor(project._path);
  const name = project.redo.pop();
  const redoPath = path.join(dir, name);
  if (!fs.existsSync(redoPath)) throw new Error(`redo snapshot missing on disk: ${name}`);
  // Park the current state back on the history stack before restoring.
  const current = fs.readFileSync(project.docx);
  project.seq = (project.seq || 0) + 1;
  const histName = String(project.seq).padStart(4, '0') + '.docx';
  fs.writeFileSync(path.join(dir, histName), current);
  project.history.push(histName);
  while (project.history.length > MAX_LEVELS) {
    const old = project.history.shift();
    try { fs.unlinkSync(path.join(dir, old)); } catch (e) { /* already gone */ }
  }
  fs.writeFileSync(project.docx, fs.readFileSync(redoPath));
  try { fs.unlinkSync(redoPath); } catch (e) { /* already gone */ }
  saveProject(project._path, project);
  return { restored: name, levels: project.history.length, redoLevels: project.redo.length };
}

function statEntry(dir, name, index) {
  let bytes = null;
  let mtime = null;
  try {
    const st = fs.statSync(path.join(dir, name));
    bytes = st.size;
    mtime = st.mtime.toISOString();
  } catch (e) { /* file gone */ }
  return { index, file: name, bytes, mtime };
}

function history(projectPath) {
  const project = loadProject(projectPath);
  const dir = historyDirFor(project._path);
  return {
    project: project._path,
    docx: project.docx,
    entries: (project.history || []).map((name, i) => statEntry(dir, name, i)),
    redo: (project.redo || []).map((name, i) => statEntry(dir, name, i)),
  };
}

function status(projectPath) {
  const project = loadProject(projectPath);
  const exists = fs.existsSync(project.docx);
  const bytes = exists ? fs.statSync(project.docx).size : null;
  return {
    project: project._path,
    docx: project.docx,
    exists,
    bytes,
    history: (project.history || []).length,
    redo: (project.redo || []).length,
    latest: (project.history || []).slice(-1)[0] || null,
    updatedAt: project.updatedAt || null,
  };
}

module.exports = {
  MAX_LEVELS,
  historyDirFor,
  createProject,
  loadProject,
  snapshot,
  undo,
  redo,
  history,
  status,
};
