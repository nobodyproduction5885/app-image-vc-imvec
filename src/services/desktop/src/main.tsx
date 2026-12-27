import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import '@imagevc/editor-ui/styles.css';
import '@imagevc/editor-ui/merge.css';
import './styles.css';

const root = document.getElementById('root');
if (!root) throw new Error('ImageVC desktop root element is missing.');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
