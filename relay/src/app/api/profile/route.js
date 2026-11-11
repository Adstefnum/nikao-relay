import handler from '@server/profile.js';
import { adapt } from '@/lib/adapt';

export const dynamic = 'force-dynamic';
export const GET = adapt(handler);
