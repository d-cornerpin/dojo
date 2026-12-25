// The dashboard's own stylesheet, put into the page so a test can ask what a person would see.

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export function loadStyles(): void {
  const style = document.createElement('style');
  style.textContent = readFileSync(resolve(__dirname, '../../index.css'), 'utf8');
  document.head.appendChild(style);
}
