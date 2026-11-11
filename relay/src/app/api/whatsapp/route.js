import handler from '@server/whatsapp.js';
import { adapt } from '@/lib/adapt';

export const dynamic = 'force-dynamic';
export const POST = adapt(handler);
