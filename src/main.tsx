import './lib/polyfills';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { applyPrefs, networkIsConstrained, readPrefs } from './features/preferences/PreferencesProvider';
import { initInstallCapture } from './lib/install';
import './styles/index.css';

initInstallCapture();

// Apply theme before first paint to avoid a light/dark flash.
const prefs = readPrefs();
applyPrefs(prefs, prefs.lowData === 'on' || (prefs.lowData === 'auto' && networkIsConstrained()));

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
// Tells the boot watchdog (public/boot-check.js) that the app started.
(window as unknown as { __pjeBooted?: boolean }).__pjeBooted = true;
