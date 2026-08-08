import Fastify, { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import pino from 'pino';
import { config } from '@bakong/config';
import { prisma } from '@bakong/database';
import { createPaymentQueue, PaymentCheckJobData, PaymentCheckJobResult } from '@bakong/queue';
import { BakongClient, BakongAPIError } from '@bakong/bakong-client';
import { z } from 'zod';
import crypto from 'crypto';

// Logger setup
const logger = pino({
  level: config.LOG_LEVEL,
  redact: {
    paths: ['token', 'password', 'secret', 'apiKey', 'authorization', 'ACH_TOKEN'],
    censor: '**REDACTED**',
  },
});

// Fastify instance
const fastify = Fastify({
  logger,
  trustProxy: true,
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

// Request schemas
const PaymentCheckRequestSchema = z.object({
  md5: z.string().length(32, 'MD5 must be 32 characters'),
  amount: z.number().positive('Amount must be positive'),
  currency: z.string().length(3, 'Currency must be 3 characters'),
  reference: z.string().min(1, 'Reference is required'),
});

type PaymentCheckRequest = z.infer<typeof PaymentCheckRequestSchema>;

interface AuthenticatedRequest extends FastifyRequest {
  user?: {
    userId: string;
    role: string;
  };
}

// Middleware: API Key Authentication
fastify.addHook('preHandler', async (request: FastifyRequest, reply: FastifyReply) => {
  const apiKey = request.headers['x-api-key'] as string | undefined;
  
  // Skip auth for health check and docs
  if (request.url === '/health' || request.url.startsWith('/documentation')) {
    return;
  }
  
  if (!apiKey || apiKey !== config.API_KEY) {
    await reply.code(401).send({
      success: false,
      error: 'Unauthorized',
      message: 'Invalid or missing API key',
    });
  }
});

// Health check endpoint
fastify.get('/health', async () => {
  return {
    status: 'healthy',
    timestamp: new Date().toISOString(),
    version: '1.0.0',
  };
});

// Payment verification endpoint
fastify.post<{ Body: PaymentCheckRequest }>('/api/payment/check', {
  schema: {
    body: {
      type: 'object',
      required: ['md5', 'amount', 'currency', 'reference'],
      properties: {
        md5: { type: 'string', minLength: 32, maxLength: 32 },
        amount: { type: 'number', minimum: 0 },
        currency: { type: 'string', minLength: 3, maxLength: 3 },
        reference: { type: 'string', minLength: 1 },
      },
    },
  },
}, async (request: FastifyRequest<{ Body: PaymentCheckRequest }>, reply: FastifyReply) => {
  const startTime = Date.now();
  const idempotencyKey = request.headers['idempotency-key'] as string | undefined;
  
  try {
    // Validate request
    const validatedBody = PaymentCheckRequestSchema.parse(request.body);
    
    // Generate request hash for deduplication
    const requestHash = crypto
      .createHash('sha256')
      .update(`${validatedBody.md5}-${validatedBody.amount}-${validatedBody.currency}-${validatedBody.reference}`)
      .digest('hex');
    
    // Check for cached result in database
    const existingCheck = await prisma.paymentCheck.findFirst({
      where: {
        requestHash,
        status: 'PAID',
        cacheExpiresAt: {
          gt: new Date(),
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    });
    
    if (existingCheck && existingCheck.cachedResult) {
      logger.info({ requestHash }, 'Returning cached payment check result');
      
      await logAudit('PAYMENT_CHECK_CACHED', 'PaymentCheck', existingCheck.id, request.ip);
      
      return reply.send(existingCheck.cachedResult);
    }
    
    // Check for pending verification (prevent duplicate processing)
    const pendingCheck = await prisma.paymentCheck.findFirst({
      where: {
        requestHash,
        status: 'PENDING',
      },
    });
    
    if (pendingCheck) {
      logger.info({ requestHash, pendingId: pendingCheck.id }, 'Payment check already pending');
      
      // Return pending status or wait for completion
      return reply.code(202).send({
        success: false,
        status: 'PENDING',
        reference: validatedBody.reference,
        message: 'Payment verification in progress',
      });
    }
    
    // Create payment check record
    const paymentCheck = await prisma.paymentCheck.create({
      data: {
        reference: validatedBody.reference,
        md5: validatedBody.md5,
        amount: validatedBody.amount,
        currency: validatedBody.currency,
        requestHash,
        idempotencyKey,
        status: 'PENDING',
      },
    });
    
    // Add job to queue
    const job = await queue.addPaymentCheck({
      reference: validatedBody.reference,
      md5: validatedBody.md5,
      amount: validatedBody.amount,
      currency: validatedBody.currency,
      idempotencyKey,
    });
    
    logger.info({ jobId: job.id, requestHash }, 'Payment check job added to queue');
    
    // For synchronous response, wait for job completion (with timeout)
    const result = await waitForJobCompletion(job, 30000);
    
    if (result) {
      // Update payment check record
      await prisma.paymentCheck.update({
        where: { id: paymentCheck.id },
        data: {
          status: result.status as any,
          transactionId: result.transactionId,
          bakongAccountId: result.bakongAccountId,
          responseTime: result.responseTime,
          checkedAt: new Date(),
          cachedResult: result,
          cacheExpiresAt: new Date(Date.now() + parseInt(config.CACHE_TTL_SECONDS, 10) * 1000),
        },
      });
      
      await logAudit('PAYMENT_CHECK_COMPLETED', 'PaymentCheck', paymentCheck.id, request.ip);
      
      return reply.send(result);
    } else {
      // Job didn't complete in time
      return reply.code(202).send({
        success: false,
        status: 'PROCESSING',
        reference: validatedBody.reference,
        jobId: job.id,
        message: 'Payment verification is being processed. Please retry with the same idempotency key.',
      });
    }
  } catch (error) {
    logger.error({ error }, 'Payment check failed');
    
    if (error instanceof z.ZodError) {
      return reply.code(400).send({
        success: false,
        error: 'Validation Error',
        details: error.errors,
      });
    }
    
    await logAudit('PAYMENT_CHECK_FAILED', 'PaymentCheck', null, request.ip, { error: error instanceof Error ? error.message : 'Unknown error' });
    
    return reply.code(500).send({
      success: false,
      error: 'Internal Server Error',
      message: 'Failed to process payment verification',
    });
  }
});

// Admin endpoints for dashboard
fastify.get('/api/admin/stats', async (request: FastifyRequest, reply: FastifyReply) => {
  try {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    
    const [
      totalRequestsToday,
      successfulPayments,
      failedPayments,
      queueStats,
      accounts,
      rateLimitEvents,
    ] = await Promise.all([
      prisma.paymentCheck.count({
        where: {
          createdAt: { gte: today },
        },
      }),
      prisma.paymentCheck.count({
        where: {
          status: 'PAID',
          createdAt: { gte: today },
        },
      }),
      prisma.paymentCheck.count({
        where: {
          status: 'FAILED',
          createdAt: { gte: today },
        },
      }),
      queue.getStats(),
      prisma.bakongAccount.findMany({
        select: {
          id: true,
          name: true,
          accountId: true,
          enabled: true,
          status: true,
          dailyLimit: true,
          requestsToday: true,
          resetAt: true,
        },
      }),
      prisma.rateLimitEvent.count({
        where: {
          createdAt: { gte: today },
        },
      }),
    ]);
    
    const avgResponseTime = await prisma.paymentCheck.aggregate({
      where: {
        responseTime: { not: null },
        createdAt: { gte: today },
      },
      _avg: {
        responseTime: true,
      },
    });
    
    return reply.send({
      totalRequestsToday,
      successfulPayments,
      failedPayments,
      requestsRemaining: accounts.reduce((sum, acc) => sum + Math.max(0, acc.dailyLimit - acc.requestsToday), 0),
      accountStatus: accounts.map(acc => ({
        ...acc,
        remainingRequests: Math.max(0, acc.dailyLimit - acc.requestsToday),
      })),
      queueSize: queueStats.waiting,
      apiErrors: rateLimitEvents,
      averageResponseTime: Math.round(avgResponseTime._avg.responseTime || 0),
    });
  } catch (error) {
    logger.error({ error }, 'Failed to fetch admin stats');
    return reply.code(500).send({
      error: 'Failed to fetch statistics',
    });
  }
});

// Helper functions
async function waitForJobCompletion(
  job: any,
  timeout: number
): Promise<PaymentCheckJobResult | null> {
  const startTime = Date.now();
  
  while (Date.now() - startTime < timeout) {
    const jobState = await job.getState();
    
    if (jobState === 'completed') {
      return job.returnvalue as PaymentCheckJobResult;
    }
    
    if (jobState === 'failed') {
      throw new Error(`Job failed: ${job.failedReason}`);
    }
    
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  
  return null;
}

async function logAudit(
  action: string,
  entity: string | null,
  entityId: string | null,
  ipAddress: string | null,
  metadata?: Record<string, unknown>
): Promise<void> {
  try {
    await prisma.auditLog.create({
      data: {
        action,
        entity,
        entityId,
        ipAddress,
        userAgent: null,
        metadata: metadata || {},
      },
    });
  } catch (error) {
    logger.error({ error }, 'Failed to create audit log');
  }
}

// Start server
const start = async () => {
  try {
    await fastify.listen({
      port: parseInt(config.PORT, 10),
      host: config.HOST,
    });
    
    logger.info(`Server listening on http://${config.HOST}:${config.PORT}`);
  } catch (err) {
    fastify.log.error(err);
    process.exit(1);
  }
};

start();
