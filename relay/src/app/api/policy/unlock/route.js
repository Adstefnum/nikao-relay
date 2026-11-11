import handler from '@server/policy/unlock.js';
import { adapt } from '@/lib/adapt';

export const dynamic = 'force-dynamic';
export const POST = adapt(handler);
