require('dotenv').config();
const { createOAuthClient } = require('./src/config/googleOAuth');
const { pool } = require('./src/config/db');
const { decrypt } = require('./src/utils/encryption');
const { google } = require('googleapis');

(async () => {
  const [rows] = await pool.query('SELECT id, email, refresh_token_encrypted, last_synced_at FROM gmail_connections WHERE id = 535');
  const rt = decrypt(rows[0].refresh_token_encrypted);
  const client = createOAuthClient();
  client.setCredentials({ refresh_token: rt });
  const gmail = google.gmail({ version: 'v1', auth: client });

  const query = `
  (
    subject:(receipt OR invoice OR payment OR subscription OR renewed OR renewal OR charged OR billing)
    OR
    "payment successful"
    OR
    "subscription renewed"
    OR
    "recurring payment"
  )
  `;

  try {
    const listRes = await gmail.users.messages.list({
      userId: 'me',
      q: query.trim(),
      maxResults: 50
    });
    console.log('List OK, count:', listRes.data.messages?.length);
    const messages = listRes.data.messages || [];
    console.log('First 5 messages:', messages.slice(0, 5).map(m => m.id));
  } catch (e) {
    console.log('List FAILED:', e.message, e.response?.data);
  }
  process.exit(0);
})();
