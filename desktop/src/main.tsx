import React from 'react';
import { createRoot } from 'react-dom/client';
import { installWebBridgeIfNeeded } from './platform/webBridge';
import { App } from './App';
import './styles.css';

installWebBridgeIfNeeded();

const rootEl = document.getElementById('root');
if (rootEl) {
  createRoot(rootEl).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}
