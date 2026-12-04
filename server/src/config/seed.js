import bcrypt from 'bcryptjs';
import crypto from 'crypto';
import User from '../models/User.js';
import Document from '../models/Document.js';
import DocumentVersion from '../models/DocumentVersion.js';
import { pickUserColor } from '../utils/colors.js';
import { createInitialCrdtState } from '../utils/yjsHelpers.js';

const INITIAL_DOC_V1 = `# Welcome to CollabMD

This workspace is connected to **MongoDB Atlas** and pre-seeded so you can start testing right away.

## Getting Started

- Edit this document live in **Split** or **Edit** mode
- Open **History** to compare versions side-by-side or inline
- Click **Share** to invite teammates by email or shareable link
`;

const INITIAL_DOC_V2 = `# Welcome to CollabMD

This workspace is connected to **MongoDB Atlas** and pre-seeded so you can start testing real-time collaboration right away.

## Getting Started

- Edit this document live in **Split**, **Edit**, or **Preview** mode
- Open **History** to compare **v1** and **v2** side-by-side or inline, or test one-click rollback
- Click **Share** to invite teammates by email or copy a shareable invite link

## Demo Accounts

| Name | Email | Password | Role on this Doc |
| :--- | :--- | :--- | :--- |
| Alice Chen | \`alice@collabmd.dev\` | \`password123\` | Owner |
| Bob Patel | \`bob@collabmd.dev\` | \`password123\` | Editor |

## Sample Code Block

\`\`\`javascript
// Real-time edits sync over Socket.io and auto-save to MongoDB Atlas
socket.emit('doc:edit', { documentId, content });
\`\`\`

> Try opening this document in two different browser windows (one logged in as Alice, one as Bob) to see live cursors and typing indicators!
`;

export async function seedDatabase() {
  const [userCount, docCount, versionCount] = await Promise.all([
    User.countDocuments(),
    Document.countDocuments(),
    DocumentVersion.countDocuments(),
  ]);

  if (userCount > 0 && docCount > 0 && versionCount > 0) {
    console.log('[Seed] Database already seeded, skipping...');
    return { seeded: false };
  }

  let alice = await User.findOne({ email: 'alice@collabmd.dev' });
  let bob = await User.findOne({ email: 'bob@collabmd.dev' });

  if (!alice || !bob) {
    const passwordHash = await bcrypt.hash('password123', 12);

    if (!alice) {
      alice = await User.create({
        name: 'Alice Chen',
        email: 'alice@collabmd.dev',
        passwordHash,
        avatarColor: pickUserColor('alice@collabmd.dev'),
      });
    }

    if (!bob) {
      bob = await User.create({
        name: 'Bob Patel',
        email: 'bob@collabmd.dev',
        passwordHash,
        avatarColor: pickUserColor('bob@collabmd.dev'),
      });
    }
  }

  let welcomeDoc = null;
  if (docCount === 0) {
    const initialSnapshot = createInitialCrdtState(INITIAL_DOC_V2);
    welcomeDoc = await Document.create({
      title: 'Welcome to CollabMD (Cloud Seed)',
      content: INITIAL_DOC_V2,
      crdtState: initialSnapshot,
      latestSnapshot: initialSnapshot,
      docEpoch: 1,
      owner: alice._id,
      collaborators: [{ user: bob._id, role: 'editor' }],
      inviteLink: {
        token: crypto.randomBytes(18).toString('base64url'),
        role: 'editor',
        enabled: true,
      },
      lastEditedBy: alice._id,
      currentVersionNumber: 2,
    });
  } else {
    welcomeDoc = await Document.findOne().sort({ createdAt: 1 });
  }

  if (versionCount === 0 && welcomeDoc) {
    const earlier = new Date(Date.now() - 5 * 60 * 1000);
    await DocumentVersion.insertMany([
      {
        document: welcomeDoc._id,
        versionNumber: 1,
        label: 'Initial draft',
        type: 'checkpoint',
        title: welcomeDoc.title,
        content: INITIAL_DOC_V1,
        snapshot: createInitialCrdtState(INITIAL_DOC_V1),
        docEpoch: 1,
        createdBy: alice._id,
        createdAt: earlier,
      },
      {
        document: welcomeDoc._id,
        versionNumber: 2,
        label: 'Added demo accounts & code example',
        type: 'checkpoint',
        title: welcomeDoc.title,
        content: INITIAL_DOC_V2,
        snapshot: createInitialCrdtState(INITIAL_DOC_V2),
        docEpoch: 1,
        createdBy: bob._id,
        createdAt: new Date(),
      },
    ]);
  }

  console.log(
    '[Seed] Initial seed data inserted successfully (demo accounts: alice@collabmd.dev / bob@collabmd.dev, password: password123)'
  );
  return { seeded: true };
}
