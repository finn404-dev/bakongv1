import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const bakongAccountSchema = z.object({
  name: z.string(),
  accountId: z.string(),
  token: z.string(),
  enabled: z.boolean().default(true),
  dailyLimit: z.number().int().positive().default(1000),
  rateLimitPerMin: z.number().int().positive().default(60),
});

export type BakongAccountConfig = z.infer<typeof bakongAccountSchema>;

const configSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  
  // Server
  PORT: z.string().default('3000'),
  HOST: z.string().default('0.0.0.0'),
  
  // Database
  DATABASE_URL: z.string().url(),
  
  // Redis
  REDIS_HOST: z.string().default('localhost'),
  REDIS_PORT: z.string().default('6379'),
  REDIS_PASSWORD: z.string().optional(),
  REDIS_DB: z.string().default('0'),
  
  // API Authentication
  API_KEY: z.string().min(16),
  JWT_SECRET: z.string().min(32),
  
  // Rate limiting for proxy itself
  PROXY_RATE_LIMIT_WINDOW_MS: z.string().default('60000'),
  PROXY_RATE_LIMIT_MAX_REQUESTS: z.string().default('100'),
  
  // Cache
  CACHE_TTL_SECONDS: z.string().default('300'),
  
  // Queue
  QUEUE_CONCURRENCY: z.string().default('10'),
  QUEUE_RETRIES: z.string().default('3'),
  QUEUE_BACKOFF_MS: z.string().default('5000'),
  
  // Bakong API
  BAKONG_API_BASE_URL: z.string().default('https://api-bakong.nbc.org.kh'),
  BAKONG_API_TIMEOUT_MS: z.string().default('30000'),
  
  // Logging
  LOG_LEVEL: z.string().default('info'),
  
  // Security
  CORS_ORIGIN: z.string().default('*'),
});

export type Config = z.infer<typeof configSchema>;

function loadBakongAccounts(): BakongAccountConfig[] {
  const accounts: BakongAccountConfig[] = [];
  let index = 1;
  
  while (true) {
    const tokenVar = `BAKONG_ACCOUNT_${index}_TOKEN`;
    const token = process.env[tokenVar];
    
    if (!token) {
      break;
    }
    
    try {
      const account = bakongAccountSchema.parse({
        name: process.env[`BAKONG_ACCOUNT_${index}_NAME`] || `Account ${index}`,
        accountId: process.env[`BAKONG_ACCOUNT_${index}_ID`] || `account-${index}`,
        token,
        enabled: process.env[`BAKONG_ACCOUNT_${index}_ENABLED`] !== 'false',
        dailyLimit: parseInt(process.env[`BAKONG_ACCOUNT_${index}_DAILY_LIMIT`] || '1000', 10),
        rateLimitPerMin: parseInt(process.env[`BAKONG_ACCOUNT_${index}_RATE_LIMIT`] || '60', 10),
      });
      
      accounts.push(account);
      index++;
    } catch (error) {
      console.error(`Invalid configuration for Bakong Account ${index}:`, error);
      index++;
    }
  }
  
  return accounts;
}

function validateConfig(): Config {
  try {
    const config = configSchema.parse({
      NODE_ENV: process.env.NODE_ENV,
      PORT: process.env.PORT,
      HOST: process.env.HOST,
      DATABASE_URL: process.env.DATABASE_URL,
      REDIS_HOST: process.env.REDIS_HOST,
      REDIS_PORT: process.env.REDIS_PORT,
      REDIS_PASSWORD: process.env.REDIS_PASSWORD,
      REDIS_DB: process.env.REDIS_DB,
      API_KEY: process.env.API_KEY,
      JWT_SECRET: process.env.JWT_SECRET,
      PROXY_RATE_LIMIT_WINDOW_MS: process.env.PROXY_RATE_LIMIT_WINDOW_MS,
      PROXY_RATE_LIMIT_MAX_REQUESTS: process.env.PROXY_RATE_LIMIT_MAX_REQUESTS,
      CACHE_TTL_SECONDS: process.env.CACHE_TTL_SECONDS,
      QUEUE_CONCURRENCY: process.env.QUEUE_CONCURRENCY,
      QUEUE_RETRIES: process.env.QUEUE_RETRIES,
      QUEUE_BACKOFF_MS: process.env.QUEUE_BACKOFF_MS,
      BAKONG_API_BASE_URL: process.env.BAKONG_API_BASE_URL,
      BAKONG_API_TIMEOUT_MS: process.env.BAKONG_API_TIMEOUT_MS,
      LOG_LEVEL: process.env.LOG_LEVEL,
      CORS_ORIGIN: process.env.CORS_ORIGIN,
    });
    
    return config;
  } catch (error) {
    if (error instanceof z.ZodError) {
      const missingVars = error.errors.map(e => e.path.join('.')).join(', ');
      throw new Error(`Missing or invalid environment variables: ${missingVars}`);
    }
    throw error;
  }
}

const config = validateConfig();
const bakongAccounts = loadBakongAccounts();

export { config, bakongAccounts, loadBakongAccounts };
export default config;
