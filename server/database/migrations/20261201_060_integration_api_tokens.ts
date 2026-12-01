import type { PoolConnection } from 'mysql2/promise';

/**
 * Миграция: именованные API-токены для внешних систем и журнал обращений.
 * Дата: 2026-12-01
 *
 * integration_api_tokens — токены входящих запросов к /api/integration/*.
 *   Сам токен не хранится: только SHA-256 и первые символы для опознания.
 * integration_api_logs — кто, когда, откуда и с каким результатом обращался.
 */

export const up = async (connection: PoolConnection): Promise<void> => {
  await connection.query(`
    CREATE TABLE IF NOT EXISTS integration_api_tokens (
      id VARCHAR(191) PRIMARY KEY,
      name VARCHAR(100) NOT NULL,
      description VARCHAR(500) NULL,
      token_hash CHAR(64) NOT NULL,
      token_prefix VARCHAR(16) NOT NULL,
      scopes VARCHAR(255) NOT NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      expires_at DATETIME(3) NULL,
      ip_whitelist TEXT NULL,
      created_by VARCHAR(191) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      last_used_at DATETIME(3) NULL,
      last_used_ip VARCHAR(64) NULL,
      use_count INT UNSIGNED NOT NULL DEFAULT 0,
      UNIQUE KEY uq_iat_hash (token_hash)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  await connection.query(`
    CREATE TABLE IF NOT EXISTS integration_api_logs (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      token_id VARCHAR(191) NULL,
      token_name VARCHAR(100) NULL,
      method VARCHAR(10) NOT NULL,
      path VARCHAR(500) NOT NULL,
      ip VARCHAR(64) NULL,
      result VARCHAR(20) NOT NULL,
      at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      INDEX idx_ial_at (at),
      INDEX idx_ial_token (token_id, at),
      INDEX idx_ial_result (result, at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);
};

export const down = async (connection: PoolConnection): Promise<void> => {
  await connection.query('DROP TABLE IF EXISTS integration_api_logs');
  await connection.query('DROP TABLE IF EXISTS integration_api_tokens');
};

export const description = 'integration_api_tokens и integration_api_logs: токены внешних систем';
