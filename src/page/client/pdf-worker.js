import { isHarmlessPdfWarning } from './pdf-warnings.js';

// PDF.js reports some dropped content as warnings instead of rejecting the render.
console.warn = (...args) => {
  if (!isHarmlessPdfWarning(...args)) self.postMessage({ incompleteDocument: true });
};
console.error = () => self.postMessage({ incompleteDocument: true });
import './pdf/pdf.worker.mjs';
