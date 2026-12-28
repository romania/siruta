'use strict';

function renderErrorChain(error) {
  const details = [];
  const seen = new Set();
  let current = error;

  while (current != null && !seen.has(current)) {
    if (typeof current !== 'object') {
      details.push(String(current));
      break;
    }
    seen.add(current);

    const code = typeof current.code === 'string' ? current.code : '';
    const message = typeof current.message === 'string' ? current.message : '';
    const detail = code && message ? `${code}: ${message}` : code || message;
    if (detail) details.push(detail);

    current = current.cause;
  }

  return details.length ? details.join('; cauză: ') : 'eroare de rețea fără detalii';
}

const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504]);

async function fetchWithDiagnostics(fetchImpl, url, operation, options = {}) {
  const attempts = options.attempts ?? 3;
  const timeoutMs = options.timeoutMs ?? 30_000;
  const delayMs = options.delayMs ?? 2_000;
  let lastError;

  for (let attempt = 1; attempt <= attempts; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, { signal: controller.signal });
      if (!RETRYABLE_STATUSES.has(response.status) || attempt === attempts) {
        return response;
      }
      lastError = new Error(`HTTP ${response.status}`);
    } catch (cause) {
      lastError = cause;
    } finally {
      clearTimeout(timer);
    }

    if (attempt < attempts) {
      await new Promise(resolve => setTimeout(resolve, delayMs * 2 ** (attempt - 1)));
    }
  }

  throw new Error(
    `${operation} pentru ${url}: ${renderErrorChain(lastError)}`,
    { cause: lastError }
  );
}

module.exports = { fetchWithDiagnostics };
