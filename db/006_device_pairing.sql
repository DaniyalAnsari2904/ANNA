-- One outstanding code per mobile login. Revoking that login invalidates its code.
IF COL_LENGTH('dbo.RefreshTokens', 'pair_hash') IS NULL
  ALTER TABLE dbo.RefreshTokens ADD pair_hash CHAR(64) NULL;
IF COL_LENGTH('dbo.RefreshTokens', 'pair_expires_at') IS NULL
  ALTER TABLE dbo.RefreshTokens ADD pair_expires_at DATETIME2(3) NULL;
IF COL_LENGTH('dbo.RefreshTokens', 'device_id') IS NULL
  ALTER TABLE dbo.RefreshTokens ADD device_id UNIQUEIDENTIFIER NULL;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_refresh_pair' AND object_id = OBJECT_ID('dbo.RefreshTokens'))
  EXEC(N'CREATE UNIQUE INDEX UX_refresh_pair ON dbo.RefreshTokens(pair_hash) WHERE pair_hash IS NOT NULL');
