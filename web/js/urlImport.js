// Try browser downloads first, then use the same-origin Node.js endpoint for CORS-blocked hosts.
export function resolveFileUrl(value) {
  let url;
  try { url = new URL(value.trim()); } catch { throw new Error("Enter a valid HTTP or HTTPS file link."); }
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
    throw new Error("Enter an HTTP or HTTPS file link without embedded credentials.");
  }
  if (url.hostname === "drive.google.com" || url.hostname === "www.drive.google.com") {
    const id = url.pathname.match(/^\/file\/d\/([\w-]+)/)?.[1] || url.searchParams.get("id");
    if (!id || !/^[\w-]+$/.test(id)) throw new Error("Use a Google Drive file sharing link, not a folder link.");
    const direct = new URL("https://drive.google.com/uc");
    direct.searchParams.set("export", "download");
    direct.searchParams.set("id", id);
    const resourceKey = url.searchParams.get("resourcekey");
    if (resourceKey) direct.searchParams.set("resourcekey", resourceKey);
    url = direct;
  }
  return url;
}

function fileName(response, url, kind) {
  const disposition = response.headers.get("content-disposition") || "";
  const encoded = disposition.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  const plain = disposition.match(/filename="([^"]+)"|filename=([^;]+)/i);
  let name = encoded || plain?.[1] || plain?.[2] || url.pathname.split("/").pop();
  try { name = decodeURIComponent(name || ""); } catch {}
  name = name?.split(/[\\/]/).pop().trim();
  if (!name || ["uc", "download", "view"].includes(name)) name = kind === "audio" ? "linked-audio" : "linked-transcript.srt";
  return name;
}

// Read server progress and file bytes together, including transfers with no known size.
export async function readLinkedDownload(response, onProgress) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks = [];
  let pending = "", metadata = null, loaded = 0, complete = false;
  function consume(line) {
    const event = JSON.parse(line);
    if (event.type === "error") throw new Error(event.error);
    if (event.type === "metadata") {
      metadata = event;
      onProgress({ loaded: 0, total: metadata.total });
    } else if (event.type === "chunk") {
      if (!metadata || complete) throw new Error("Invalid download stream.");
      const bytes = Uint8Array.from(atob(event.data), (c) => c.charCodeAt(0));
      chunks.push(bytes);
      loaded += bytes.length;
      onProgress({ loaded, total: metadata.total });
    } else if (event.type === "done") complete = true;
  }
  try {
    while (true) {
      const { done, value } = await reader.read();
      pending += decoder.decode(value, { stream: !done });
      let newline;
      while ((newline = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, newline);
        pending = pending.slice(newline + 1);
        if (line) consume(line);
      }
      if (done) break;
    }
    if (pending.trim()) consume(pending);
    if (!complete || !metadata || (metadata.total != null && loaded !== metadata.total)) {
      throw new Error("The download was interrupted. Please try again.");
    }
    return { blob: new Blob(chunks, { type: metadata.contentType }), metadata };
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export async function readDirectDownload(response, onProgress) {
  const reader = response.body.getReader();
  const totalHeader = response.headers.get("content-length");
  const total = totalHeader == null ? null : Number(totalHeader);
  const chunks = [];
  let loaded = 0;
  onProgress({ loaded, total });
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      loaded += value.length;
      if (loaded > 512 * 1024 * 1024) throw new Error("The file exceeds the 512 MB import limit.");
      chunks.push(value);
      onProgress({ loaded, total });
    }
    return new Blob(chunks, { type: response.headers.get("content-type") || "" });
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

// A browser can stall on a cross-origin request without promptly reporting CORS.
// Give that attempt a short budget, then continue through our Node.js endpoint.
export async function fetchDirectFile(url, fetcher, parentSignal, budgetMs = 5000) {
  const controller = new AbortController();
  let expired = false;
  const abort = () => controller.abort(parentSignal.reason);
  parentSignal.addEventListener("abort", abort, { once: true });
  if (parentSignal.aborted) abort();
  const timer = setTimeout(() => { expired = true; controller.abort(); }, budgetMs);
  try {
    return await fetcher(url, { credentials: "omit", signal: controller.signal });
  } catch (error) {
    if (parentSignal.aborted) throw error;
    if (expired || error instanceof TypeError) return null;
    throw error;
  } finally {
    clearTimeout(timer);
    // Keep parent cancellation connected while the response body is being read.
  }
}

export async function fetchLinkedFile(value, kind, fetcher = fetch, onProgress = () => {}) {
  const url = resolveFileUrl(value);
  let response;
  let blob;
  const controller = new AbortController();
  let idleTimeout;
  const refreshTimeout = () => {
    clearTimeout(idleTimeout);
    idleTimeout = setTimeout(() => controller.abort(), 120000);
  };
  const progress = (transfer) => { refreshTimeout(); onProgress(transfer); };
  refreshTimeout();
  const timeout = setTimeout(() => controller.abort(), 600000);
  try {
    response = await fetchDirectFile(url.href, fetcher, controller.signal);
    if (!response || !response.ok) response = await fetcher(`/api/import?url=${encodeURIComponent(url.href)}&progress=1`, {
      credentials: "omit", signal: controller.signal, headers: { "X-Rich-Speech-Import": "1" },
    });
    if (!response.ok && response.headers.get("content-type")?.includes("application/json")) {
      const details = await response.json();
      throw new Error(details.error || "Could not download this file.");
    }
    if (!response.ok) throw new Error(`The file server returned HTTP ${response.status}. Check that the file is shared publicly.`);
    if (response.headers.get("content-type")?.includes("application/x-ndjson")) {
      const download = await readLinkedDownload(response, progress);
      blob = download.blob;
      response = new Response(null, { headers: {
        "content-type": download.metadata.contentType,
        "content-disposition": download.metadata.disposition,
      } });
    }
    const type = response.headers.get("content-type") || "";
    if (/text\/html|application\/xhtml\+xml/i.test(type)) {
      throw new Error("This link returned a web page instead of a file. Set Drive sharing to Anyone with the link and use a file download link. If running a static server, restart with npm start.");
    }
    blob ||= await readDirectDownload(response, progress);
    if (!blob.size) throw new Error("The linked file is empty.");
    // Some hosts label their sign-in or download confirmation pages as binary.
    const prefix = await blob.slice(0, 512).text();
    if (/^\s*(?:<!doctype\s+html|<html\b)/i.test(prefix)) throw new Error("This link returned a sign-in or download page. Download the file and import it locally instead.");
    if (kind === "audio" && /^(?:text\/|application\/(?:json|xml))/i.test(type)) throw new Error("This link does not contain an audio file.");
  } catch (err) {
    if (err.name === "AbortError") throw new Error("The download timed out. Try again or download the file and import it locally.");
    if (err instanceof TypeError) throw new Error("Could not download this link. Check your connection and sharing permissions. Start the app with npm start to enable link imports.");
    throw err;
  } finally {
    clearTimeout(timeout);
    clearTimeout(idleTimeout);
    controller.abort();
  }
  return new File([blob], fileName(response, url, kind), { type: blob.type });
}
