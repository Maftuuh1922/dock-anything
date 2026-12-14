<script>
  import { onMount, onDestroy, createEventDispatcher } from 'svelte';

  export let src = null;
  export let theme = 'modern';
  export let mode = 'editing';
  export let locale = 'en';
  export let author = 'User';
  export let fileName = 'document.docx';
  export let height = '640px';
  export let editor = null;

  let host;
  const dispatch = createEventDispatcher();

  onMount(() => {
    if (!host || typeof window === 'undefined' || !window.DockAnythingEditor) return;
    editor = window.DockAnythingEditor.mount(host, {
      src, theme, documentMode: mode, locale, userName: author, fileName,
    });
    host.addEventListener('dock:change', (e) => dispatch('change', e.detail));
    host.addEventListener('dock:saved', (e) => dispatch('save', e.detail));
    host.addEventListener('dock:mode', (e) => dispatch('mode', e.detail));
    dispatch('ready', editor);
  });

  $: if (editor && editor.setTheme) editor.setTheme(theme);
  $: if (editor && editor.setMode) editor.setMode(mode);

  onDestroy(() => {
    if (editor && editor.destroy) editor.destroy();
    editor = null;
  });
</script>

<div bind:this={host} style="width: 100%; height: {height};"></div>
