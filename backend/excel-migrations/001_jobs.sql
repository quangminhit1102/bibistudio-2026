CREATE TABLE excel_schema (
  version INT PRIMARY KEY,
  checksum CHAR(64) NOT NULL
) ENGINE=InnoDB;
CREATE TABLE excel_jobs (
  id CHAR(36) PRIMARY KEY,
  actor VARCHAR(64) NOT NULL,
  kind VARCHAR(16) NOT NULL,
  size INT UNSIGNED NOT NULL,
  sha256 CHAR(64) NOT NULL,
  target LONGTEXT,
  target_hash CHAR(64) NOT NULL,
  state VARCHAR(20) NOT NULL,
  version INT UNSIGNED NOT NULL DEFAULT 0,
  revision BIGINT UNSIGNED,
  preview_version VARCHAR(128),
  checked INT NOT NULL DEFAULT 0,
  total INT NOT NULL DEFAULT 0,
  error_rows INT NOT NULL DEFAULT 0,
  error_count INT NOT NULL DEFAULT 0,
  summary LONGTEXT,
  grid_meta LONGTEXT,
  expires_at DATETIME(3) NOT NULL,
  lease_until DATETIME(3),
  cleaned TINYINT NOT NULL DEFAULT 0,
  INDEX(actor,kind,sha256,target_hash),
  INDEX(cleaned,expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE excel_requests (
  actor VARCHAR(64) NOT NULL,
  request_key VARCHAR(191) NOT NULL,
  job_id CHAR(36) NOT NULL,
  PRIMARY KEY(actor,request_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE excel_parts (
  job_id CHAR(36) NOT NULL,
  part_index INT NOT NULL,
  bytes INT NOT NULL,
  sha256 CHAR(64) NOT NULL,
  PRIMARY KEY(job_id,part_index)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE excel_rows (
  job_id CHAR(36) NOT NULL,
  sheet VARCHAR(64) NOT NULL,
  row_num INT NOT NULL,
  seq INT NOT NULL,
  payload LONGTEXT NOT NULL,
  PRIMARY KEY(job_id,sheet,row_num),
  UNIQUE(job_id,seq)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE excel_keys (
  job_id CHAR(36) NOT NULL,
  key_type VARCHAR(64) NOT NULL,
  key_value VARCHAR(512) NOT NULL,
  row_num INT NOT NULL,
  INDEX(job_id,key_type,key_value,row_num)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE excel_errors (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  job_id CHAR(36) NOT NULL,
  sheet VARCHAR(64) NOT NULL,
  row_num INT NOT NULL,
  column_name VARCHAR(255),
  cell_value LONGTEXT,
  reason TEXT NOT NULL,
  related_row INT,
  INDEX(job_id,row_num,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
CREATE TABLE excel_receipts (
  job_id CHAR(36) PRIMARY KEY,
  commit_key VARCHAR(191) NOT NULL,
  payload LONGTEXT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;
