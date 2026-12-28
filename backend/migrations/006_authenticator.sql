CREATE TABLE user_authenticators (
 user_id VARCHAR(36) PRIMARY KEY,
 sealed_data TEXT CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
 enabled_at DATETIME(3) NOT NULL,
 FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
) ENGINE=InnoDB;
