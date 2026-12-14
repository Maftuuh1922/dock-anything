/*
 * DockAnything Vue 3 Wrapper — Zero Dependencies.
 */
'use strict';

function createDockEditor(vue) {
  const V = vue || (typeof globalThis !== 'undefined' && globalThis.Vue);
  if (!V || !V.defineComponent) throw new Error('dock-anything/vue requires Vue 3');
  return V.defineComponent({
    name: 'DockEditor',
    props: {
      src: { type: String, default: null },
      theme: { type: String, default: 'modern' },
      mode: { type: String, default: 'editing' },
      locale: { type: String, default: 'en' },
      author: { type: String, default: 'User' },
      fileName: { type: String, default: 'document.docx' },
      height: { type: String, default: '640px' },
    },
    emits: ['ready', 'change', 'save', 'mode'],
    setup(props, { emit, expose }) {
      const host = V.ref(null);
      let editor = null;

      V.onMounted(() => {
        if (!host.value || typeof window === 'undefined' || !window.DockAnythingEditor) return;
        editor = window.DockAnythingEditor.mount(host.value, {
          src: props.src,
          theme: props.theme,
          documentMode: props.mode,
          locale: props.locale,
          userName: props.author,
          fileName: props.fileName,
        });
        host.value.addEventListener('dock:change', (e) => emit('change', e.detail));
        host.value.addEventListener('dock:saved', (e) => emit('save', e.detail));
        host.value.addEventListener('dock:mode', (e) => emit('mode', e.detail));
        emit('ready', editor);
      });

      V.watch(() => props.theme, (t) => editor && editor.setTheme && editor.setTheme(t));
      V.watch(() => props.mode, (m) => editor && editor.setMode && editor.setMode(m));
      V.onBeforeUnmount(() => { if (editor && editor.destroy) editor.destroy(); editor = null; });
      expose({ getEditor: () => editor });

      return () => V.h('div', { ref: host, style: { width: '100%', height: props.height } });
    },
  });
}

module.exports = { createDockEditor };
