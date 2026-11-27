import { describe, expect, it, vi } from 'vitest';
import { BaseOAuth2Provider, type BaseOAuth2Config } from './base-oauth2.js';

class TestOAuthProvider extends BaseOAuth2Provider {
  readonly meta = { id: 'test', label: 'Test', buttonLabel: 'Test', icon: 'oidc' };

  constructor(overrides: Partial<BaseOAuth2Config> = {}) {
    super({
      clientId: 'client:id +',
      clientSecret: 'secret:% 密',
      redirectUri: 'https://studio.example/api/auth/callback/test',
      authorizeUrl: 'https://identity.example/authorize',
      tokenUrl: 'https://identity.example/token',
      userInfoUrl: 'https://identity.example/userinfo',
      scopes: [],
      pkce: false,
      tokenAuthMethod: 'client_secret_basic',
      ...overrides,
    });
  }

  protected mapUserProfile() {
    return { id: 'test:writer', provider: 'test', name: 'Writer' };
  }
}

describe('OAuth upstream requests', () => {
  it.each(['client_secret_basic', 'both'] as const)(
    'form encodes special characters before %s authentication',
    async (tokenAuthMethod) => {
      const requests: RequestInit[] = [];
      const fetchImpl = vi.fn<typeof fetch>((_url, init) => {
        requests.push(init!);
        return Promise.resolve(
          requests.length === 1
            ? Response.json({ access_token: 'access-token' })
            : Response.json({ sub: 'writer' }),
        );
      });
      await new TestOAuthProvider({ tokenAuthMethod }).exchangeCode({ code: 'code', fetchImpl });
      const headers = new Headers(requests[0]!.headers);
      const encoded = headers.get('authorization')!.slice('Basic '.length);
      expect(Buffer.from(encoded, 'base64').toString()).toBe(
        'client%3Aid+%2B:secret%3A%25+%E5%AF%86',
      );
      const requestBody = requests[0]!.body;
      expect(typeof requestBody).toBe('string');
      const body = new URLSearchParams(requestBody as string);
      if (tokenAuthMethod === 'both') {
        expect(body.get('client_id')).toBe('client:id +');
        expect(body.get('client_secret')).toBe('secret:% 密');
      } else {
        expect(body.has('client_secret')).toBe(false);
      }
    },
  );

  it.each(['token', 'userinfo'] as const)(
    'cancels an unread failed %s response body',
    async (endpoint) => {
      const cancel = vi.fn();
      const errorResponse = new Response(new ReadableStream({ cancel }), { status: 503 });
      const fetchImpl = vi.fn<typeof fetch>((url) => {
        const requestUrl = url instanceof Request ? url.url : url.toString();
        if (requestUrl.endsWith(`/${endpoint}`)) return Promise.resolve(errorResponse);
        return Promise.resolve(Response.json({ access_token: 'access-token' }));
      });
      await expect(
        new TestOAuthProvider().exchangeCode({ code: 'code', fetchImpl }),
      ).rejects.toMatchObject({
        code: endpoint === 'token' ? 'OAUTH_TOKEN_FAILED' : 'OAUTH_USERINFO_FAILED',
      });
      expect(cancel).toHaveBeenCalledOnce();
      expect(errorResponse.bodyUsed).toBe(true);
    },
  );

  it('retains the OAuth failure when cancelling the failed response also fails', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(
        new Response(
          new ReadableStream({ cancel: () => Promise.reject(new Error('cancel failed')) }),
          {
            status: 503,
          },
        ),
      ),
    );
    await expect(
      new TestOAuthProvider().exchangeCode({ code: 'code', fetchImpl }),
    ).rejects.toMatchObject({
      code: 'OAUTH_TOKEN_FAILED',
    });
  });
});
