import mongoose from 'mongoose';
import env from './env.js';

const MAX_RETRIES = 3;
const BASE_RETRY_DELAY_MS = 2000;

let listenersAttached = false;

function attachConnectionListeners() {
  if (listenersAttached) return;
  listenersAttached = true;

  mongoose.connection.on('connected', () => {
    console.log(
      `[MongoDB] Connected to MongoDB Atlas (${mongoose.connection.host}/${mongoose.connection.name})`
    );
  });

  mongoose.connection.on('error', (err) => {
    console.error('[MongoDB] Connection Error:', err.message);
  });

  mongoose.connection.on('disconnected', () => {
    console.warn('[MongoDB] Disconnected from MongoDB Atlas');
  });

  mongoose.connection.on('reconnected', () => {
    console.log('[MongoDB] Reconnected to MongoDB Atlas');
  });
}

function getHelpfulErrorHint(err) {
  const msg = String(err?.message || '');
  if (msg.includes('IP') || msg.includes('whitelist') || err?.name === 'MongooseServerSelectionError') {
    return (
      'Hint: Check that your current IP address is whitelisted in MongoDB Atlas ' +
      '(Network Access -> Add IP Address / 0.0.0.0/0 for dev) and that your MONGO_URI is valid.'
    );
  }
  if (msg.includes('bad auth') || msg.includes('Authentication failed')) {
    return 'Hint: Verify the database username and password in MONGO_URI (URL-encode special characters if needed).';
  }
  if (msg.includes('ENOTFOUND') || msg.includes('querySrv')) {
    return 'Hint: Could not resolve the MongoDB Atlas SRV hostname. Check your internet connection and cluster URL.';
  }
  return null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function connectDB() {
  mongoose.set('strictQuery', true);
  attachConnectionListeners();

  let lastError;
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt += 1) {
    try {
      const conn = await mongoose.connect(env.mongoUri, {
        serverSelectionTimeoutMS: 10000,
        socketTimeoutMS: 45000,
      });
      return conn;
    } catch (err) {
      lastError = err;
      console.error(
        `[MongoDB] Connection attempt ${attempt}/${MAX_RETRIES} failed: ${err.message}`
      );
      if (attempt < MAX_RETRIES) {
        const delay = BASE_RETRY_DELAY_MS * attempt;
        console.log(`[MongoDB] Retrying in ${delay / 1000}s...`);
        await sleep(delay);
      }
    }
  }

  const hint = getHelpfulErrorHint(lastError);
  if (hint) {
    console.error(`[MongoDB] ${hint}`);
  }
  throw lastError;
}
