// Receive SOLSAVER claim updates on your own server.
// Register once:  node -e "import('solsaver-sdk').then(s => s.setWebhook('https://your.host/solsaver', {integrationKey: process.env.SOLSAVER_INTEGRATION_KEY})).then(console.log)"
// Store the printed secret as SOLSAVER_WEBHOOK_SECRET, then run this behind HTTPS.
import { createServer } from 'node:http';
import { verifyWebhook } from 'solsaver-sdk';

const secret = process.env.SOLSAVER_WEBHOOK_SECRET;
if (!secret) throw Error('Missing SOLSAVER_WEBHOOK_SECRET');
const seen = new Set();

createServer((req, res) => {
  const chunks = [];
  let size = 0;
  req.on('data', (chunk) => {
    size += chunk.length;
    if (size > 16384) req.destroy();
    else chunks.push(chunk);
  });
  req.on('end', () => {
    let event;
    try {
      // The raw bytes, exactly as received.
      event = verifyWebhook(
        Buffer.concat(chunks),
        req.headers['x-solsaver-signature'],
        secret,
      );
    } catch {
      res.writeHead(401).end();
      return;
    }
    // Deliveries can repeat after a timeout: handle each event id once.
    if (!seen.has(event.id)) {
      seen.add(event.id);
      console.log(
        event.type,
        event.data.jobId,
        event.data.accounts,
        'accounts',
        event.data.netLamports,
        'lamports to the wallet',
      );
    }
    res.writeHead(204).end();
  });
}).listen(Number(process.env.PORT || 8080));
