CREATE TABLE sales_items (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  public_id CHAR(36) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  legacy_identity VARCHAR(191) COLLATE utf8mb4_bin NULL UNIQUE,
  code VARCHAR(96) COLLATE utf8mb4_bin NULL UNIQUE,
  barcode VARCHAR(128) COLLATE utf8mb4_bin NULL,
  name VARCHAR(255) NOT NULL,
  name_search VARCHAR(191) COLLATE utf8mb4_bin NOT NULL,
  unit VARCHAR(64) NULL,
  default_price DECIMAL(18,4) NOT NULL CHECK (default_price > 0),
  default_revision BIGINT UNSIGNED NOT NULL DEFAULT 1 CHECK (default_revision > 0),
  revision BIGINT UNSIGNED NOT NULL DEFAULT 1 CHECK (revision > 0),
  active TINYINT UNSIGNED NOT NULL DEFAULT 0 CHECK (active IN (0,1)),
  archived_at DATETIME(3) NULL,
  deleted_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_si_barcode (barcode),
  KEY ix_si_search (active,name_search,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE erp_jobs (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  public_id CHAR(36) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  kind TINYINT UNSIGNED NOT NULL CHECK (kind IN (0,1,2)),
  state TINYINT UNSIGNED NOT NULL DEFAULT 0 CHECK (state IN (0,1,2,3,4)),
  owner_id VARCHAR(36) NULL,
  publication_revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
  filter_snapshot JSON NULL,
  checkpoint JSON NULL,
  artifact_hash CHAR(64) COLLATE utf8mb4_bin NULL,
  artifact_path VARCHAR(1024) NULL,
  legal_hold TINYINT UNSIGNED NOT NULL DEFAULT 0 CHECK (legal_hold IN (0,1)),
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  expires_at DATETIME(3) NULL,
  KEY ix_jobs_cleanup (state,expires_at,id),
  KEY ix_jobs_owner (owner_id,created_at,id),
  FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE erp_operations (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  public_id CHAR(36) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  actor_id VARCHAR(36) NULL,
  actor_identity VARCHAR(36) COLLATE utf8mb4_bin NOT NULL,
  client_key VARCHAR(191) COLLATE utf8mb4_bin NOT NULL,
  action VARCHAR(48) COLLATE utf8mb4_bin NOT NULL,
  target_type TINYINT UNSIGNED NOT NULL CHECK (target_type IN (0,1,2,3,4)),
  target_identity CHAR(36) COLLATE utf8mb4_bin NULL,
  payload_hash CHAR(64) COLLATE utf8mb4_bin NOT NULL,
  state TINYINT UNSIGNED NOT NULL DEFAULT 0 CHECK (state IN (0,1)),
  order_id BIGINT UNSIGNED NULL,
  receipt_id BIGINT UNSIGNED NULL,
  adjustment_id BIGINT UNSIGNED NULL,
  from_order_version_id BIGINT UNSIGNED NULL,
  to_order_version_id BIGINT UNSIGNED NULL,
  from_receipt_version_id BIGINT UNSIGNED NULL,
  to_receipt_version_id BIGINT UNSIGNED NULL,
  from_adjustment_version_id BIGINT UNSIGNED NULL,
  to_adjustment_version_id BIGINT UNSIGNED NULL,
  from_revision BIGINT UNSIGNED NULL,
  to_revision BIGINT UNSIGNED NULL,
  data_revision BIGINT UNSIGNED NULL,
  reason VARCHAR(1000) NOT NULL,
  result JSON NULL,
  tombstone TINYINT UNSIGNED NOT NULL DEFAULT 0 CHECK (tombstone IN (0,1)),
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  result_expires_at DATETIME(3) NULL,
  compacted_at DATETIME(3) NULL,
  UNIQUE KEY uq_op_actor_key (actor_id,client_key),
  UNIQUE KEY uq_op_identity_key (actor_identity,client_key),
  UNIQUE KEY uq_op_order (id,order_id),
  UNIQUE KEY uq_op_receipt (id,receipt_id),
  UNIQUE KEY uq_op_adjustment (id,adjustment_id),
  UNIQUE KEY uq_op_order_from (id,order_id,from_order_version_id),
  UNIQUE KEY uq_op_order_to (id,order_id,to_order_version_id),
  UNIQUE KEY uq_op_receipt_from (id,receipt_id,from_receipt_version_id),
  UNIQUE KEY uq_op_receipt_to (id,receipt_id,to_receipt_version_id),
  UNIQUE KEY uq_op_adjustment_from (id,adjustment_id,from_adjustment_version_id),
  UNIQUE KEY uq_op_adjustment_to (id,adjustment_id,to_adjustment_version_id),
  KEY ix_op_revision (data_revision,id),
  KEY ix_op_retention (tombstone,result_expires_at,id),
  FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL,
  CHECK ((order_id IS NOT NULL) + (receipt_id IS NOT NULL) + (adjustment_id IS NOT NULL) <= 1),
  CHECK ((order_id IS NULL OR target_type=0) AND (receipt_id IS NULL OR target_type=1) AND (adjustment_id IS NULL OR target_type=2)),
  CHECK ((from_order_version_id IS NULL AND to_order_version_id IS NULL) OR order_id IS NOT NULL),
  CHECK ((from_receipt_version_id IS NULL AND to_receipt_version_id IS NULL) OR receipt_id IS NOT NULL),
  CHECK ((from_adjustment_version_id IS NULL AND to_adjustment_version_id IS NULL) OR adjustment_id IS NOT NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE erp_sequences (
  document_type TINYINT UNSIGNED NOT NULL CHECK (document_type IN (0,1,2)),
  period CHAR(6) COLLATE utf8mb4_bin NOT NULL,
  next_value BIGINT UNSIGNED NOT NULL CHECK (next_value > 0),
  PRIMARY KEY (document_type,period)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE erp_master_versions (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  public_id CHAR(36) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  entity_type TINYINT UNSIGNED NOT NULL CHECK (entity_type IN (0,1)),
  entity_identity CHAR(36) COLLATE utf8mb4_bin NOT NULL,
  customer_id VARCHAR(36) NULL,
  sales_item_id BIGINT UNSIGNED NULL,
  revision BIGINT UNSIGNED NOT NULL CHECK (revision > 0),
  before_snapshot JSON NULL,
  after_snapshot JSON NOT NULL,
  actor_id VARCHAR(36) NULL,
  reason VARCHAR(1000) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_master_revision (entity_type,entity_identity,revision),
  UNIQUE KEY uq_master_customer (customer_id,revision),
  UNIQUE KEY uq_master_sku (sales_item_id,revision),
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT,
  FOREIGN KEY (sales_item_id) REFERENCES sales_items(id) ON DELETE RESTRICT,
  FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL,
  CHECK ((entity_type=0 AND customer_id IS NOT NULL AND sales_item_id IS NULL) OR (entity_type=1 AND customer_id IS NULL AND sales_item_id IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE price_cells (
  customer_id VARCHAR(36) NOT NULL,
  sales_item_id BIGINT UNSIGNED NOT NULL,
  generation BIGINT UNSIGNED NOT NULL CHECK (generation > 0),
  PRIMARY KEY (customer_id,sales_item_id),
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT,
  FOREIGN KEY (sales_item_id) REFERENCES sales_items(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE customer_prices (
  customer_id VARCHAR(36) NOT NULL,
  sales_item_id BIGINT UNSIGNED NOT NULL,
  price DECIMAL(18,4) NOT NULL CHECK (price > 0),
  PRIMARY KEY (customer_id,sales_item_id),
  KEY ix_cp_sku (sales_item_id,customer_id),
  FOREIGN KEY (customer_id,sales_item_id) REFERENCES price_cells(customer_id,sales_item_id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE customer_price_versions (
  customer_id VARCHAR(36) NOT NULL,
  sales_item_id BIGINT UNSIGNED NOT NULL,
  generation BIGINT UNSIGNED NOT NULL CHECK (generation > 0),
  before_state TINYINT UNSIGNED NOT NULL CHECK (before_state IN (0,1)),
  after_state TINYINT UNSIGNED NOT NULL CHECK (after_state IN (0,1)),
  before_price DECIMAL(18,4) NULL,
  after_price DECIMAL(18,4) NULL,
  actor_id VARCHAR(36) NULL,
  operation_id BIGINT UNSIGNED NULL,
  reason VARCHAR(1000) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (customer_id,sales_item_id,generation),
  FOREIGN KEY (customer_id,sales_item_id) REFERENCES price_cells(customer_id,sales_item_id) ON DELETE RESTRICT,
  FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (operation_id) REFERENCES erp_operations(id) ON DELETE RESTRICT,
  CHECK ((before_state=0 AND before_price IS NULL) OR (before_state=1 AND before_price > 0 AND before_price IS NOT NULL)),
  CHECK ((after_state=0 AND after_price IS NULL) OR (after_state=1 AND after_price > 0 AND after_price IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE sales_orders (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  public_id CHAR(36) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  business_identity CHAR(36) COLLATE utf8mb4_bin NULL UNIQUE,
  code VARCHAR(96) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  customer_id VARCHAR(36) NULL,
  current_version_id BIGINT UNSIGNED NULL,
  revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
  source TINYINT UNSIGNED NOT NULL CHECK (source IN (0,1)),
  clone_from_id BIGINT UNSIGNED NULL,
  created_by VARCHAR(36) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT,
  FOREIGN KEY (clone_from_id) REFERENCES sales_orders(id) ON DELETE RESTRICT,
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE sales_order_versions (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  public_id CHAR(36) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  order_id BIGINT UNSIGNED NOT NULL,
  revision BIGINT UNSIGNED NOT NULL CHECK (revision > 0),
  status TINYINT UNSIGNED NOT NULL CHECK (status IN (0,1,2)),
  visible TINYINT UNSIGNED NOT NULL CHECK (visible IN (0,1)),
  customer_id VARCHAR(36) NULL,
  occurred_at DATETIME(3) NOT NULL,
  customer_snapshot JSON NOT NULL,
  address_snapshot TEXT NULL,
  notes TEXT NULL,
  vat_enabled TINYINT UNSIGNED NOT NULL CHECK (vat_enabled IN (0,1)),
  vat_rate DECIMAL(3,2) NOT NULL DEFAULT 0.08 CHECK (vat_rate=0.08),
  legacy_stored_subtotal DECIMAL(42,8) NULL,
  line_subtotal DECIMAL(42,8) NOT NULL,
  customer_subtotal DECIMAL(42,8) NOT NULL,
  discrepancy DECIMAL(42,8) NOT NULL,
  vat_amount DECIMAL(46,10) NOT NULL,
  grand_total DECIMAL(46,10) NOT NULL,
  calc_mode TINYINT UNSIGNED NOT NULL CHECK (calc_mode IN (0,1)),
  legacy_resolution VARCHAR(64) COLLATE utf8mb4_bin NULL,
  approval_ref VARCHAR(191) NULL,
  field_provenance JSON NOT NULL,
  company_header JSON NULL,
  template_version VARCHAR(64) NULL,
  calculation_version VARCHAR(64) NOT NULL,
  words_rule_version VARCHAR(64) NULL,
  amount_in_words TEXT NULL,
  actor_id VARCHAR(36) NULL,
  operation_id BIGINT UNSIGNED NULL,
  reason VARCHAR(1000) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_sov_revision (order_id,revision),
  UNIQUE KEY uq_sov_order (id,order_id),
  FOREIGN KEY (order_id) REFERENCES sales_orders(id) ON DELETE RESTRICT,
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT,
  FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (operation_id) REFERENCES erp_operations(id) ON DELETE RESTRICT,
  CHECK (discrepancy=customer_subtotal-line_subtotal),
  CHECK ((calc_mode=0 AND discrepancy=0 AND customer_subtotal=line_subtotal) OR (calc_mode=1 AND legacy_resolution IS NOT NULL AND approval_ref IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE erp_report_keys (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  public_id CHAR(36) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  raw_identity VARCHAR(191) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  sales_item_id BIGINT UNSIGNED NULL,
  approval_ref VARCHAR(191) NULL,
  FOREIGN KEY (sales_item_id) REFERENCES sales_items(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE sales_line_versions (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  public_id CHAR(36) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  order_version_id BIGINT UNSIGNED NOT NULL,
  order_id BIGINT UNSIGNED NOT NULL,
  line_no INT UNSIGNED NOT NULL CHECK (line_no > 0),
  sales_item_id BIGINT UNSIGNED NULL,
  report_key_id BIGINT UNSIGNED NOT NULL,
  raw_key VARCHAR(191) COLLATE utf8mb4_bin NULL,
  token_index INT UNSIGNED NULL,
  raw_name VARCHAR(255) NULL,
  stock_policy TINYINT UNSIGNED NOT NULL CHECK (stock_policy IN (0,1,2)),
  qty DECIMAL(18,4) NOT NULL CHECK (qty > 0),
  unit_price DECIMAL(18,4) NOT NULL CHECK (unit_price >= 0),
  line_total DECIMAL(38,8) NOT NULL,
  barcode_snapshot VARCHAR(128) COLLATE utf8mb4_bin NULL,
  name_snapshot VARCHAR(255) NOT NULL,
  unit_snapshot VARCHAR(64) NULL,
  field_provenance JSON NOT NULL,
  price_source TINYINT UNSIGNED NOT NULL CHECK (price_source IN (0,1,2,3)),
  default_revision BIGINT UNSIGNED NULL,
  cell_generation BIGINT UNSIGNED NULL,
  price_customer_id VARCHAR(36) NULL,
  quote_snapshot JSON NULL,
  UNIQUE KEY uq_sl_line (order_version_id,line_no),
  UNIQUE KEY uq_sl_allocation (id,order_version_id,sales_item_id,order_id),
  KEY ix_sl_sku (sales_item_id,order_version_id,line_no),
  FOREIGN KEY (order_version_id,order_id) REFERENCES sales_order_versions(id,order_id) ON DELETE RESTRICT,
  FOREIGN KEY (sales_item_id) REFERENCES sales_items(id) ON DELETE RESTRICT,
  FOREIGN KEY (report_key_id) REFERENCES erp_report_keys(id) ON DELETE RESTRICT,
  FOREIGN KEY (price_customer_id) REFERENCES customers(id) ON DELETE RESTRICT,
  CHECK (line_total=qty*unit_price),
  CHECK ((stock_policy=0 AND sales_item_id IS NOT NULL) OR (stock_policy IN (1,2) AND sales_item_id IS NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE stock_receipts (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  public_id CHAR(36) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  business_identity CHAR(36) COLLATE utf8mb4_bin NULL UNIQUE,
  code VARCHAR(96) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  current_version_id BIGINT UNSIGNED NULL,
  revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
  source TINYINT UNSIGNED NOT NULL CHECK (source IN (0,1)),
  created_by VARCHAR(36) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE receipt_versions (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  public_id CHAR(36) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  receipt_id BIGINT UNSIGNED NOT NULL,
  revision BIGINT UNSIGNED NOT NULL CHECK (revision > 0),
  status TINYINT UNSIGNED NOT NULL CHECK (status IN (0,1,2)),
  occurred_at DATETIME(3) NOT NULL,
  notes TEXT NULL,
  non_posting TINYINT UNSIGNED NOT NULL DEFAULT 0 CHECK (non_posting IN (0,1)),
  approval_ref VARCHAR(191) NULL,
  field_provenance JSON NOT NULL,
  actor_id VARCHAR(36) NULL,
  operation_id BIGINT UNSIGNED NULL,
  reason VARCHAR(1000) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_rv_revision (receipt_id,revision),
  UNIQUE KEY uq_rv_receipt (id,receipt_id),
  FOREIGN KEY (receipt_id) REFERENCES stock_receipts(id) ON DELETE RESTRICT,
  FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (operation_id) REFERENCES erp_operations(id) ON DELETE RESTRICT,
  CHECK (non_posting=0 OR approval_ref IS NOT NULL)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE receipt_line_versions (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  public_id CHAR(36) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  version_id BIGINT UNSIGNED NOT NULL,
  receipt_id BIGINT UNSIGNED NOT NULL,
  line_no INT UNSIGNED NOT NULL CHECK (line_no > 0),
  sales_item_id BIGINT UNSIGNED NOT NULL,
  qty DECIMAL(18,4) NOT NULL CHECK (qty >= 0),
  non_posting TINYINT UNSIGNED NOT NULL DEFAULT 0 CHECK (non_posting IN (0,1)),
  approval_ref VARCHAR(191) NULL,
  barcode_snapshot VARCHAR(128) COLLATE utf8mb4_bin NULL,
  name_snapshot VARCHAR(255) NOT NULL,
  unit_snapshot VARCHAR(64) NULL,
  field_provenance JSON NOT NULL,
  UNIQUE KEY uq_rl_line (version_id,line_no),
  UNIQUE KEY uq_rl_allocation (id,version_id,sales_item_id,receipt_id),
  KEY ix_rl_sku (sales_item_id,version_id,line_no),
  FOREIGN KEY (version_id,receipt_id) REFERENCES receipt_versions(id,receipt_id) ON DELETE RESTRICT,
  FOREIGN KEY (sales_item_id) REFERENCES sales_items(id) ON DELETE RESTRICT,
  CHECK ((non_posting=0 AND qty>0) OR (non_posting=1 AND approval_ref IS NOT NULL))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE stock_adjustments (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  public_id CHAR(36) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  business_identity CHAR(36) COLLATE utf8mb4_bin NULL UNIQUE,
  code VARCHAR(96) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  current_version_id BIGINT UNSIGNED NULL,
  revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
  source TINYINT UNSIGNED NOT NULL CHECK (source IN (0,1)),
  created_by VARCHAR(36) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  FOREIGN KEY (created_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE adjustment_versions (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  public_id CHAR(36) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  adjustment_id BIGINT UNSIGNED NOT NULL,
  revision BIGINT UNSIGNED NOT NULL CHECK (revision > 0),
  status TINYINT UNSIGNED NOT NULL CHECK (status IN (0,1,2)),
  direction TINYINT UNSIGNED NOT NULL CHECK (direction IN (0,1)),
  occurred_at DATETIME(3) NOT NULL,
  notes TEXT NULL,
  field_provenance JSON NOT NULL,
  actor_id VARCHAR(36) NULL,
  operation_id BIGINT UNSIGNED NULL,
  reason VARCHAR(1000) NOT NULL CHECK (CHAR_LENGTH(TRIM(reason)) > 0),
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_av_revision (adjustment_id,revision),
  UNIQUE KEY uq_av_adjustment (id,adjustment_id),
  FOREIGN KEY (adjustment_id) REFERENCES stock_adjustments(id) ON DELETE RESTRICT,
  FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (operation_id) REFERENCES erp_operations(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE adjustment_line_versions (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  public_id CHAR(36) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  version_id BIGINT UNSIGNED NOT NULL,
  adjustment_id BIGINT UNSIGNED NOT NULL,
  line_no INT UNSIGNED NOT NULL CHECK (line_no > 0),
  sales_item_id BIGINT UNSIGNED NOT NULL,
  qty DECIMAL(18,4) NOT NULL CHECK (qty > 0),
  name_snapshot VARCHAR(255) NOT NULL,
  barcode_snapshot VARCHAR(128) COLLATE utf8mb4_bin NULL,
  unit_snapshot VARCHAR(64) NULL,
  field_provenance JSON NOT NULL,
  UNIQUE KEY uq_al_line (version_id,line_no),
  UNIQUE KEY uq_al_allocation (id,version_id,sales_item_id,adjustment_id),
  FOREIGN KEY (version_id,adjustment_id) REFERENCES adjustment_versions(id,adjustment_id) ON DELETE RESTRICT,
  FOREIGN KEY (sales_item_id) REFERENCES sales_items(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE import_batches (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  file_version_id CHAR(36) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  dataset_id CHAR(36) COLLATE utf8mb4_bin NOT NULL,
  file_sha256 CHAR(64) COLLATE utf8mb4_bin NOT NULL,
  source_version VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
  importer_version VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
  mapping_version VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
  manifest_sha256 CHAR(64) COLLATE utf8mb4_bin NOT NULL,
  state TINYINT UNSIGNED NOT NULL DEFAULT 0 CHECK (state IN (0,1,2,3,4,5)),
  owner_id VARCHAR(36) NULL,
  job_id BIGINT UNSIGNED NULL,
  preflight JSON NOT NULL,
  approval JSON NULL,
  checkpoint BIGINT UNSIGNED NOT NULL DEFAULT 0,
  legal_hold TINYINT UNSIGNED NOT NULL DEFAULT 0 CHECK (legal_hold IN (0,1)),
  incident_closed_at DATETIME(3) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  published_at DATETIME(3) NULL,
  UNIQUE KEY uq_batch_file (dataset_id,file_sha256),
  KEY ix_batch_cleanup (state,incident_closed_at,id),
  FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (job_id) REFERENCES erp_jobs(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE import_rows (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  public_id CHAR(36) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  batch_id BIGINT UNSIGNED NOT NULL,
  sheet VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
  row_no INT UNSIGNED NOT NULL,
  column_ref VARCHAR(8) COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  kind TINYINT UNSIGNED NOT NULL,
  token_ordinal INT UNSIGNED NOT NULL DEFAULT 0,
  business_identity CHAR(36) COLLATE utf8mb4_bin NULL,
  fingerprint CHAR(64) COLLATE utf8mb4_bin NOT NULL,
  raw_part_hash CHAR(64) COLLATE utf8mb4_bin NOT NULL,
  state TINYINT UNSIGNED NOT NULL DEFAULT 0 CHECK (state IN (0,1,2)),
  payload JSON NOT NULL,
  issues JSON NULL,
  UNIQUE KEY uq_import_cell (batch_id,sheet,row_no,column_ref,kind,token_ordinal),
  FOREIGN KEY (batch_id) REFERENCES import_batches(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE legacy_mappings (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  public_id CHAR(36) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  dataset_id CHAR(36) COLLATE utf8mb4_bin NOT NULL,
  business_id CHAR(36) COLLATE utf8mb4_bin NOT NULL,
  source_version VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
  mapping_version VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
  source_row_id BIGINT UNSIGNED NOT NULL,
  entity_type TINYINT UNSIGNED NOT NULL CHECK (entity_type IN (0,1,2,3,4,5)),
  raw_identity VARCHAR(191) COLLATE utf8mb4_bin NOT NULL,
  fingerprint CHAR(64) COLLATE utf8mb4_bin NOT NULL,
  customer_id VARCHAR(36) NULL,
  sales_item_id BIGINT UNSIGNED NULL,
  order_id BIGINT UNSIGNED NULL,
  receipt_id BIGINT UNSIGNED NULL,
  adjustment_id BIGINT UNSIGNED NULL,
  report_key_id BIGINT UNSIGNED NULL,
  approved_by VARCHAR(36) NULL,
  approved_at DATETIME(3) NULL,
  reason VARCHAR(1000) NOT NULL,
  evidence JSON NOT NULL,
  UNIQUE KEY uq_mapping_identity (dataset_id,business_id,source_version,mapping_version),
  KEY ix_mapping_source (source_row_id,mapping_version),
  FOREIGN KEY (source_row_id) REFERENCES import_rows(id) ON DELETE RESTRICT,
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT,
  FOREIGN KEY (sales_item_id) REFERENCES sales_items(id) ON DELETE RESTRICT,
  FOREIGN KEY (order_id) REFERENCES sales_orders(id) ON DELETE RESTRICT,
  FOREIGN KEY (receipt_id) REFERENCES stock_receipts(id) ON DELETE RESTRICT,
  FOREIGN KEY (adjustment_id) REFERENCES stock_adjustments(id) ON DELETE RESTRICT,
  FOREIGN KEY (report_key_id) REFERENCES erp_report_keys(id) ON DELETE RESTRICT,
  FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE reconciliation_runs (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  public_id CHAR(36) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  batch_id BIGINT UNSIGNED NOT NULL,
  baseline_version VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
  mapping_version VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
  source_sha256 CHAR(64) COLLATE utf8mb4_bin NOT NULL,
  receipt_hash CHAR(64) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  data_revision BIGINT UNSIGNED NOT NULL,
  expected_customer_subtotal DECIMAL(42,8) NOT NULL,
  customer_subtotal DECIMAL(42,8) NOT NULL,
  expected_product_subtotal DECIMAL(42,8) NOT NULL,
  product_subtotal DECIMAL(42,8) NOT NULL,
  discrepancy DECIMAL(42,8) NOT NULL,
  report_only_qty DECIMAL(38,4) NOT NULL,
  report_only_amount DECIMAL(42,8) NOT NULL,
  stock_mismatches BIGINT UNSIGNED NOT NULL,
  pending_count BIGINT UNSIGNED NOT NULL,
  ending_only TINYINT UNSIGNED NOT NULL CHECK (ending_only IN (0,1)),
  ok TINYINT UNSIGNED NOT NULL CHECK (ok IN (0,1)),
  evidence JSON NOT NULL,
  owner_id VARCHAR(36) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  FOREIGN KEY (batch_id) REFERENCES import_batches(id) ON DELETE RESTRICT,
  FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE reconciliation_exceptions (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  public_id CHAR(36) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  run_id BIGINT UNSIGNED NOT NULL,
  source_row_id BIGINT UNSIGNED NULL,
  sales_item_id BIGINT UNSIGNED NULL,
  report_key_id BIGINT UNSIGNED NULL,
  kind TINYINT UNSIGNED NOT NULL,
  resolution TINYINT UNSIGNED NOT NULL CHECK (resolution IN (0,1,2)),
  decision_version BIGINT UNSIGNED NOT NULL CHECK (decision_version > 0),
  expected_value DECIMAL(46,10) NULL,
  actual_value DECIMAL(46,10) NULL,
  reason VARCHAR(1000) NOT NULL,
  approval_ref VARCHAR(191) NULL,
  approved_by VARCHAR(36) NULL,
  approved_at DATETIME(3) NULL,
  evidence JSON NOT NULL,
  FOREIGN KEY (run_id) REFERENCES reconciliation_runs(id) ON DELETE RESTRICT,
  FOREIGN KEY (source_row_id) REFERENCES import_rows(id) ON DELETE RESTRICT,
  FOREIGN KEY (sales_item_id) REFERENCES sales_items(id) ON DELETE RESTRICT,
  FOREIGN KEY (report_key_id) REFERENCES erp_report_keys(id) ON DELETE RESTRICT,
  FOREIGN KEY (approved_by) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE erp_backup_receipts (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  public_id CHAR(36) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  receipt_hash CHAR(64) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  database_identity VARCHAR(191) COLLATE utf8mb4_bin NOT NULL,
  schema_version INT UNSIGNED NOT NULL,
  backup_sha256 CHAR(64) COLLATE utf8mb4_bin NOT NULL,
  assets_sha256 CHAR(64) COLLATE utf8mb4_bin NOT NULL,
  restore_proof_hash CHAR(64) COLLATE utf8mb4_bin NULL,
  owner_id VARCHAR(36) NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  expires_at DATETIME(3) NOT NULL,
  evidence JSON NOT NULL,
  FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE erp_publications (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  public_id CHAR(36) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  batch_id BIGINT UNSIGNED NOT NULL UNIQUE,
  operation_id BIGINT UNSIGNED NOT NULL UNIQUE,
  reconciliation_run_id BIGINT UNSIGNED NOT NULL,
  backup_receipt_id BIGINT UNSIGNED NOT NULL,
  mapping_version VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
  source_sha256 CHAR(64) COLLATE utf8mb4_bin NOT NULL,
  data_revision BIGINT UNSIGNED NOT NULL UNIQUE,
  actor_id VARCHAR(36) NULL,
  approval JSON NOT NULL,
  published_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  FOREIGN KEY (batch_id) REFERENCES import_batches(id) ON DELETE RESTRICT,
  FOREIGN KEY (operation_id) REFERENCES erp_operations(id) ON DELETE RESTRICT,
  FOREIGN KEY (reconciliation_run_id) REFERENCES reconciliation_runs(id) ON DELETE RESTRICT,
  FOREIGN KEY (backup_receipt_id) REFERENCES erp_backup_receipts(id) ON DELETE RESTRICT,
  FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE erp_publication_entities (
  publication_id BIGINT UNSIGNED NOT NULL,
  dataset_id CHAR(36) COLLATE utf8mb4_bin NOT NULL,
  business_id CHAR(36) COLLATE utf8mb4_bin NOT NULL,
  source_version VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
  mapping_version VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
  mapping_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (dataset_id,business_id,source_version,mapping_version),
  FOREIGN KEY (publication_id) REFERENCES erp_publications(id) ON DELETE RESTRICT,
  FOREIGN KEY (mapping_id) REFERENCES legacy_mappings(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE erp_order_current (
  order_id BIGINT UNSIGNED PRIMARY KEY,
  current_version_id BIGINT UNSIGNED NOT NULL UNIQUE,
  customer_id VARCHAR(36) NULL,
  status TINYINT UNSIGNED NOT NULL CHECK (status IN (0,1,2)),
  visible TINYINT UNSIGNED NOT NULL CHECK (visible IN (0,1)),
  occurred_at DATETIME(3) NOT NULL,
  customer_subtotal DECIMAL(42,8) NOT NULL,
  line_subtotal DECIMAL(42,8) NOT NULL,
  revision BIGINT UNSIGNED NOT NULL CHECK (revision > 0),
  data_revision BIGINT UNSIGNED NOT NULL,
  KEY ix_oc_time (occurred_at,order_id),
  KEY ix_oc_state (status,visible,occurred_at,order_id),
  KEY ix_oc_visible (visible,occurred_at,order_id),
  KEY ix_oc_customer (customer_id,occurred_at,order_id),
  KEY ix_oc_customer_visible (customer_id,visible,occurred_at,order_id),
  FOREIGN KEY (current_version_id,order_id) REFERENCES sales_order_versions(id,order_id) ON DELETE RESTRICT,
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE erp_receipt_current (
  receipt_id BIGINT UNSIGNED PRIMARY KEY,
  current_version_id BIGINT UNSIGNED NOT NULL UNIQUE,
  status TINYINT UNSIGNED NOT NULL CHECK (status IN (0,1,2)),
  occurred_at DATETIME(3) NOT NULL,
  revision BIGINT UNSIGNED NOT NULL CHECK (revision > 0),
  data_revision BIGINT UNSIGNED NOT NULL,
  KEY ix_rc_time (occurred_at,receipt_id),
  KEY ix_rc_state (status,occurred_at,receipt_id),
  FOREIGN KEY (current_version_id,receipt_id) REFERENCES receipt_versions(id,receipt_id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE erp_aggregate_generations (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  public_id CHAR(36) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  state TINYINT UNSIGNED NOT NULL CHECK (state IN (0,1,2,3)),
  base_data_revision BIGINT UNSIGNED NOT NULL,
  certified_data_revision BIGINT UNSIGNED NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  activated_at DATETIME(3) NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE erp_aggregate_control (
  id TINYINT UNSIGNED PRIMARY KEY CHECK (id=1),
  active_generation_id BIGINT UNSIGNED NOT NULL,
  data_revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
  publication_id BIGINT UNSIGNED NULL,
  maintenance_job_id BIGINT UNSIGNED NULL,
  FOREIGN KEY (active_generation_id) REFERENCES erp_aggregate_generations(id) ON DELETE RESTRICT,
  FOREIGN KEY (publication_id) REFERENCES erp_publications(id) ON DELETE RESTRICT,
  FOREIGN KEY (maintenance_job_id) REFERENCES erp_jobs(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE erp_stock_balances (
  generation_id BIGINT UNSIGNED NOT NULL,
  sales_item_id BIGINT UNSIGNED NOT NULL,
  on_hand DECIMAL(38,4) NOT NULL,
  last_operation_id BIGINT UNSIGNED NULL,
  data_revision BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (generation_id,sales_item_id),
  FOREIGN KEY (generation_id) REFERENCES erp_aggregate_generations(id) ON DELETE RESTRICT,
  FOREIGN KEY (sales_item_id) REFERENCES sales_items(id) ON DELETE RESTRICT,
  FOREIGN KEY (last_operation_id) REFERENCES erp_operations(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE erp_customer_month (
  generation_id BIGINT UNSIGNED NOT NULL,
  customer_id VARCHAR(36) NOT NULL,
  month_start DATE NOT NULL CHECK (DAYOFMONTH(month_start)=1),
  customer_subtotal DECIMAL(42,8) NOT NULL,
  order_count BIGINT UNSIGNED NOT NULL,
  data_revision BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (generation_id,customer_id,month_start),
  KEY ix_cm_month (generation_id,month_start,customer_id,customer_subtotal,order_count),
  FOREIGN KEY (generation_id) REFERENCES erp_aggregate_generations(id) ON DELETE RESTRICT,
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE erp_product_month (
  generation_id BIGINT UNSIGNED NOT NULL,
  report_key_id BIGINT UNSIGNED NOT NULL,
  month_start DATE NOT NULL CHECK (DAYOFMONTH(month_start)=1),
  line_subtotal DECIMAL(42,8) NOT NULL,
  qty DECIMAL(38,4) NOT NULL,
  order_count BIGINT UNSIGNED NOT NULL,
  data_revision BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (generation_id,report_key_id,month_start),
  KEY ix_pm_month (generation_id,month_start,report_key_id,line_subtotal,qty),
  FOREIGN KEY (generation_id) REFERENCES erp_aggregate_generations(id) ON DELETE RESTRICT,
  FOREIGN KEY (report_key_id) REFERENCES erp_report_keys(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE erp_rebuild_runs (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  public_id CHAR(36) COLLATE utf8mb4_bin NOT NULL UNIQUE,
  generation_id BIGINT UNSIGNED NOT NULL UNIQUE,
  owner_id VARCHAR(36) NULL,
  job_id BIGINT UNSIGNED NULL,
  state TINYINT UNSIGNED NOT NULL DEFAULT 0 CHECK (state IN (0,1,2,3,4)),
  pinned_publication_id BIGINT UNSIGNED NULL,
  base_data_revision BIGINT UNSIGNED NOT NULL,
  tail_data_revision BIGINT UNSIGNED NOT NULL,
  checkpoint JSON NULL,
  digest CHAR(64) COLLATE utf8mb4_bin NULL,
  row_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
  mismatch_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
  evidence JSON NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  certified_at DATETIME(3) NULL,
  activated_at DATETIME(3) NULL,
  KEY ix_rebuild_state (state,created_at,id),
  FOREIGN KEY (generation_id) REFERENCES erp_aggregate_generations(id) ON DELETE RESTRICT,
  FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE SET NULL,
  FOREIGN KEY (job_id) REFERENCES erp_jobs(id) ON DELETE RESTRICT,
  FOREIGN KEY (pinned_publication_id) REFERENCES erp_publications(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE erp_rebuild_rows (
  run_id BIGINT UNSIGNED NOT NULL,
  kind TINYINT UNSIGNED NOT NULL CHECK (kind IN (0,1,2)),
  entity_key VARCHAR(191) COLLATE utf8mb4_bin NOT NULL,
  customer_id VARCHAR(36) NULL,
  report_key_id BIGINT UNSIGNED NULL,
  sales_item_id BIGINT UNSIGNED NULL,
  month_start DATE NULL,
  qty DECIMAL(38,4) NOT NULL DEFAULT 0,
  customer_subtotal DECIMAL(42,8) NOT NULL DEFAULT 0,
  line_subtotal DECIMAL(42,8) NOT NULL DEFAULT 0,
  order_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (run_id,kind,entity_key),
  FOREIGN KEY (run_id) REFERENCES erp_rebuild_runs(id) ON DELETE RESTRICT,
  FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE RESTRICT,
  FOREIGN KEY (report_key_id) REFERENCES erp_report_keys(id) ON DELETE RESTRICT,
  FOREIGN KEY (sales_item_id) REFERENCES sales_items(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE export_order_refs (
  job_id BIGINT UNSIGNED NOT NULL,
  occurred_at DATETIME(3) NOT NULL,
  order_id BIGINT UNSIGNED NOT NULL,
  version_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (job_id,occurred_at,order_id),
  UNIQUE KEY uq_export_order (job_id,order_id),
  FOREIGN KEY (job_id) REFERENCES erp_jobs(id) ON DELETE RESTRICT,
  FOREIGN KEY (version_id,order_id) REFERENCES sales_order_versions(id,order_id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE erp_job_control (
  id TINYINT UNSIGNED PRIMARY KEY CHECK (id=1),
  import_job_id BIGINT UNSIGNED NULL,
  export_job_id BIGINT UNSIGNED NULL,
  revision BIGINT UNSIGNED NOT NULL DEFAULT 0,
  FOREIGN KEY (import_job_id) REFERENCES erp_jobs(id) ON DELETE RESTRICT,
  FOREIGN KEY (export_job_id) REFERENCES erp_jobs(id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

ALTER TABLE customers
  ADD COLUMN code VARCHAR(64) COLLATE utf8mb4_bin NULL,
  ADD COLUMN code_provenance VARCHAR(32) NOT NULL DEFAULT 'legacy_internal',
  ADD COLUMN vat_enabled TINYINT UNSIGNED NULL,
  ADD COLUMN deleted_at DATETIME(3) NULL,
  ADD COLUMN deleted_by VARCHAR(36) NULL,
  ADD CONSTRAINT fk_customer_deleted_by FOREIGN KEY (deleted_by) REFERENCES users(id) ON DELETE SET NULL;

UPDATE customers SET code=CONCAT('LEGACY-',id),vat_enabled=IF(vat_rate=8,1,0);

ALTER TABLE customers
  MODIFY code VARCHAR(64) COLLATE utf8mb4_bin NOT NULL,
  MODIFY vat_enabled TINYINT UNSIGNED NOT NULL,
  ADD UNIQUE KEY uq_customer_code (code),
  ADD CONSTRAINT ck_customer_vat CHECK (vat_rate IN (0,8) AND vat_enabled IN (0,1) AND vat_enabled=IF(vat_rate=8,1,0));

ALTER TABLE products
  ADD COLUMN sales_item_id BIGINT UNSIGNED NULL,
  ADD CONSTRAINT fk_product_sales_item FOREIGN KEY (sales_item_id) REFERENCES sales_items(id) ON DELETE RESTRICT;

ALTER TABLE sales_orders
  ADD CONSTRAINT fk_order_current FOREIGN KEY (current_version_id,id) REFERENCES sales_order_versions(id,order_id) ON DELETE RESTRICT;

ALTER TABLE stock_receipts
  ADD CONSTRAINT fk_receipt_current FOREIGN KEY (current_version_id,id) REFERENCES receipt_versions(id,receipt_id) ON DELETE RESTRICT;

ALTER TABLE stock_adjustments
  ADD CONSTRAINT fk_adjustment_current FOREIGN KEY (current_version_id,id) REFERENCES adjustment_versions(id,adjustment_id) ON DELETE RESTRICT;

ALTER TABLE erp_operations
  ADD CONSTRAINT fk_op_order FOREIGN KEY (order_id) REFERENCES sales_orders(id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_op_receipt FOREIGN KEY (receipt_id) REFERENCES stock_receipts(id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_op_adjustment FOREIGN KEY (adjustment_id) REFERENCES stock_adjustments(id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_op_from_order FOREIGN KEY (from_order_version_id,order_id) REFERENCES sales_order_versions(id,order_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_op_to_order FOREIGN KEY (to_order_version_id,order_id) REFERENCES sales_order_versions(id,order_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_op_from_receipt FOREIGN KEY (from_receipt_version_id,receipt_id) REFERENCES receipt_versions(id,receipt_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_op_to_receipt FOREIGN KEY (to_receipt_version_id,receipt_id) REFERENCES receipt_versions(id,receipt_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_op_from_adjustment FOREIGN KEY (from_adjustment_version_id,adjustment_id) REFERENCES adjustment_versions(id,adjustment_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_op_to_adjustment FOREIGN KEY (to_adjustment_version_id,adjustment_id) REFERENCES adjustment_versions(id,adjustment_id) ON DELETE RESTRICT;

ALTER TABLE stock_movements
  MODIFY product_id VARCHAR(36) NULL,
  MODIFY delta DECIMAL(38,4) NOT NULL,
  MODIFY stock_before DECIMAL(38,4) NOT NULL,
  MODIFY stock_after DECIMAL(38,4) NOT NULL,
  ADD COLUMN sales_item_id BIGINT UNSIGNED NULL,
  ADD COLUMN order_id BIGINT UNSIGNED NULL,
  ADD COLUMN receipt_id BIGINT UNSIGNED NULL,
  ADD COLUMN adjustment_id BIGINT UNSIGNED NULL,
  ADD COLUMN operation_id BIGINT UNSIGNED NULL,
  ADD COLUMN event_key VARCHAR(191) COLLATE utf8mb4_bin NULL,
  ADD COLUMN import_subtype TINYINT UNSIGNED NULL,
  ADD COLUMN occurred_at DATETIME(3) NULL,
  ADD COLUMN posted_at DATETIME(3) NULL,
  ADD COLUMN reverses_movement_id VARCHAR(36) NULL,
  ADD UNIQUE KEY uq_sm_event (event_key),
  ADD UNIQUE KEY uq_sm_reversal (reverses_movement_id),
  ADD UNIQUE KEY uq_sm_order_allocation (id,sales_item_id,order_id,operation_id),
  ADD UNIQUE KEY uq_sm_receipt_allocation (id,sales_item_id,receipt_id,operation_id),
  ADD UNIQUE KEY uq_sm_adjustment_allocation (id,sales_item_id,adjustment_id,operation_id),
  ADD KEY ix_sm_sku_post (sales_item_id,posted_at,id),
  ADD KEY ix_sm_operation (operation_id,id),
  ADD CONSTRAINT fk_sm_product FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_sm_sku FOREIGN KEY (sales_item_id) REFERENCES sales_items(id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_sm_order FOREIGN KEY (order_id) REFERENCES sales_orders(id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_sm_receipt FOREIGN KEY (receipt_id) REFERENCES stock_receipts(id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_sm_adjustment FOREIGN KEY (adjustment_id) REFERENCES stock_adjustments(id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_sm_operation FOREIGN KEY (operation_id) REFERENCES erp_operations(id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_sm_op_order FOREIGN KEY (operation_id,order_id) REFERENCES erp_operations(id,order_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_sm_op_receipt FOREIGN KEY (operation_id,receipt_id) REFERENCES erp_operations(id,receipt_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_sm_op_adjustment FOREIGN KEY (operation_id,adjustment_id) REFERENCES erp_operations(id,adjustment_id) ON DELETE RESTRICT,
  ADD CONSTRAINT fk_sm_actor FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE SET NULL,
  ADD CONSTRAINT fk_sm_reversal FOREIGN KEY (reverses_movement_id) REFERENCES stock_movements(id) ON DELETE RESTRICT,
  ADD CONSTRAINT ck_sm_owner CHECK ((product_id IS NOT NULL)+(sales_item_id IS NOT NULL)=1),
  ADD CONSTRAINT ck_sm_balance CHECK (stock_after=stock_before+delta AND delta<>0),
  ADD CONSTRAINT ck_sm_legacy CHECK (product_id IS NULL OR (delta=TRUNCATE(delta,0) AND stock_before=TRUNCATE(stock_before,0) AND stock_after=TRUNCATE(stock_after,0) AND delta BETWEEN -2147483648 AND 2147483647 AND stock_before BETWEEN -2147483648 AND 2147483647 AND stock_after BETWEEN -2147483648 AND 2147483647)),
  ADD CONSTRAINT ck_sm_source CHECK ((
    (product_id IS NOT NULL AND source IN ('manual','product_edit') AND import_subtype IS NULL AND operation_id IS NULL AND order_id IS NULL AND receipt_id IS NULL AND adjustment_id IS NULL)
    OR (sales_item_id IS NOT NULL AND operation_id IS NOT NULL AND event_key IS NOT NULL AND occurred_at IS NOT NULL AND posted_at IS NOT NULL AND (
      ((source='sale' AND import_subtype IS NULL) OR (source='import' AND import_subtype=0)) AND order_id IS NOT NULL AND receipt_id IS NULL AND adjustment_id IS NULL
      OR ((source='receipt' AND import_subtype IS NULL) OR (source='import' AND import_subtype=1)) AND receipt_id IS NOT NULL AND order_id IS NULL AND adjustment_id IS NULL
      OR ((source='adjust' AND import_subtype IS NULL) OR (source='import' AND import_subtype=2)) AND order_id IS NULL AND receipt_id IS NULL AND adjustment_id IS NOT NULL AND CHAR_LENGTH(TRIM(reason))>0
    ))) IS TRUE)
;

CREATE TABLE sale_movement_allocations (
  movement_id VARCHAR(36) NOT NULL,
  sales_line_version_id BIGINT UNSIGNED NOT NULL,
  version_id BIGINT UNSIGNED NOT NULL,
  order_id BIGINT UNSIGNED NOT NULL,
  sales_item_id BIGINT UNSIGNED NOT NULL,
  operation_id BIGINT UNSIGNED NOT NULL,
  version_role TINYINT UNSIGNED NOT NULL CHECK (version_role IN (0,1)),
  from_version_id BIGINT UNSIGNED GENERATED ALWAYS AS (IF(version_role=0,version_id,NULL)) STORED,
  to_version_id BIGINT UNSIGNED GENERATED ALWAYS AS (IF(version_role=1,version_id,NULL)) STORED,
  allocated_delta DECIMAL(38,4) NOT NULL CHECK (allocated_delta<>0),
  PRIMARY KEY (movement_id,sales_line_version_id),
  FOREIGN KEY (movement_id,sales_item_id,order_id,operation_id) REFERENCES stock_movements(id,sales_item_id,order_id,operation_id) ON DELETE RESTRICT,
  FOREIGN KEY (sales_line_version_id,version_id,sales_item_id,order_id) REFERENCES sales_line_versions(id,order_version_id,sales_item_id,order_id) ON DELETE RESTRICT,
  FOREIGN KEY (operation_id) REFERENCES erp_operations(id) ON DELETE RESTRICT,
  FOREIGN KEY (operation_id,order_id,from_version_id) REFERENCES erp_operations(id,order_id,from_order_version_id) ON DELETE RESTRICT,
  FOREIGN KEY (operation_id,order_id,to_version_id) REFERENCES erp_operations(id,order_id,to_order_version_id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE receipt_movement_allocations (
  movement_id VARCHAR(36) NOT NULL,
  receipt_line_version_id BIGINT UNSIGNED NOT NULL,
  version_id BIGINT UNSIGNED NOT NULL,
  receipt_id BIGINT UNSIGNED NOT NULL,
  sales_item_id BIGINT UNSIGNED NOT NULL,
  operation_id BIGINT UNSIGNED NOT NULL,
  version_role TINYINT UNSIGNED NOT NULL CHECK (version_role IN (0,1)),
  from_version_id BIGINT UNSIGNED GENERATED ALWAYS AS (IF(version_role=0,version_id,NULL)) STORED,
  to_version_id BIGINT UNSIGNED GENERATED ALWAYS AS (IF(version_role=1,version_id,NULL)) STORED,
  allocated_delta DECIMAL(38,4) NOT NULL CHECK (allocated_delta<>0),
  PRIMARY KEY (movement_id,receipt_line_version_id),
  FOREIGN KEY (movement_id,sales_item_id,receipt_id,operation_id) REFERENCES stock_movements(id,sales_item_id,receipt_id,operation_id) ON DELETE RESTRICT,
  FOREIGN KEY (receipt_line_version_id,version_id,sales_item_id,receipt_id) REFERENCES receipt_line_versions(id,version_id,sales_item_id,receipt_id) ON DELETE RESTRICT,
  FOREIGN KEY (operation_id) REFERENCES erp_operations(id) ON DELETE RESTRICT,
  FOREIGN KEY (operation_id,receipt_id,from_version_id) REFERENCES erp_operations(id,receipt_id,from_receipt_version_id) ON DELETE RESTRICT,
  FOREIGN KEY (operation_id,receipt_id,to_version_id) REFERENCES erp_operations(id,receipt_id,to_receipt_version_id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE adjustment_movement_allocations (
  movement_id VARCHAR(36) NOT NULL,
  adjustment_line_version_id BIGINT UNSIGNED NOT NULL,
  version_id BIGINT UNSIGNED NOT NULL,
  adjustment_id BIGINT UNSIGNED NOT NULL,
  sales_item_id BIGINT UNSIGNED NOT NULL,
  operation_id BIGINT UNSIGNED NOT NULL,
  version_role TINYINT UNSIGNED NOT NULL CHECK (version_role IN (0,1)),
  from_version_id BIGINT UNSIGNED GENERATED ALWAYS AS (IF(version_role=0,version_id,NULL)) STORED,
  to_version_id BIGINT UNSIGNED GENERATED ALWAYS AS (IF(version_role=1,version_id,NULL)) STORED,
  allocated_delta DECIMAL(38,4) NOT NULL CHECK (allocated_delta<>0),
  PRIMARY KEY (movement_id,adjustment_line_version_id),
  FOREIGN KEY (movement_id,sales_item_id,adjustment_id,operation_id) REFERENCES stock_movements(id,sales_item_id,adjustment_id,operation_id) ON DELETE RESTRICT,
  FOREIGN KEY (adjustment_line_version_id,version_id,sales_item_id,adjustment_id) REFERENCES adjustment_line_versions(id,version_id,sales_item_id,adjustment_id) ON DELETE RESTRICT,
  FOREIGN KEY (operation_id) REFERENCES erp_operations(id) ON DELETE RESTRICT,
  FOREIGN KEY (operation_id,adjustment_id,from_version_id) REFERENCES erp_operations(id,adjustment_id,from_adjustment_version_id) ON DELETE RESTRICT,
  FOREIGN KEY (operation_id,adjustment_id,to_version_id) REFERENCES erp_operations(id,adjustment_id,to_adjustment_version_id) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT INTO erp_aggregate_generations(id,public_id,state,base_data_revision,certified_data_revision,activated_at) VALUES(1,'00000000-0000-4000-8000-000000000001',1,0,0,CURRENT_TIMESTAMP(3));

INSERT INTO erp_aggregate_control(id,active_generation_id,data_revision) VALUES(1,1,0);

INSERT INTO erp_job_control(id,revision) VALUES(1,0);
