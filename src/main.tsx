import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { FirebaseProvider } from './context/FirebaseProvider';
import { CatalogueProvider } from './context/CatalogueContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { LanguageProvider } from './i18n/LanguageContext';
import './index.css';

// Register Avelon service worker with automatic updates (zero user friction)
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  registerSW({
    immediate: true,
    onRegisterError() {
      // Ignore transient offline or preview-proxy 502 errors during restarts/wake-ups
    },
    onRegisteredSW(_swUrl, registration) {
      if (registration) {
        // Check for updated app builds hourly while open
        window.setInterval(() => {
          if (!navigator.onLine) return;
          try {
            void registration.update().catch(() => undefined);
          } catch {
            // Ignore synchronous update errors from transient proxy hiccups
          }
        }, 60 * 60 * 1000);
      }
    },
  });
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <LanguageProvider>
      <FirebaseProvider>
        <CatalogueProvider>
          <App />
        </CatalogueProvider>
      </FirebaseProvider>
    </LanguageProvider>
  </ErrorBoundary>
);
