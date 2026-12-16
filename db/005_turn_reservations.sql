-- Separate allocated positions from completed messages. Old sessions start at turn_count.
IF COL_LENGTH('dbo.chat_sessions', 'reserved_turn') IS NULL
  ALTER TABLE dbo.chat_sessions ADD reserved_turn INT NOT NULL
    CONSTRAINT DF_cs_reserved_turn DEFAULT 0 WITH VALUES;
