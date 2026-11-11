import handler from '@server/partner/start.js';
import { adapt } from '@/lib/adapt';

export const dynamic = 'force-dynamic';
export const POST = adapt(handler);
