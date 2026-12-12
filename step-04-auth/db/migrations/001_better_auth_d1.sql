-- Step 04 — Better Auth + organization plugin schema for Cloudflare D1 (SQLite).
-- Apply: wrangler d1 migrations apply learn-mcp-step-04-auth
-- Table/column names follow Better Auth core + organization plugin conventions
-- (user/session/account/verification + organization/member/invitation), so
-- `npx @better-auth/cli generate` output can replace this file 1:1. Auth data
-- ONLY lives in D1; notes live in Workers KV, business data in Neon (step 5+).

CREATE TABLE IF NOT EXISTS "user" (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  emailVerified INTEGER NOT NULL DEFAULT 0,
  image TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS session (
  id TEXT PRIMARY KEY,
  expiresAt TEXT NOT NULL,
  token TEXT NOT NULL UNIQUE,
  ipAddress TEXT,
  userAgent TEXT,
  userId TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  activeOrganizationId TEXT,
  createdAt TEXT NOT NULL,
  updatedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_session_user ON session(userId);

CREATE TABLE IF NOT EXISTS account (
  id TEXT PRIMARY KEY,
  accountId TEXT NOT NULL,
  providerId TEXT NOT NULL,
  userId TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  accessToken TEXT, refreshToken TEXT, idToken TEXT,
  accessTokenExpiresAt TEXT, refreshTokenExpiresAt TEXT,
  scope TEXT, password TEXT,
  createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_account_user ON account(userId);

CREATE TABLE IF NOT EXISTS verification (
  id TEXT PRIMARY KEY,
  identifier TEXT NOT NULL,
  value TEXT NOT NULL,
  expiresAt TEXT NOT NULL,
  createdAt TEXT, updatedAt TEXT
);

-- Organization plugin: companies (tenants) and who belongs with which role.
CREATE TABLE IF NOT EXISTS organization (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  slug TEXT UNIQUE,
  logo TEXT,
  metadata TEXT,
  createdAt TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS member (
  id TEXT PRIMARY KEY,
  organizationId TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  userId TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  role TEXT NOT NULL DEFAULT 'member' CHECK (role IN ('member','admin','owner')),
  createdAt TEXT NOT NULL,
  UNIQUE (organizationId, userId)
);
CREATE INDEX IF NOT EXISTS idx_member_user ON member(userId);
CREATE INDEX IF NOT EXISTS idx_member_org ON member(organizationId);

CREATE TABLE IF NOT EXISTS invitation (
  id TEXT PRIMARY KEY,
  organizationId TEXT NOT NULL REFERENCES organization(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  expiresAt TEXT NOT NULL,
  inviterId TEXT NOT NULL REFERENCES "user"(id),
  createdAt TEXT NOT NULL
);

-- SSO (@better-auth/sso) provider registrations, linked per organization so a
-- company's staff sign in with the company IdP (OIDC/SAML). Table follows the
-- plugin's ssoProvider shape; populated only when a company enables SSO.
CREATE TABLE IF NOT EXISTS ssoProvider (
  id TEXT PRIMARY KEY,
  issuer TEXT NOT NULL,
  domain TEXT NOT NULL,
  oidcConfig TEXT,
  samlConfig TEXT,
  userId TEXT,
  organizationId TEXT REFERENCES organization(id),
  providerId TEXT NOT NULL UNIQUE
);
