import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App, bootstrap } from './App';
import './styles/app.css';

const root = createRoot(document.getElementById('root')!);

root.render(
  <StrictMode>
    <App />
  </StrictMode>,
);
document.getElementById('boot')?.remove();
bootstrap().catch((e) => console.error('NextPDF: Start fehlgeschlagen', e));
