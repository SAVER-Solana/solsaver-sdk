import { readFile } from 'node:fs/promises';
import { summarize } from 'solsaver-sdk';

const result = summarize(JSON.parse(await readFile(process.argv[2], 'utf8')));
console.table(result.protocols);
console.log('Quick estimate in lamports before fees:', result.grossLamports.toString());
