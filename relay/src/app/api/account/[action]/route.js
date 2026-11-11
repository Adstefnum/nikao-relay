import handler from '@server/account/_action.js';
import { adapt } from '@/lib/adapt';

export const dynamic = 'force-dynamic';
// Vercel's cron calls the digest with GET; the app posts.
export const GET = adapt(handler);
export const POST = adapt(handler);
