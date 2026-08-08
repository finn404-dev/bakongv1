# Bakong Payment Verification Proxy API

A production-ready centralized backend proxy for securely communicating with the official Bakong API. This system manages multiple authorized Bakong API accounts, enforces rate limits, provides request queuing, and includes a real-time admin dashboard.

## Architecture

```
My Website / Checkout
        ↓
Bakong Proxy API (Fastify)
        ↓
Request Queue (Redis + BullMQ)
        ↓
Account Manager
   ┌────┼────┐
   ↓    ↓    ↓
Account 1  Account 2 ... Account N
   ↓    ↓    ↓
Bakong Official API
```

## Features

- **Multiple Bakong Accounts**: Configure and manage multiple authorized Bakong API accounts
- **Rate Limiting**: Enforce official Bakong API limits per account
- **Request Queue**: Redis + BullMQ for reliable job processing
- **Idempotency**: Prevent duplicate payment checks
- **Caching**: Cache verified transaction results
- **Fair Scheduling**: Intelligent account selection based on quota and health
- **Admin Dashboard**: Real-time monitoring with Next.js
- **Security**: API key authentication, secret redaction, input validation
- **Audit Logging**: Complete audit trail of all operations

## Tech Stack

### Backend
- Node.js + TypeScript
- Fastify (API framework)
- Prisma + PostgreSQL (Database)
- Redis + BullMQ (Queue)
- Pino (Logging)
- Zod (Validation)

### Frontend (Admin Dashboard)
- Next.js 14
- React 18
- Tailwind CSS
- SWR (Data fetching)

### Infrastructure
- Docker + Docker Compose

## Project Structure

```
bakong-proxy/
├── apps/
│   ├── api/          # Fastify API server
│   ├── worker/       # Queue worker processor
│   └── admin/        # Next.js admin dashboard
├── packages/
│   ├── database/     # Prisma schema and client
│   ├── bakong-client/# Bakong API client
│   ├── queue/        # BullMQ queue configuration
│   └── config/       # Configuration management
├── prisma/
│   └── schema.prisma # Database schema
├── docker-compose.yml
├── Dockerfile
├── .env.example
└── README.md
```

## Quick Start

### Prerequisites
- Node.js 20+
- Docker & Docker Compose
- npm or pnpm

### 1. Clone and Setup

```bash
cd bakong-proxy
cp .env.example .env
```

### 2. Configure Environment Variables

Edit `.env` and set:
- `API_KEY`: Your secure API key (min 16 chars)
- `JWT_SECRET`: Your JWT secret (min 32 chars)
- `BAKONG_ACCOUNT_1_TOKEN`: Your Bakong API token
- Add more accounts as needed

### 3. Start with Docker

```bash
docker-compose up -d
```

This starts:
- PostgreSQL database
- Redis
- API server (port 3000)
- Worker processor
- Admin dashboard (port 3001)

### 4. Run Database Migrations

```bash
docker exec bakong-api npx prisma migrate deploy
```

## Local Development

### Install Dependencies

```bash
npm install
```

### Generate Prisma Client

```bash
npm run db:generate
```

### Run Migrations

```bash
npm run db:migrate
```

### Start Services

```bash
# Terminal 1: API Server
npm run dev:api

# Terminal 2: Worker
npm run dev:worker

# Terminal 3: Admin Dashboard
npm run dev:admin
```

## API Usage

### Payment Verification

**Endpoint:** `POST /api/payment/check`

**Headers:**
```
X-API-Key: your_api_key
Idempotency-Key: optional_unique_key
```

**Request:**
```json
{
  "md5": "payment-md5-hash",
  "amount": 10.00,
  "currency": "USD",
  "reference": "ORDER-12345"
}
```

**Response:**
```json
{
  "success": true,
  "status": "PAID",
  "reference": "ORDER-12345",
  "transactionId": "BAKONG-TXN-ID",
  "amount": 10.00,
  "currency": "USD"
}
```

### Health Check

**Endpoint:** `GET /health`

**Response:**
```json
{
  "status": "healthy",
  "timestamp": "2024-01-01T00:00:00.000Z",
  "version": "1.0.0"
}
```

### Admin Stats

**Endpoint:** `GET /api/admin/stats`

Returns dashboard statistics including:
- Total requests today
- Successful/failed payments
- Queue size
- Account status and remaining quotas
- Average response time

## Admin Dashboard

Access the admin dashboard at `http://localhost:3001`

Features:
- Real-time request statistics
- Account status monitoring
- Queue size visualization
- Rate limit event tracking
- Response time metrics

## Security

### Authentication
All API endpoints require an `X-API-Key` header.

### Secret Management
- Tokens are never logged (redacted by Pino)
- Secrets stored in environment variables
- No tokens exposed to frontend

### Input Validation
All requests validated with Zod schemas.

### Rate Limiting
The proxy itself can be rate-limited to prevent abuse.

## Rate Limit Compliance

This system strictly respects Bakong API rate limits:
- Per-account daily limits
- Per-minute rate limits
- Automatic cooldown when limits reached
- Fair scheduling across accounts
- **No attempt to circumvent official limits**

Each account must have proper authorization from Bakong.

## Error Handling

| Code | Meaning |
|------|---------|
| 400 | Invalid request |
| 401 | Authentication failure |
| 403 | Authorization failure |
| 404 | Transaction not found |
| 429 | Rate limit exceeded |
| 500 | Internal error |
| 502 | Bakong upstream error |
| 503 | Temporarily unavailable |

## Database Schema

Key tables:
- `BakongAccount`: Account credentials and usage tracking
- `PaymentCheck`: Payment verification records
- `ApiUsageLog`: API call logs
- `FailedRequest`: Failed request tracking
- `AuditLog`: Audit trail
- `RateLimitEvent`: Rate limit events

## Monitoring

### Logs
Logs are output in JSON format with sensitive data redacted.

### Metrics
Track via the admin dashboard:
- Request volume
- Success/failure rates
- Queue depth
- Account utilization
- Response times

## Production Deployment

### Environment Variables
Set all required variables in your production environment.

### Database
Ensure PostgreSQL is properly backed up.

### Redis
Configure Redis persistence for durability.

### Scaling
- Multiple worker instances can run concurrently
- API can be horizontally scaled
- Redis cluster for high availability

## Troubleshooting

### Queue Backlog
If jobs accumulate:
1. Check worker logs
2. Verify Bakong API connectivity
3. Increase worker concurrency

### Rate Limit Issues
If accounts frequently hit limits:
1. Add more authorized accounts
2. Reduce request volume
3. Check for inefficient retry logic

### Database Connection
Ensure DATABASE_URL is correct and PostgreSQL is running.

## License

MIT

## Disclaimer

This proxy is designed to work with officially authorized Bakong API accounts only. Users must comply with Bakong's terms of service and API usage policies. Do not use this software to circumvent API restrictions or access unauthorized services.
