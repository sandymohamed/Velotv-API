CREATE TABLE velotv_testing_campaigns (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(120) NOT NULL,
  description VARCHAR(1000) NOT NULL DEFAULT '',
  starts_at DATETIME NOT NULL,
  ends_at DATETIME NOT NULL,
  max_devices INT UNSIGNED NOT NULL DEFAULT 20,
  auto_enrollment TINYINT(1) NOT NULL DEFAULT 1,
  auto_activation TINYINT(1) NOT NULL DEFAULT 1,
  detailed_tracking TINYINT(1) NOT NULL DEFAULT 1,
  default_demo_playlist_id BIGINT UNSIGNED NULL,
  status ENUM('draft','active','paused','completed') NOT NULL DEFAULT 'draft',
  created_by BIGINT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_testing_campaign_status_dates (status, starts_at, ends_at)
) ENGINE=InnoDB;

CREATE TABLE velotv_testing_campaign_windows (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  campaign_id BIGINT UNSIGNED NOT NULL,
  starts_at DATETIME NOT NULL,
  ends_at DATETIME NOT NULL,
  reason VARCHAR(500) NOT NULL DEFAULT '',
  created_by BIGINT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_testing_windows_campaign (campaign_id, starts_at),
  CONSTRAINT fk_testing_windows_campaign FOREIGN KEY (campaign_id) REFERENCES velotv_testing_campaigns(id)
) ENGINE=InnoDB;

CREATE TABLE velotv_testing_devices (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  campaign_id BIGINT UNSIGNED NOT NULL,
  device_digest CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  device_type INT NOT NULL DEFAULT 1,
  app_version VARCHAR(40) NOT NULL DEFAULT '',
  platform VARCHAR(30) NOT NULL DEFAULT 'android',
  status ENUM('pending','active','rejected','completed') NOT NULL DEFAULT 'pending',
  enrolled_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  approved_at DATETIME NULL,
  last_seen_at DATETIME NULL,
  last_playlist_version INT UNSIGNED NULL,
  last_playback_at DATETIME NULL,
  last_error_at DATETIME NULL,
  notes VARCHAR(1000) NOT NULL DEFAULT '',
  PRIMARY KEY (id),
  UNIQUE KEY uq_testing_device_campaign (campaign_id, device_digest),
  KEY idx_testing_devices_status_seen (campaign_id, status, last_seen_at),
  CONSTRAINT fk_testing_devices_campaign FOREIGN KEY (campaign_id) REFERENCES velotv_testing_campaigns(id)
) ENGINE=InnoDB;

CREATE TABLE velotv_testing_daily_activity (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  campaign_id BIGINT UNSIGNED NOT NULL,
  testing_device_id BIGINT UNSIGNED NOT NULL,
  activity_date DATE NOT NULL,
  app_opened TINYINT(1) NOT NULL DEFAULT 0,
  playlist_loaded TINYINT(1) NOT NULL DEFAULT 0,
  live_opened TINYINT(1) NOT NULL DEFAULT 0,
  movies_opened TINYINT(1) NOT NULL DEFAULT 0,
  series_opened TINYINT(1) NOT NULL DEFAULT 0,
  playlist_sync_completed TINYINT(1) NOT NULL DEFAULT 0,
  playback_started TINYINT(1) NOT NULL DEFAULT 0,
  playback_completed TINYINT(1) NOT NULL DEFAULT 0,
  playback_errors INT UNSIGNED NOT NULL DEFAULT 0,
  last_event_at DATETIME NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_testing_daily_device_date (testing_device_id, activity_date),
  KEY idx_testing_daily_campaign_date (campaign_id, activity_date),
  CONSTRAINT fk_testing_daily_campaign FOREIGN KEY (campaign_id) REFERENCES velotv_testing_campaigns(id),
  CONSTRAINT fk_testing_daily_device FOREIGN KEY (testing_device_id) REFERENCES velotv_testing_devices(id)
) ENGINE=InnoDB;

CREATE TABLE velotv_testing_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  testing_device_id BIGINT UNSIGNED NOT NULL,
  event_uuid CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  event_type VARCHAR(50) NOT NULL,
  event_data JSON NULL,
  occurred_at DATETIME NOT NULL,
  received_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_testing_event_uuid (testing_device_id, event_uuid),
  KEY idx_testing_events_device_time (testing_device_id, occurred_at),
  KEY idx_testing_events_type_time (event_type, occurred_at),
  CONSTRAINT fk_testing_events_device FOREIGN KEY (testing_device_id) REFERENCES velotv_testing_devices(id)
) ENGINE=InnoDB;

CREATE TABLE velotv_testing_demo_playlists (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  name VARCHAR(120) NOT NULL,
  description VARCHAR(500) NOT NULL DEFAULT '',
  playlist_json JSON NOT NULL,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  status ENUM('draft','published','archived') NOT NULL DEFAULT 'draft',
  created_by BIGINT NOT NULL,
  updated_by BIGINT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_testing_playlists_status (status, updated_at)
) ENGINE=InnoDB;

CREATE TABLE velotv_testing_playlist_versions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  playlist_id BIGINT UNSIGNED NOT NULL,
  version INT UNSIGNED NOT NULL,
  playlist_json JSON NOT NULL,
  change_note VARCHAR(500) NOT NULL DEFAULT '',
  created_by BIGINT NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_testing_playlist_version (playlist_id, version),
  CONSTRAINT fk_testing_playlist_versions_playlist FOREIGN KEY (playlist_id) REFERENCES velotv_testing_demo_playlists(id)
) ENGINE=InnoDB;

CREATE TABLE velotv_testing_feedback (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  testing_device_id BIGINT UNSIGNED NOT NULL,
  category ENUM('bug','playback','playlist','performance','ui','other') NOT NULL DEFAULT 'other',
  title VARCHAR(160) NOT NULL,
  description TEXT NOT NULL,
  severity ENUM('low','normal','high','critical') NOT NULL DEFAULT 'normal',
  status ENUM('new','investigating','fixed','wont_fix') NOT NULL DEFAULT 'new',
  fixed_version VARCHAR(40) NULL,
  admin_response VARCHAR(2000) NOT NULL DEFAULT '',
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_testing_feedback_status (status, created_at),
  CONSTRAINT fk_testing_feedback_device FOREIGN KEY (testing_device_id) REFERENCES velotv_testing_devices(id)
) ENGINE=InnoDB;
