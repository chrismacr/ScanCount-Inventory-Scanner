import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

createRoot(document.getElementById('root')!).render(<App />);

// Register Service Worker for PWA and offline access
if ('serviceWorker' in navigator && process.env.NODE_ENV === 'production') {
  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js')
      .then((registration) => {
        registration.update().catch(() => {});
        console.log('ScanCount ServiceWorker registered successfully:', registration.scope);
      })
      .catch((error) => {
        console.warn('ScanCount ServiceWorker registration failed:', error);
      });
  });
}
