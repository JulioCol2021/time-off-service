export interface AppConfig {
  port: number;
  databasePath: string;
  hcm: {
    baseUrl: string;
    timeoutMs: number;
    maxRetries: number;
  };
}

/**
 * Centralised, typed configuration loaded from environment variables.
 * Defaults are chosen so the service boots locally against the bundled mock HCM.
 */
export default (): AppConfig => ({
  port: parseInt(process.env.PORT ?? '3000', 10),
  databasePath: process.env.DATABASE_PATH ?? './data/time-off.sqlite',
  hcm: {
    baseUrl: process.env.HCM_BASE_URL ?? 'http://localhost:4000',
    timeoutMs: parseInt(process.env.HCM_TIMEOUT_MS ?? '3000', 10),
    maxRetries: parseInt(process.env.HCM_MAX_RETRIES ?? '2', 10),
  },
});
