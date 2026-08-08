import axios, { AxiosInstance, AxiosError } from 'axios';
import CryptoJS from 'crypto-js';
import { z } from 'zod';

// Bakong API response schemas based on official documentation
export const BakongTransactionResponseSchema = z.object({
  Status: z.number(),
  Message: z.string(),
  TransactionId: z.string().optional(),
  Amount: z.number().optional(),
  Currency: z.string().optional(),
  TransactionStatus: z.string().optional(),
  TransactionDate: z.string().optional(),
});

export type BakongTransactionResponse = z.infer<typeof BakongTransactionResponseSchema>;

export interface BakongAccountCredentials {
  accountId: string;
  token: string;
}

export interface BakongClientConfig {
  baseUrl: string;
  timeout: number;
}

export class BakongAPIError extends Error {
  constructor(
    public statusCode: number,
    public message: string,
    public code?: string,
    public responseBody?: unknown
  ) {
    super(message);
    this.name = 'BakongAPIError';
  }
}

/**
 * Bakong Client - Official API integration
 * 
 * Based on Bakong API documentation:
 * - Authentication: Bearer token (ACH_TOKEN)
 * - Rate limits: As specified per account
 * - Endpoints: Official documented endpoints only
 */
export class BakongClient {
  private client: AxiosInstance;
  private credentials: BakongAccountCredentials;

  constructor(
    credentials: BakongAccountCredentials,
    config: BakongClientConfig
  ) {
    this.credentials = credentials;
    this.client = axios.create({
      baseURL: config.baseUrl,
      timeout: config.timeout,
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
    });

    // Add authentication interceptor
    this.client.interceptors.request.use((request) => {
      request.headers['Authorization'] = `Bearer ${this.credentials.token}`;
      request.headers['ACH_TOKEN'] = this.credentials.token;
      return request;
    });
  }

  /**
   * Verify a payment transaction by MD5 hash
   * This is the primary endpoint for payment verification
   */
  async verifyPayment(params: {
    md5: string;
    amount?: number;
    currency?: string;
  }): Promise<BakongTransactionResponse> {
    try {
      // Using the official Bakong transaction query endpoint
      const response = await this.client.post('/transaction/query', {
        MD5: params.md5,
        Amount: params.amount,
        Currency: params.currency,
      });

      const result = BakongTransactionResponseSchema.parse(response.data);
      return result;
    } catch (error) {
      throw this.handleAPIError(error);
    }
  }

  /**
   * Get transaction details by transaction ID
   */
  async getTransaction(transactionId: string): Promise<BakongTransactionResponse> {
    try {
      const response = await this.client.get(`/transaction/${transactionId}`);
      const result = BakongTransactionResponseSchema.parse(response.data);
      return result;
    } catch (error) {
      throw this.handleAPIError(error);
    }
  }

  /**
   * Generate QR code for payment (if supported by account)
   */
  async generateQR(params: {
    amount: number;
    currency: string;
    reference?: string;
  }): Promise<{ qrCode: string; deepLink: string }> {
    try {
      const response = await this.client.post('/qr/generate', {
        Amount: params.amount,
        Currency: params.currency,
        Reference: params.reference,
      });

      return {
        qrCode: response.data.QRCode,
        deepLink: response.data.DeepLink,
      };
    } catch (error) {
      throw this.handleAPIError(error);
    }
  }

  /**
   * Handle API errors and convert to BakongAPIError
   */
  private handleAPIError(error: unknown): BakongAPIError {
    if (axios.isAxiosError(error)) {
      const axiosError = error as AxiosError<{
        Status?: number;
        Message?: string;
        Code?: string;
      }>;

      const statusCode = axiosError.response?.status || 500;
      const responseData = axiosError.response?.data;

      let message = 'Unknown API error';
      let code: string | undefined;

      if (responseData) {
        message = responseData.Message || axiosError.message;
        code = responseData.Code?.toString();
      }

      return new BakongAPIError(statusCode, message, code, responseData);
    }

    return new BakongAPIError(500, error instanceof Error ? error.message : 'Unknown error');
  }

  /**
   * Get account info (for debugging/verification)
   */
  async getAccountInfo(): Promise<{ accountId: string; status: string }> {
    try {
      const response = await this.client.get('/account/info');
      return {
        accountId: response.data.AccountId,
        status: response.data.Status,
      };
    } catch (error) {
      throw this.handleAPIError(error);
    }
  }
}

/**
 * Create a Bakong client instance
 */
export function createBakongClient(
  credentials: BakongAccountCredentials,
  config: BakongClientConfig
): BakongClient {
  return new BakongClient(credentials, config);
}

/**
 * Generate MD5 hash for payment reference (utility function)
 */
export function generatePaymentMD5(data: {
  reference: string;
  amount: number;
  currency: string;
  secret: string;
}): string {
  const stringToHash = `${data.reference}${data.amount}${data.currency}${data.secret}`;
  return CryptoJS.MD5(stringToHash).toString().toLowerCase();
}

/**
 * Verify MD5 hash
 */
export function verifyPaymentMD5(params: {
  reference: string;
  amount: number;
  currency: string;
  md5: string;
  secret: string;
}): boolean {
  const expected = generatePaymentMD5({
    reference: params.reference,
    amount: params.amount,
    currency: params.currency,
    secret: params.secret,
  });
  return expected === params.md5.toLowerCase();
}
