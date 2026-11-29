import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Load server/.env regardless of whether node is launched from root or /server
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const mongoUri = (process.env.MONGO_URI || '').trim();

const env = {
  port: Number(process.env.PORT) || 5000,
  nodeEnv: process.env.NODE_ENV || 'development',
  mongoUri,
  jwtSecret: process.env.JWT_SECRET || 'collabmd-dev-secret-change-in-production',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '7d',
  clientUrl: process.env.CLIENT_URL || 'http://localhost:5173',
};

export function validateEnv() {
  if (!env.mongoUri) {
    console.error(
      '[Config Error] MONGO_URI is missing in environment variables. ' +
        'Please set MONGO_URI in server/.env to your MongoDB Atlas SRV connection string.'
    );
    process.exit(1);
  }

  if (env.nodeEnv === 'production' && !process.env.JWT_SECRET) {
    console.error('[Config Error] JWT_SECRET environment variable must be set in production.');
    process.exit(1);
  }
}

export default env;
