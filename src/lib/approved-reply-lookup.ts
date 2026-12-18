import approvedReplyMemorySeed from '../data/approved-reply-memory.seed.json';

// Este modulo es server-only: el JSON (341KB) solo se carga en el bundle del
// servidor. Antes se importaba directamente en inbox-client.tsx para los 8
// botones de respuesta rapida, lo que inflaba el bundle del cliente. Ahora el
// cliente llama a /api/approved-replies/by-subintent y este modulo hace el
// mismo lookup (primer match exacto por subintent) que hacia antes el cliente.

type ApprovedReplyRecord = {
subintent?: unknown;
approved_response?: unknown;
[key: string]: unknown;
};

const records: ApprovedReplyRecord[] = Array.isArray(approvedReplyMemorySeed)
? (approvedReplyMemorySeed as ApprovedReplyRecord[])
: [];

export function findApprovedResponseBySubintent(subintent: string): string | null {
const match = records.find((item) => item.subintent === subintent);
const response = match?.approved_response;
return typeof response === 'string' && response.trim() ? response : null;
}
