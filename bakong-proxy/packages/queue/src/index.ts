import { Queue, Worker, Job, QueueEvents, RedisConnection } from 'bullmq';
import IORedis from 'ioredis';
import { v4 as uuidv4 } from 'uuid';

export interface PaymentCheckJobData {
  id: string;
  reference: string;
  md5: string;
  amount: number;
  currency: string;
  idempotencyKey?: string;
  accountId?: string;
  retryCount: number;
  createdAt: number;
}

export interface PaymentCheckJobResult {
  success: boolean;
  status: string;
  transactionId?: string;
  amount: number;
  currency: string;
  reference: string;
  bakongAccountId?: string;
  responseTime: number;
}

export interface QueueConfig {
  redis: {
    host: string;
    port: number;
    password?: string;
    db: number;
  };
  concurrency: number;
  retries: number;
  backoffMs: number;
}

export class PaymentQueue {
  private queue: Queue<PaymentCheckJobData, PaymentCheckJobResult>;
  private worker: Worker<PaymentCheckJobData, PaymentCheckJobResult> | null = null;
  private queueEvents: QueueEvents;
  private connection: RedisConnection;

  constructor(config: QueueConfig) {
    const connection = new IORedis({
      host: config.redis.host,
      port: config.redis.port,
      password: config.redis.password,
      db: config.redis.db,
      maxRetriesPerRequest: null,
    });

    this.connection = connection;

    this.queue = new Queue<PaymentCheckJobData, PaymentCheckJobResult>('payment-checks', {
      connection,
      defaultJobOptions: {
        attempts: config.retries,
        backoff: {
          type: 'exponential',
          delay: config.backoffMs,
        },
        removeOnComplete: {
          age: 3600, // Keep completed jobs for 1 hour
        },
        removeOnFail: {
          age: 86400, // Keep failed jobs for 24 hours
        },
      },
    });

    this.queueEvents = new QueueEvents('payment-checks', { connection });
  }

  /**
   * Add a payment check job to the queue
   */
  async addPaymentCheck(data: Omit<PaymentCheckJobData, 'id' | 'createdAt' | 'retryCount'>): Promise<Job<PaymentCheckJobData, PaymentCheckJobResult>> {
    const jobId = data.idempotencyKey || uuidv4();
    
    // Check if job already exists (idempotency)
    const existingJob = await this.queue.getJob(jobId);
    if (existingJob) {
      return existingJob;
    }

    return this.queue.add(
      'payment-check',
      {
        ...data,
        id: uuidv4(),
        retryCount: 0,
        createdAt: Date.now(),
      },
      {
        jobId,
        deduplication: {
          id: jobId,
          ttl: 60000, // 1 minute deduplication window
        },
      }
    );
  }

  /**
   * Create a worker to process payment check jobs
   */
  createWorker(
    processor: (job: Job<PaymentCheckJobData, PaymentCheckJobResult>) => Promise<PaymentCheckJobResult>,
    concurrency: number = 10
  ): void {
    this.worker = new Worker<PaymentCheckJobData, PaymentCheckJobResult>(
      'payment-checks',
      processor,
      {
        connection: this.connection,
        concurrency,
      }
    );

    this.worker.on('completed', (job, result) => {
      console.log(`Job ${job.id} completed with result:`, result);
    });

    this.worker.on('failed', (job, error) => {
      console.error(`Job ${job?.id} failed:`, error.message);
    });

    this.worker.on('error', (error) => {
      console.error('Worker error:', error);
    });
  }

  /**
   * Get queue statistics
   */
  async getStats(): Promise<{
    waiting: number;
    active: number;
    completed: number;
    failed: number;
    delayed: number;
    paused: number;
  }> {
    const [waiting, active, completed, failed, delayed, paused] = await Promise.all([
      this.queue.getWaitingCount(),
      this.queue.getActiveCount(),
      this.queue.getCompletedCount(),
      this.queue.getFailedCount(),
      this.queue.getDelayedCount(),
      this.queue.getPausedCount(),
    ]);

    return { waiting, active, completed, failed, delayed, paused };
  }

  /**
   * Get failed jobs
   */
  async getFailedJobs(start = 0, end = 100): Promise<Job<PaymentCheckJobData, PaymentCheckJobResult>[]> {
    return this.queue.getFailed(start, end);
  }

  /**
   * Retry a failed job
   */
  async retryFailedJob(jobId: string): Promise<void> {
    const job = await this.queue.getJob(jobId);
    if (job) {
      await job.retry();
    }
  }

  /**
   * Drain the queue (for maintenance)
   */
  async drain(): Promise<void> {
    await this.queue.drain();
  }

  /**
   * Pause the queue
   */
  async pause(): Promise<void> {
    await this.queue.pause();
  }

  /**
   * Resume the queue
   */
  async resume(): Promise<void> {
    await this.queue.resume();
  }

  /**
   * Close the queue and worker
   */
  async close(): Promise<void> {
    if (this.worker) {
      await this.worker.close();
    }
    await this.queueEvents.close();
    await this.queue.close();
    await this.connection.quit();
  }

  /**
   * Get the underlying queue instance
   */
  getQueue(): Queue<PaymentCheckJobData, PaymentCheckJobResult> {
    return this.queue;
  }

  /**
   * Subscribe to queue events
   */
  onWaiting(callback: (jobId: string) => void): void {
    this.queueEvents.on('waiting', ({ jobId }) => callback(jobId));
  }

  onCompleted(callback: (job: Job<PaymentCheckJobData, PaymentCheckJobResult>, result: PaymentCheckJobResult) => void): void {
    this.queueEvents.on('completed', ({ jobId, returnvalue }) => {
      // Note: returnvalue might be null depending on BullMQ version
      callback({ id: jobId } as Job<PaymentCheckJobData, PaymentCheckJobResult>, returnvalue as PaymentCheckJobResult);
    });
  }

  onFailed(callback: (job: Job<PaymentCheckJobData, PaymentCheckJobResult>, failedReason: string) => void): void {
    this.queueEvents.on('failed', ({ jobId, failedReason }) => {
      callback({ id: jobId } as Job<PaymentCheckJobData, PaymentCheckJobResult>, failedReason);
    });
  }
}

/**
 * Create a payment queue instance
 */
export function createPaymentQueue(config: QueueConfig): PaymentQueue {
  return new PaymentQueue(config);
}
