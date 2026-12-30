import '@fontsource-variable/jetbrains-mono';
import './styles/tokens.css';
import './app.css';
import { mount } from 'svelte';
import App from './App.svelte';
import { applyLang, i18n } from './lib/i18n';
import { applyTheme, loadTheme } from './lib/theme';

applyTheme(loadTheme());
applyLang(i18n.lang);

mount(App, { target: document.getElementById('app')! });

// Keeps the app shell available offline. Service workers need HTTPS, so plain-HTTP access skips this.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js').catch(() => {});
}
