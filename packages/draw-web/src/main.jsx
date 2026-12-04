// Bridge between Talos.app (WKWebView, handler "talos") and Excalidraw.
//   Swift → JS: window.talosLoad(sceneJSONString, theme)
//   JS → Swift: { type: 'ready' } | { type: 'change', scene } | { type: 'preview', png }
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Excalidraw, serializeAsJSON, exportToBlob, restore, languages } from '@excalidraw/excalidraw';
import '@excalidraw/excalidraw/index.css';

// Also works inside an <iframe> (Talos desktop, Tauri): messages go through window.parent.
const post = (msg) => window.webkit?.messageHandlers?.talos ? window.webkit.messageHandlers.talos.postMessage(msg) : window.parent !== window && window.parent.postMessage({ talosDraw: true, ...msg }, '*');

function blobToBase64(blob) {
  return new Promise((resolve) => {
    const r = new FileReader();
    r.onloadend = () => resolve(String(r.result).split(',')[1] ?? '');
    r.readAsDataURL(blob);
  });
}

function App() {
  const apiRef = useRef(null);
  const [initial, setInitial] = useState(null);
  const [theme, setTheme] = useState('light');
  const lastSerialized = useRef('');
  const saveTimer = useRef(null);
  const previewTimer = useRef(null);
  const loaded = useRef(false);

  useEffect(() => {
    window.talosLoad = (json, th) => {
      setTheme(th === 'dark' ? 'dark' : 'light');
      let data = {};
      try { data = json ? JSON.parse(json) : {}; } catch { data = {}; }
      const restored = restore(data, null, null);
      lastSerialized.current = json || '';
      const scene = { elements: restored.elements, appState: { ...restored.appState, collaborators: new Map() }, files: data.files ?? {}, scrollToContent: true };
      if (apiRef.current && loaded.current) {
        apiRef.current.updateScene(scene);
        if (data.files) apiRef.current.addFiles(Object.values(data.files));
      } else {
        setInitial(scene);
      }
      loaded.current = true;
    };
    window.talosTheme = (th) => setTheme(th === 'dark' ? 'dark' : 'light');
    const onMsg = (e) => { const m = e.data; if (!m?.talosDraw) return; if (m.type === 'load') window.talosLoad(m.json, m.theme); if (m.type === 'theme') window.talosTheme(m.theme); };
    window.addEventListener('message', onMsg);
    post({ type: 'ready' });
  }, []);

  const onChange = useCallback((elements, appState, files) => {
    if (!loaded.current) return;
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => {
      const json = serializeAsJSON(elements, appState, files, 'local');
      if (json === lastSerialized.current) return;
      lastSerialized.current = json;
      post({ type: 'change', scene: json });
      clearTimeout(previewTimer.current);
      previewTimer.current = setTimeout(async () => {
        const visible = elements.filter((e) => !e.isDeleted);
        if (!visible.length) return;
        try {
          const blob = await exportToBlob({ elements: visible, appState: { ...appState, exportBackground: true, exportWithDarkMode: false, viewBackgroundColor: '#ffffff' }, files, mimeType: 'image/png', exportPadding: 16 });
          post({ type: 'preview', png: await blobToBase64(blob) });
        } catch (e) { post({ type: 'log', text: String(e) }); }
      }, 1500);
    }, 500);
  }, []);

  if (!initial) return null;
  return (
    <Excalidraw
      excalidrawAPI={(api) => { apiRef.current = api; }}
      initialData={initial}
      onChange={onChange}
      theme={theme}
      langCode={languages.some((l) => l.code === 'pt-BR') ? 'pt-BR' : 'en'}
      UIOptions={{ canvasActions: { loadScene: false, saveToActiveFile: false, export: { saveFileToDisk: true } } }}
    />
  );
}

createRoot(document.getElementById('root')).render(<App />);
