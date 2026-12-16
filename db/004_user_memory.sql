-- 004_user_memory: ANNA's long-term memory of a user (profile facts + things the user told her).
-- Structured, per-user, editable/deletable -> MSSQL. Conversation logs stay in MongoDB.
-- Every row is something the user stated (profile / typed in the memory screen / said in chat). Never inferred.
IF OBJECT_ID('dbo.UserMemories', 'U') IS NULL
CREATE TABLE dbo.UserMemories (
  id          UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_UserMemories PRIMARY KEY,
  user_id     UNIQUEIDENTIFIER NOT NULL CONSTRAINT FK_UserMemories_user REFERENCES dbo.Users(id) ON DELETE CASCADE,
  fact_key    VARCHAR(32)      NULL,                -- singleton facts (name, city, ...) are replaced, not duplicated
  fact_text   NVARCHAR(400)    NOT NULL,
  text_hash   CHAR(64)         NOT NULL,            -- sha256 of the normalised text: exact-duplicate guard
  category    VARCHAR(16)      NOT NULL CONSTRAINT DF_UserMemories_cat DEFAULT 'other',
  source      VARCHAR(8)       NOT NULL CONSTRAINT CK_UserMemories_source CHECK (source IN ('profile', 'user', 'chat')),
  session_id  UNIQUEIDENTIFIER NULL,                -- chat it was learned in (source = 'chat'); deleting the chat forgets it
  created_at  DATETIME2(3)     NOT NULL CONSTRAINT DF_UserMemories_ca DEFAULT SYSUTCDATETIME(),
  updated_at  DATETIME2(3)     NOT NULL CONSTRAINT DF_UserMemories_ua DEFAULT SYSUTCDATETIME()
);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_UserMemories_hash' AND object_id = OBJECT_ID('dbo.UserMemories'))
CREATE UNIQUE INDEX UX_UserMemories_hash ON dbo.UserMemories (user_id, text_hash);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_UserMemories_key' AND object_id = OBJECT_ID('dbo.UserMemories'))
CREATE UNIQUE INDEX UX_UserMemories_key ON dbo.UserMemories (user_id, fact_key) WHERE fact_key IS NOT NULL;

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_UserMemories_user' AND object_id = OBJECT_ID('dbo.UserMemories'))
CREATE INDEX IX_UserMemories_user ON dbo.UserMemories (user_id, updated_at DESC);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_UserMemories_session' AND object_id = OBJECT_ID('dbo.UserMemories'))
CREATE INDEX IX_UserMemories_session ON dbo.UserMemories (session_id) WHERE session_id IS NOT NULL;

IF OBJECT_ID('dbo.UserMemorySettings', 'U') IS NULL
CREATE TABLE dbo.UserMemorySettings (
  user_id    UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_UserMemorySettings PRIMARY KEY
             CONSTRAINT FK_UserMemorySettings_user REFERENCES dbo.Users(id) ON DELETE CASCADE,
  enabled    BIT              NOT NULL CONSTRAINT DF_UserMemorySettings_en DEFAULT 1,
  updated_at DATETIME2(3)     NOT NULL CONSTRAINT DF_UserMemorySettings_ua DEFAULT SYSUTCDATETIME()
);
