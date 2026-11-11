import handler from '@server/catalog.js';
import { adapt } from '@/lib/adapt';

export const dynamic = 'force-dynamic';
export const GET = adapt(handler);
