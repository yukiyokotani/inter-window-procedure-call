import { StrictMode, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';

import './globals.css';

/** Renders a page component into the `#root` element of its HTML entry. */
export function mount(page: ReactNode) {
  const container = document.getElementById('root');
  if (!container) throw new Error('Missing #root element');
  createRoot(container).render(<StrictMode>{page}</StrictMode>);
}
