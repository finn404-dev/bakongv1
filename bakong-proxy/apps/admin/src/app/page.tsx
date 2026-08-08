'use client';

import { useEffect, useState } from 'react';
import useSWR from 'swr';

interface DashboardStats {
  totalRequestsToday: number;
  successfulPayments: number;
  failedPayments: number;
  requestsRemaining: number;
  accountStatus: Array<{
    id: string;
    name: string;
    accountId: string;
    enabled: boolean;
    status: string;
    dailyLimit: number;
    requestsToday: number;
    remainingRequests: number;
    resetAt: string;
  }>;
  queueSize: number;
  apiErrors: number;
  averageResponseTime: number;
}

const fetcher = (url: string) =>
  fetch(url, {
    headers: {
      'X-API-Key': process.env.NEXT_PUBLIC_API_KEY || '',
    },
  }).then((res) => res.json());

export default function Dashboard() {
  const { data, error, isLoading, mutate } = useSWR<DashboardStats>(
    '/api/admin/stats',
    fetcher,
    { refreshInterval: 5000 }
  );

  if (error) {
    return (
      <div className="min-h-screen bg-gray-900 text-white flex items-center justify-center">
        <div className="text-center">
          <h1 className="text-2xl font-bold mb-4">Failed to load dashboard</h1>
          <p className="text-gray-400">{error.message}</p>
          <button
            onClick={() => mutate()}
            className="mt-4 px-4 py-2 bg-blue-600 rounded hover:bg-blue-700"
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  if (isLoading) {
    return (
      <div className="min-h-screen bg-gray-900 text-white flex items-center justify-center">
        <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-blue-500"></div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-900 text-white p-8">
      <div className="max-w-7xl mx-auto">
        <header className="mb-8">
          <h1 className="text-3xl font-bold">Bakong Payment Proxy Dashboard</h1>
          <p className="text-gray-400 mt-2">Real-time monitoring and statistics</p>
        </header>

        {/* Summary Cards */}
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 mb-8">
          <StatCard
            title="Total Requests Today"
            value={data?.totalRequestsToday || 0}
            color="blue"
          />
          <StatCard
            title="Successful Payments"
            value={data?.successfulPayments || 0}
            color="green"
          />
          <StatCard
            title="Failed Payments"
            value={data?.failedPayments || 0}
            color="red"
          />
          <StatCard
            title="Avg Response Time"
            value={`${data?.averageResponseTime || 0}ms`}
            color="purple"
          />
        </div>

        {/* Queue & Errors */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mb-8">
          <div className="bg-gray-800 rounded-lg p-6">
            <h2 className="text-xl font-semibold mb-4">Queue Status</h2>
            <div className="flex items-center justify-between">
              <span className="text-gray-400">Pending Jobs</span>
              <span className="text-2xl font-bold text-yellow-500">
                {data?.queueSize || 0}
              </span>
            </div>
          </div>
          <div className="bg-gray-800 rounded-lg p-6">
            <h2 className="text-xl font-semibold mb-4">API Errors</h2>
            <div className="flex items-center justify-between">
              <span className="text-gray-400">Rate Limit Events</span>
              <span className="text-2xl font-bold text-red-500">
                {data?.apiErrors || 0}
              </span>
            </div>
          </div>
        </div>

        {/* Account Status */}
        <div className="bg-gray-800 rounded-lg p-6 mb-8">
          <h2 className="text-xl font-semibold mb-4">Account Status</h2>
          <div className="overflow-x-auto">
            <table className="w-full">
              <thead>
                <tr className="text-left text-gray-400 border-b border-gray-700">
                  <th className="pb-3 pr-4">Name</th>
                  <th className="pb-3 pr-4">Status</th>
                  <th className="pb-3 pr-4">Daily Limit</th>
                  <th className="pb-3 pr-4">Used Today</th>
                  <th className="pb-3 pr-4">Remaining</th>
                  <th className="pb-3">Reset At</th>
                </tr>
              </thead>
              <tbody>
                {data?.accountStatus.map((account) => (
                  <tr key={account.id} className="border-b border-gray-700">
                    <td className="py-3 pr-4">
                      <div>
                        <div className="font-medium">{account.name}</div>
                        <div className="text-sm text-gray-400">{account.accountId}</div>
                      </div>
                    </td>
                    <td className="py-3 pr-4">
                      <StatusBadge status={account.status} enabled={account.enabled} />
                    </td>
                    <td className="py-3 pr-4">{account.dailyLimit.toLocaleString()}</td>
                    <td className="py-3 pr-4">{account.requestsToday.toLocaleString()}</td>
                    <td className="py-3 pr-4">
                      <span
                        className={
                          account.remainingRequests < 100
                            ? 'text-red-400'
                            : account.remainingRequests < 500
                            ? 'text-yellow-400'
                            : 'text-green-400'
                        }
                      >
                        {account.remainingRequests.toLocaleString()}
                      </span>
                    </td>
                    <td className="py-3">
                      {new Date(account.resetAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Requests Remaining */}
        <div className="bg-gray-800 rounded-lg p-6">
          <h2 className="text-xl font-semibold mb-4">Total Requests Remaining</h2>
          <div className="flex items-center">
            <div className="flex-1 bg-gray-700 rounded-full h-4 overflow-hidden">
              <div
                className="bg-gradient-to-r from-blue-500 to-green-500 h-full transition-all duration-500"
                style={{
                  width: `${Math.min(100, ((data?.requestsRemaining || 0) / (data?.accountStatus.reduce((sum, acc) => sum + acc.dailyLimit, 0) || 1)) * 100)}%`,
                }}
              />
            </div>
            <span className="ml-4 text-xl font-bold">
              {(data?.requestsRemaining || 0).toLocaleString()}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

function StatCard({
  title,
  value,
  color,
}: {
  title: string;
  value: string | number;
  color: 'blue' | 'green' | 'red' | 'purple';
}) {
  const colors = {
    blue: 'from-blue-500 to-blue-600',
    green: 'from-green-500 to-green-600',
    red: 'from-red-500 to-red-600',
    purple: 'from-purple-500 to-purple-600',
  };

  return (
    <div className={`bg-gradient-to-br ${colors[color]} rounded-lg p-6`}>
      <h3 className="text-sm opacity-80 mb-2">{title}</h3>
      <p className="text-3xl font-bold">{value}</p>
    </div>
  );
}

function StatusBadge({ status, enabled }: { status: string; enabled: boolean }) {
  const getStatusColor = () => {
    if (!enabled) return 'bg-gray-500';
    switch (status) {
      case 'ACTIVE':
        return 'bg-green-500';
      case 'COOLDOWN':
        return 'bg-yellow-500';
      case 'EXHAUSTED':
        return 'bg-red-500';
      default:
        return 'bg-gray-500';
    }
  };

  return (
    <span
      className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium ${getStatusColor()}`}
    >
      {enabled ? status : 'DISABLED'}
    </span>
  );
}
