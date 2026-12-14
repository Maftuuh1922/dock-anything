/*
 * DockAnything React 18/19 & Next.js Wrapper — Zero Dependencies.
 * Works directly with the zero-server standalone bundle OR iframe embed mode.
 */
'use strict';

function loadReact() {
  try { return require('react'); } catch { return (typeof globalThis !== 'undefined' && globalThis.React) || null; }
}

function DockEditor(props) {
  const React = loadReact();
  if (!React) throw new Error('dock-anything/react requires React to be installed in your app');
  const {
    src,
    document: docInput,
    theme = 'modern',
    mode = 'editing',
    locale = 'en',
    author = 'User',
    fileName = 'document.docx',
    standalone = true,
    className = '',
    style,
    onReady,
    onChange,
    onSave,
    onModeChange,
  } = props || {};

  const hostRef = React.useRef(null);
  const editorRef = React.useRef(null);

  React.useEffect(() => {
    const el = hostRef.current;
    if (!el || typeof window === 'undefined') return undefined;
    if (!window.DockAnythingEditor) {
      console.warn('DockAnythingEditor global not loaded — include dock-anything/standalone script first.');
      return undefined;
    }
    const inst = window.DockAnythingEditor.mount(el, {
      src: src || null,
      document: docInput || null,
      theme,
      documentMode: mode,
      locale,
      userName: author,
      fileName,
    });
    editorRef.current = inst;
    if (onReady) onReady(inst);

    const hChange = (e) => onChange && onChange(e.detail, inst);
    const hSave = (e) => onSave && onSave(e.detail, inst);
    const hMode = (e) => onModeChange && onModeChange(e.detail, inst);
    el.addEventListener('dock:change', hChange);
    el.addEventListener('dock:saved', hSave);
    el.addEventListener('dock:mode', hMode);

    return () => {
      el.removeEventListener('dock:change', hChange);
      el.removeEventListener('dock:saved', hSave);
      el.removeEventListener('dock:mode', hMode);
      if (inst && inst.destroy) inst.destroy();
      editorRef.current = null;
    };
  }, [src, standalone]);

  React.useEffect(() => {
    if (editorRef.current && editorRef.current.setTheme) editorRef.current.setTheme(theme);
  }, [theme]);

  React.useEffect(() => {
    if (editorRef.current && editorRef.current.setMode) editorRef.current.setMode(mode);
  }, [mode]);

  return React.createElement('div', {
    ref: hostRef,
    className: ('dock-react-host ' + className).trim(),
    style: Object.assign({ width: '100%', height: '100%', minHeight: '540px' }, style || {}),
  });
}

function useDockEditor() {
  const React = loadReact();
  if (!React) throw new Error('dock-anything/react requires React');
  const [editor, setEditor] = React.useState(null);
  return {
    editor,
    doc: editor ? editor.doc : null,
    onReady: React.useCallback((inst) => setEditor(inst), []),
    exportDocx: () => (editor ? editor.export({ format: 'docx' }) : null),
    exportMarkdown: () => (editor ? editor.export({ format: 'markdown' }) : ''),
    setMode: (m) => editor && editor.setMode(m),
    setTheme: (t) => editor && editor.setTheme(t),
  };
}

module.exports = { DockEditor, useDockEditor, default: DockEditor };
