import type { OAuthProviderDescriptor } from '@deai-studio/core';
import type { GatewayConfig } from '../../config.js';
import type { OAuthProviderStrategy } from './types.js';
import { GoogleOAuthProvider } from './providers/google.js';
import { LinuxdoOAuthProvider } from './providers/linuxdo.js';
import { GitHubOAuthProvider } from './providers/github.js';
import { GenericOAuth2Provider } from './providers/generic-oauth2.js';

/**
 * Registry of OAuth2 / OIDC authentication strategies.
 * Routes and UI discover providers exclusively through this registry rather than hardcoding IdPs.
 */
export class OAuthProviderRegistry {
  private readonly strategies = new Map<string, OAuthProviderStrategy>();

  register(strategy: OAuthProviderStrategy): this {
    if (this.strategies.has(strategy.meta.id)) {
      throw new Error(`Duplicate OAuth provider ID: ${strategy.meta.id}`);
    }
    this.strategies.set(strategy.meta.id, strategy);
    return this;
  }

  get(id: string): OAuthProviderStrategy | undefined {
    return this.strategies.get(id);
  }

  getEnabled(id: string): OAuthProviderStrategy | undefined {
    const strategy = this.strategies.get(id);
    return strategy?.isEnabled() ? strategy : undefined;
  }

  listAll(): OAuthProviderStrategy[] {
    return [...this.strategies.values()];
  }

  listEnabled(): OAuthProviderStrategy[] {
    return this.listAll().filter((s) => s.isEnabled());
  }

  listDescriptors(): OAuthProviderDescriptor[] {
    return this.listAll().map((s) => s.toDescriptor());
  }

  hasAnyEnabled(): boolean {
    return this.listEnabled().length > 0;
  }
}

export function createDefaultOAuthRegistry(config: GatewayConfig): OAuthProviderRegistry {
  const registry = new OAuthProviderRegistry();

  // Primary built-in strategies (always visible on login card so availability is explicit)
  registry.register(new GoogleOAuthProvider(config.oauth.google));
  registry.register(new LinuxdoOAuthProvider(config.oauth.linuxdo));

  // Optional built-in GitHub strategy (auto-registered when credentials are provided)
  if (config.oauth.github.clientId && config.oauth.github.clientSecret) {
    registry.register(new GitHubOAuthProvider(config.oauth.github));
  }

  // Config-driven generic OAuth2 / OIDC providers from OAUTH_PROVIDERS_JSON
  for (const custom of config.oauth.customProviders) {
    registry.register(new GenericOAuth2Provider(custom, config.publicBaseUrl));
  }

  return registry;
}
