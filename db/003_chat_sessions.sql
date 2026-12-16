-- 003_chat_sessions: one row per chat (sidebar list). Messages live in MongoDB, keyed by sessionId.
-- Idempotent: safe whether or not the earlier 001_chat_sessions.sql was already applied.
IF OBJECT_ID('dbo.chat_sessions', 'U') IS NULL
CREATE TABLE dbo.chat_sessions (
  id              UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_chat_sessions PRIMARY KEY,
  user_id         UNIQUEIDENTIFIER NOT NULL CONSTRAINT FK_cs_user REFERENCES dbo.Users(id),
  title           NVARCHAR(200)    NULL,
  title_source    VARCHAR(10)      NOT NULL CONSTRAINT DF_cs_ts DEFAULT 'pending', -- pending|fallback|auto|user
  channel         VARCHAR(16)      NOT NULL,                                       -- app|web|device
  device_id       NVARCHAR(64)     NULL,
  turn_count      INT              NOT NULL CONSTRAINT DF_cs_tc DEFAULT 0,
  created_at      DATETIME2(3)     NOT NULL CONSTRAINT DF_cs_ca DEFAULT SYSUTCDATETIME(),
  last_message_at DATETIME2(3)     NOT NULL CONSTRAINT DF_cs_lm DEFAULT SYSUTCDATETIME(),
  deleted_at      DATETIME2(3)     NULL
);

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_cs_user_recent' AND object_id = OBJECT_ID('dbo.chat_sessions'))
CREATE INDEX IX_cs_user_recent
  ON dbo.chat_sessions (user_id, last_message_at DESC, id DESC)
  INCLUDE (title, title_source, turn_count)
  WHERE deleted_at IS NULL;

-- voice devices: "which chat is this device in right now" after a Redis restart
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_cs_device' AND object_id = OBJECT_ID('dbo.chat_sessions'))
CREATE INDEX IX_cs_device
  ON dbo.chat_sessions (user_id, device_id, last_message_at DESC)
  WHERE device_id IS NOT NULL AND deleted_at IS NULL;