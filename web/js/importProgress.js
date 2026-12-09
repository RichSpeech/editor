// Shared by file reads, remote downloads, decoding, parsing, and persistence.
export function readFile(file, mode = 'text', onProgress = () => {}) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onprogress = (event) => onProgress({ loaded: event.loaded, total: event.lengthComputable ? event.total : null });
    reader.onerror = () => reject(reader.error || new Error('Could not read this file.'));
    reader.onabort = () => reject(new Error('File reading was cancelled.'));
    reader.onload = () => {
      onProgress({ loaded: file.size, total: file.size });
      resolve(reader.result);
    };
    if (mode === 'arrayBuffer') reader.readAsArrayBuffer(file);
    else reader.readAsText(file);
  });
}

const bytes = (n) => n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / (1024 * 1024)).toFixed(1)} MB`;
let busy = false;
export function updateImportProgress(label, transfer) {
  document.getElementById('import-progress-label').textContent = label;
  const bar = document.getElementById('import-progress-bar');
  const detail = document.getElementById('import-progress-detail');
  if (transfer?.total > 0) {
    const percent = Math.min(100, Math.floor(transfer.loaded / transfer.total * 100));
    bar.value = percent;
    detail.textContent = `${percent}% · ${bytes(transfer.loaded)} of ${bytes(transfer.total)}`;
  } else {
    bar.removeAttribute('value');
    detail.textContent = transfer ? `${bytes(transfer.loaded)} received` : 'Please wait…';
  }
}

// Let the browser paint each stage before CPU-heavy parsing or rendering starts.
export const importStage = async (label) => {
  updateImportProgress(label);
  await new Promise((resolve) => setTimeout(resolve, 0));
};

export async function runImport(label, task, onError) {
  if (busy) return;
  busy = true;
  const panel = document.getElementById('import-progress');
  const surfaces = [...document.querySelectorAll('body > main, body > header')];
  const focused = document.activeElement;
  const previousInert = surfaces.map((surface) => surface.inert);
  panel.hidden = false;
  surfaces.forEach((surface) => { surface.inert = true; });
  panel.focus();
  try {
    await importStage(label);
    await task();
  } catch (err) {
    const phase = document.getElementById('import-progress-label').textContent;
    const failure = new Error(`${phase.replace(/[…\s]+$/, '')}: ${err.message || 'Import failed.'}`, { cause: err });
    onError(failure);
  } finally {
    panel.hidden = true;
    surfaces.forEach((surface, i) => { surface.inert = previousInert[i]; });
    if (focused?.isConnected && focused.getClientRects().length) focused.focus();
    busy = false;
  }
}
