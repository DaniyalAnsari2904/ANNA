CREATE TABLE Households (
  id UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_Households PRIMARY KEY DEFAULT NEWID(),
  name NVARCHAR(100) NULL,
  created_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
);

CREATE TABLE Users (
  id UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_Users PRIMARY KEY DEFAULT NEWID(),
  household_id UNIQUEIDENTIFIER NOT NULL CONSTRAINT FK_Users_Household REFERENCES Households(id),
  email NVARCHAR(255) NOT NULL CONSTRAINT UX_Users_email UNIQUE,
  password_hash NVARCHAR(255) NULL,
  google_sub NVARCHAR(64) NULL,
  role VARCHAR(10) NOT NULL CONSTRAINT CK_Users_role CHECK (role IN ('admin','member')),
  status VARCHAR(12) NOT NULL CONSTRAINT DF_Users_status DEFAULT 'active',
  full_name NVARCHAR(120) NULL,
  language VARCHAR(10) NULL,
  created_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
  CONSTRAINT CK_Users_auth CHECK (password_hash IS NOT NULL OR google_sub IS NOT NULL)
);
CREATE UNIQUE INDEX UX_Users_google_sub ON Users(google_sub) WHERE google_sub IS NOT NULL;
CREATE UNIQUE INDEX UX_Users_one_admin ON Users(household_id) WHERE role = 'admin';
CREATE INDEX IX_Users_household ON Users(household_id);

CREATE TABLE RefreshTokens (
  id BIGINT IDENTITY(1,1) PRIMARY KEY,
  user_id UNIQUEIDENTIFIER NOT NULL REFERENCES Users(id),
  token_hash CHAR(64) NOT NULL CONSTRAINT UX_RefreshTokens_hash UNIQUE,
  expires_at DATETIME2 NOT NULL,
  revoked_at DATETIME2 NULL,
  created_at DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
);
CREATE INDEX IX_RefreshTokens_user ON RefreshTokens(user_id);