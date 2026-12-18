// @swal/agent-kit/auth — Portable types for optional auth, OAuth 2.1 PKCE, connections & E2EE boundary

export type SyncPrivacyMode = 'strict-e2ee' | 'scoped-mcp-cloud';

export interface McpGrant {
  id: string;
  userId: string;
  clientId: string;
  clientName: string;
  scopes: string[];
  allowDirectWrite: boolean;
  privacyMode: SyncPrivacyMode;
  createdAt: string;
  revokedAt?: string | null;
}

export interface McpConnection {
  id: string;
  grantId: string;
  userId: string;
  clientId: string;
  clientName: string;
  deviceLabel: string;
  tokenHash: string;
  scopes: string[];
  allowDirectWrite: boolean;
  createdAt: string;
  expiresAt: string;
  lastUsedAt?: string | null;
  revokedAt?: string | null;
}

export interface PublicMcpConnection {
  id: string;
  grantId: string;
  clientName: string;
  deviceLabel: string;
  scopes: string[];
  allowDirectWrite: boolean;
  createdAt: string;
  expiresAt: string;
  lastUsedAt?: string | null;
  revokedAt?: string | null;
}

export interface OAuthAuthCode {
  codeHash: string;
  userId: string;
  clientId: string;
  clientName: string;
  redirectUri: string;
  scopes: string[];
  allowDirectWrite: boolean;
  codeChallenge: string;
  codeChallengeMethod: 'S256';
  expiresAt: number;
  usedAt?: number | null;
}

export interface LocalMcpClientConfig {
  accountMode: 'local-only' | 'swal-account';
  userHandle?: string;
  mcpEndpointUrl: string;
  privacyMode: SyncPrivacyMode;
  masterEnabled: boolean;
  connections: PublicMcpConnection[];
}

export const DEFAULT_LOCAL_MCP_CONFIG: LocalMcpClientConfig = {
  accountMode: 'local-only',
  mcpEndpointUrl: '',
  privacyMode: 'strict-e2ee',
  masterEnabled: false,
  connections: [],
};
