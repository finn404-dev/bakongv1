import pino from 'pino';
import { config, bakongAccounts } from '@bakong/config';
import { prisma, BakongAccount, AccountStatus } from '@bakong/database';
import { createPaymentQueue, PaymentCheckJobData, PaymentCheckJobResult } from '@bakong/queue';
import { BakongClient, BakongAPIError } from '@bakong/bakong-client';

// Logger setup
const logger = pino({
  level: config.LOG_LEVEL,
  redact: {
    paths: ['token', 'password', 'secret', 'apiKey', 'authorization', 'ACH_TOKEN'],
    censor: '**REDACTED**',
  },
});

// Queue instance
const queue = createPaymentQueue({
  redis: {
    host: config.REDIS_HOST,
    port: parseInt(config.REDIS_PORT, 10),
    password: config.REDIS_PASSWORD,
    db: parseInt(config.REDIS_DB, 10),
  },
  concurrency: parseInt(config.QUEUE_CONCURRENCY, 10),
  retries: parseInt(config.QUEUE_RETRIES, 10),
  backoffMs: parseInt(config.QUEUE_BACKOFF_MS, 10),
});

/**
 * Account Manager - Handles account selection and rate limiting
 */
class AccountManager {
  private accounts: Map<string, BakongAccount & { client: BakongClient }> = new Map();
  private cooldowns: Map<string, number> = new Map();

  async initialize(): Promise<void> {
    // Load accounts from database or initialize from config
    for (const accountConfig of bakongAccounts) {
      try {
        // Upsert account in database
        const account = await prisma.bakongAccount.upsert({
          where: { name: accountConfig.name },
          update: {
            token: accountConfig.token,
            dailyLimit: accountConfig.dailyLimit,
            rateLimitPerMin: accountConfig.rateLimitPerMin,
            enabled: accountConfig.enabled,
          },
          create: {
            name: accountConfig.name,
            accountId: accountConfig.accountId,
            token: accountConfig.token,
            dailyLimit: accountConfig.dailyLimit,
            rateLimitPerMin: accountConfig.rateLimitPerMin,
            enabled: accountConfig.enabled,
            resetAt: this.getNextResetTime(),
          },
        });

        // Create Bakong client for this account
        const client = new BakongClient(
          { accountId: account.accountId, token: account.token },
          {
            baseUrl: config.BAKONG_API_BASE_URL,
            timeout: parseInt(config.BAKONG_API_TIMEOUT_MS, 10),
          }
        );

        this.accounts.set(account.id, { ...account, client });
        logger.info({ accountId: account.id, name: account.name }, 'Account initialized');
      } catch (error) {
        logger.error({ error, accountName: accountConfig.name }, 'Failed to initialize account');
      }
    }
  }

  private getNextResetTime(): Date {
    const now = new Date();
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);
    tomorrow.setHours(0, 0, 0, 0);
    return tomorrow;
  }

  /**
   * Select the best available account for making a request
   * Uses fair scheduling based on remaining quota and health
   */
  async selectAccount(): Promise<{ account: BakongAccount; client: BakongClient } | null> {
    const now = new Date();
    
    // Refresh account data from database
    const dbAccounts = await prisma.bakongAccount.findMany({
      where: {
        enabled: true,
        status: {
          in: ['ACTIVE', 'COOLDOWN'],
        },
      },
    });

    // Update local accounts with latest DB data
    for (const dbAccount of dbAccounts) {
      const existing = this.accounts.get(dbAccount.id);
      if (existing) {
        existing.requestsToday = dbAccount.requestsToday;
        existing.status = dbAccount.status;
        existing.resetAt = dbAccount.resetAt;
      }
    }

    // Check for daily reset
    for (const [id, account] of this.accounts) {
      if (now >= account.resetAt) {
        await prisma.bakongAccount.update({
          where: { id },
          data: {
            requestsToday: 0,
            requestsInMin: 0,
            lastMinReset: now,
            resetAt: this.getNextResetTime(),
            status: 'ACTIVE',
          },
        });
        account.requestsToday = 0;
        account.requestsInMin = 0;
        account.lastMinReset = now;
        account.resetAt = this.getNextResetTime();
        account.status = 'ACTIVE' as AccountStatus;
      }
    }

    // Filter available accounts
    const availableAccounts: Array<BakongAccount & { client: BakongClient; score: number }> = [];

    for (const [id, account] of this.accounts) {
      // Skip disabled accounts
      if (!account.enabled) continue;

      // Skip exhausted accounts
      if (account.status === 'EXHAUSTED') continue;

      // Check cooldown
      const cooldownEnd = this.cooldowns.get(id);
      if (cooldownEnd && now.getTime() < cooldownEnd) continue;

      // Check daily limit
      if (account.requestsToday >= account.dailyLimit) {
        await this.markAccountExhausted(id);
        continue;
      }

      // Check per-minute rate limit
      const minutesSinceReset = Math.floor(
        (now.getTime() - account.lastMinReset.getTime()) / 60000
      );
      if (minutesSinceReset >= 1) {
        await prisma.bakongAccount.update({
          where: { id },
          data: {
            requestsInMin: 0,
            lastMinReset: now,
          },
        });
        account.requestsInMin = 0;
        account.lastMinReset = now;
      }

      if (account.requestsInMin >= account.rateLimitPerMin) {
        // Set cooldown for 1 minute
        this.cooldowns.set(id, now.getTime() + 60000);
        continue;
      }

      // Calculate score for fair scheduling (higher is better)
      const remainingQuota = account.dailyLimit - account.requestsToday;
      const quotaScore = remainingQuota / account.dailyLimit;
      const healthScore = account.totalFailures > 0 
        ? 1 / (1 + Number(account.totalFailures)) 
        : 1;
      
      const score = quotaScore * 0.7 + healthScore * 0.3;

      availableAccounts.push({ ...account, score });
    }

    if (availableAccounts.length === 0) {
      return null;
    }

    // Sort by score (descending) and pick the best
    availableAccounts.sort((a, b) => b.score - a.score);
    const selected = availableAccounts[0];

    logger.info(
      { accountId: selected.id, name: selected.name, score: selected.score },
      'Selected account for request'
    );

    return { account: selected, client: selected.client };
  }

  async markAccountExhausted(accountId: string): Promise<void> {
    await prisma.bakongAccount.update({
      where: { id: accountId },
      data: { status: 'EXHAUSTED' },
    });
    
    const account = this.accounts.get(accountId);
    if (account) {
      account.status = 'EXHAUSTED' as AccountStatus;
    }

    // Log rate limit event
    await prisma.rateLimitEvent.create({
      data: {
        bakongAccountId: accountId,
        eventType: 'DAILY_LIMIT_EXHAUSTED',
        limitType: 'DAILY',
        currentValue: account?.requestsToday || 0,
        maxValue: account?.dailyLimit || 0,
        resetAt: account?.resetAt,
      },
    });

    logger.warn({ accountId }, 'Account exhausted daily limit');
  }

  async incrementUsage(accountId: string, isSuccess: boolean): Promise<void> {
    const account = this.accounts.get(accountId);
    if (!account) return;

    const updates: any = {
      requestsToday: { increment: 1 },
      requestsInMin: { increment: 1 },
      totalRequests: { increment: BigInt(1) },
      lastRequestAt: new Date(),
    };

    if (!isSuccess) {
      updates.totalFailures = { increment: BigInt(1) };
    }

    await prisma.bakongAccount.update({
      where: { id: accountId },
      data: updates,
    });

    account.requestsToday += 1;
    account.requestsInMin += 1;
    if (!isSuccess) {
      account.totalFailures += BigInt(1);
    }
  }

  async setCooldown(accountId: string, durationMs: number): Promise<void> {
    this.cooldowns.set(accountId, Date.now() + durationMs);
    
    await prisma.bakongAccount.update({
      where: { id: accountId },
      data: { status: 'COOLDOWN' },
    });

    logger.info({ accountId, durationMs }, 'Account set to cooldown');
  }

  clearCooldown(accountId: string): void {
    this.cooldowns.delete(accountId);
  }
}

const accountManager = new AccountManager();

/**
 * Process payment check job
 */
async function processPaymentCheck(
  job: any
): Promise<PaymentCheckJobResult> {
  const startTime = Date.now();
  const data = job.data as PaymentCheckJobData;

  logger.info({ jobId: job.id, reference: data.reference }, 'Processing payment check');

  try {
    // Select an available account
    const accountInfo = await accountManager.selectAccount();
    
    if (!accountInfo) {
      logger.warn('No available accounts for payment verification');
      
      // Log failed request
      await prisma.failedRequest.create({
        data: {
          endpoint: '/transaction/query',
          method: 'POST',
          errorCode: 'NO_AVAILABLE_ACCOUNTS',
          errorMessage: 'All accounts are unavailable or rate limited',
          requestBody: { md5: data.md5, reference: data.reference } as any,
          retryCount: job.attemptsMade,
          willRetryAt: new Date(Date.now() + 60000),
        },
      });

      throw new Error('No available accounts for payment verification');
    }

    const { account, client } = accountInfo;

    try {
      // Call Bakong API
      const response = await client.verifyPayment({
        md5: data.md5,
        amount: data.amount,
        currency: data.currency,
      });

      const responseTime = Date.now() - startTime;

      // Log API usage
      await prisma.apiUsageLog.create({
        data: {
          bakongAccountId: account.id,
          endpoint: '/transaction/query',
          method: 'POST',
          statusCode: 200,
          responseTime,
          requestId: job.id,
        },
      });

      // Increment usage
      await accountManager.incrementUsage(account.id, true);
      accountManager.clearCooldown(account.id);

      // Determine payment status
      const status = response.Status === 1 ? 'PAID' : 'UNPAID';

      const result: PaymentCheckJobResult = {
        success: status === 'PAID',
        status,
        transactionId: response.TransactionId,
        amount: response.Amount || data.amount,
        currency: response.Currency || data.currency,
        reference: data.reference,
        bakongAccountId: account.id,
        responseTime,
      };

      logger.info(
        { jobId: job.id, reference: data.reference, status, transactionId: response.TransactionId },
        'Payment check completed successfully'
      );

      return result;
    } catch (error) {
      const responseTime = Date.now() - startTime;

      // Increment failure count
      await accountManager.incrementUsage(account.id, false);

      if (error instanceof BakongAPIError) {
        // Handle specific error codes
        if (error.statusCode === 429) {
          // Rate limit - set cooldown
          const retryAfter = 60000; // Default 1 minute
          await accountManager.setCooldown(account.id, retryAfter);

          // Log rate limit event
          await prisma.rateLimitEvent.create({
            data: {
              bakongAccountId: account.id,
              eventType: 'RATE_LIMITED',
              limitType: 'API',
              currentValue: account.requestsInMin,
              maxValue: account.rateLimitPerMin,
              resetAt: new Date(Date.now() + retryAfter),
            },
          });

          throw error; // Will be retried
        }

        if (error.statusCode >= 500) {
          // Server error - might be temporary
          await prisma.failedRequest.create({
            data: {
              bakongAccountId: account.id,
              endpoint: '/transaction/query',
              method: 'POST',
              errorCode: `HTTP_${error.statusCode}`,
              errorMessage: error.message,
              requestBody: { md5: data.md5, reference: data.reference } as any,
              responseBody: error.responseBody as any,
              retryCount: job.attemptsMade,
              willRetryAt: new Date(Date.now() + 30000),
            },
          });

          throw error; // Will be retried
        }

        // Other errors (4xx) - don't retry
        await prisma.failedRequest.create({
          data: {
            bakongAccountId: account.id,
            endpoint: '/transaction/query',
            method: 'POST',
            errorCode: `HTTP_${error.statusCode}`,
            errorMessage: error.message,
            requestBody: { md5: data.md5, reference: data.reference } as any,
            responseBody: error.responseBody as any,
            retryCount: job.attemptsMade,
            isResolved: false,
          },
        });

        // Log API usage
        await prisma.apiUsageLog.create({
          data: {
            bakongAccountId: account.id,
            endpoint: '/transaction/query',
            method: 'POST',
            statusCode: error.statusCode,
            responseTime,
            requestId: job.id,
          },
        });

        return {
          success: false,
          status: 'FAILED',
          amount: data.amount,
          currency: data.currency,
          reference: data.reference,
          bakongAccountId: account.id,
          responseTime,
        };
      }

      throw error;
    }
  } catch (error) {
    logger.error({ jobId: job.id, error }, 'Payment check failed');
    throw error;
  }
}

// Initialize and start worker
async function main() {
  try {
    // Initialize account manager
    await accountManager.initialize();

    // Create worker
    queue.createWorker(processPaymentCheck, parseInt(config.QUEUE_CONCURRENCY, 10));

    logger.info('Worker started successfully');

    // Handle graceful shutdown
    process.on('SIGTERM', async () => {
      logger.info('Received SIGTERM, shutting down gracefully');
      await queue.close();
      await prisma.$disconnect();
      process.exit(0);
    });

    process.on('SIGINT', async () => {
      logger.info('Received SIGINT, shutting down gracefully');
      await queue.close();
      await prisma.$disconnect();
      process.exit(0);
    });
  } catch (error) {
    logger.error({ error }, 'Failed to start worker');
    process.exit(1);
  }
}

main();
