import type { ProviderProfile } from '../schemas/provider.js';
import { mapHttpError, ProviderError, redactSecret } from './types.js';

/**
 * Shared streaming POST helper used across all LLM wire adapters.
 * Centralizes abort detection, secret-redacted network/CORS errors, HTTP error mapping, and empty-body checks.
 */
export async function openSseStream(params: {
  endpoint: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
  profile: ProviderProfile;
  extraSecrets: readonly string[];
  signal?: AbortSignal;
  networkErrorPrefix: string;
  emptyBodyMessage: string;
}): Promise<ReadableStream<Uint8Array>> {
  const { endpoint, headers, body, profile, extraSecrets, signal, networkErrorPrefix, emptyBodyMessage } =
    params;
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal,
    });
  } catch (err) {
    if (signal?.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
      throw new ProviderError('请求已取消', 'ABORTED');
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new ProviderError(
      `${networkErrorPrefix}：${redactSecret(msg, profile.apiKey, extraSecrets)}`,
      'CORS_OR_NETWORK',
    );
  }
  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw mapHttpError(response.status, errText, profile.apiKey, extraSecrets);
  }
  if (!response.body) {
    throw new ProviderError(emptyBodyMessage, 'INVALID_RESPONSE');
  }
  return response.body;
}
