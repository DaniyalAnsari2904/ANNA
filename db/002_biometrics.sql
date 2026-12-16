-- 002_biometrics: consent + encrypted biometric templates (MSSQL = structured data only)
-- user_id is NVARCHAR(64) so it matches whatever type Users.id uses; add an FK once confirmed.

IF OBJECT_ID('dbo.BiometricConsents', 'U') IS NULL
CREATE TABLE dbo.BiometricConsents (
  user_id      NVARCHAR(64) NOT NULL CONSTRAINT PK_BiometricConsents PRIMARY KEY,
  version      NVARCHAR(16) NOT NULL,
  granted_at   DATETIME2(3) NOT NULL CONSTRAINT DF_BiometricConsents_granted DEFAULT SYSUTCDATETIME()
);

IF OBJECT_ID('dbo.BiometricTemplates', 'U') IS NULL
CREATE TABLE dbo.BiometricTemplates (
  user_id         NVARCHAR(64)   NOT NULL,
  modality        VARCHAR(8)     NOT NULL,            -- 'face' | 'voice'
  model_name      NVARCHAR(64)   NOT NULL,
  model_version   NVARCHAR(32)   NOT NULL,
  dim             INT            NOT NULL,
  key_id          VARCHAR(16)    NOT NULL,            -- which BIOMETRIC_KEYS entry encrypted this row
  template_enc    VARBINARY(MAX) NOT NULL,            -- nonce(12) | tag(16) | ciphertext
  consistency_min DECIMAL(5,4)   NULL,
  samples_used    INT            NOT NULL,
  consent_version NVARCHAR(16)   NOT NULL,
  created_at      DATETIME2(3)   NOT NULL CONSTRAINT DF_BiometricTemplates_created DEFAULT SYSUTCDATETIME(),
  updated_at      DATETIME2(3)   NOT NULL CONSTRAINT DF_BiometricTemplates_updated DEFAULT SYSUTCDATETIME(),
  CONSTRAINT PK_BiometricTemplates PRIMARY KEY (user_id, modality),
  CONSTRAINT CK_BiometricTemplates_modality CHECK (modality IN ('face', 'voice'))
);