import handler from '@server/dns.js';
import { adapt } from '@/lib/adapt';

export const dynamic = 'force-dynamic';
export const GET = adapt(handler);
export const POST = adapt(handler);
