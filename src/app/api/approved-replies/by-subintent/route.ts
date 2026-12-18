import { NextResponse } from 'next/server';
import { currentUser } from '@/lib/auth';
import { findApprovedResponseBySubintent } from '@/lib/approved-reply-lookup';

export const dynamic = 'force-dynamic';

export async function GET(request: Request) {
const user = await currentUser();
if (!user) {
return NextResponse.json({ ok: false, error: 'No autorizado' }, { status: 401 });
}

const url = new URL(request.url);
const subintent = String(url.searchParams.get('subintent') || '').trim();
if (!subintent) {
return NextResponse.json({ ok: false, error: 'Falta el parametro subintent' }, { status: 400 });
}

const approvedResponse = findApprovedResponseBySubintent(subintent);
return NextResponse.json({ ok: true, approvedResponse });
}
