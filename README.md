# CollabMD — Real-Time Collaborative Markdown Document Editor

A full-stack, production-ready real-time collaborative Markdown document editor built with **React + Vite + Tailwind CSS**, **Node.js + Express**, **MongoDB (Mongoose)**, and **Socket.io**.

---

## Key Features

1. **Authentication & Role-Based Access Control**
   - JWT-based registration and login (`bcryptjs` password hashing + `zod` request validation + auth rate limiting).
   - Document-level permissions: **Owner**, **Editor** (can edit, rename, checkpoint, and roll back), and **Viewer** (read-only).
   - **Email sharing** with live permission updates/removal, plus **shareable invite links** (enable/disable, viewer/editor role selection, cryptographic token regeneration).

2. **Real-Time Collaborative Editing & CRDT Conflict Resolution**
   - Deterministic conflict resolution powered by **Yjs CRDT** (`Y.Doc` / `Y.Text`) synced via binary update vectors over **Socket.io** rooms (`doc:<id>`).
   - Optimistic 0ms local editing with offline edit buffering and automatic state-vector resynchronization upon reconnect.
   - Binary CRDT state (`crdtState`) + plain Markdown `content` persisted to MongoDB on a 1.5s debounced interval, on last-client disconnect, and on graceful server shutdown.
   - Live collaborator presence avatars (with role, line/column, and typing status), colored remote cursor carets inside the editor, and active typing indicators (`Alice is typing...`).
   - CRDT relative-position cursor preservation when remote updates arrive.

3. **Rich Markdown Editor & Export**
   - Switchable **Edit**, **Split**, and **Preview** modes.
   - GitHub Flavored Markdown (GFM) preview with syntax-highlighted code blocks (`highlight.js`).
   - Interactive formatting toolbar (Headings, Bold, Italic, Strikethrough, Lists, Tasks, Quotes, Code, Links, Tables, Horizontal Rule).
   - One-click export to **`.md`** or styled standalone **`.html`**.

4. **Version History, Visual Diff & Rollback**
   - **Auto-saved snapshots** (every 2 minutes when modified), **manual named checkpoints**, and **rollback snapshots** stored in MongoDB.
   - Compare **any two versions** with **Side-by-Side** (including word-level highlights) or **Inline** visual diffs, plus target version Markdown preview.
   - **One-click rollback** that restores the selected version and broadcasts the restored document live to all connected collaborators.

---

## System Architecture

```text
┌─────────────────────────────┐         REST (Axios + JWT)        ┌─────────────────────────────────┐
│     React + Vite Client     │ ────────────────────────────────► │    Express API + Middleware     │
│                             │                                   │  (Helmet, CORS, Zod, JWT Auth)  │
│  • AuthContext & Routes     │         WebSockets (Socket.io)    │                                 │
│  • Split Markdown Editor    │ ◄───────────────────────────────► │  Socket.io Room Handler         │
│  • Remote Colored Cursors   │   doc:edit, cursor:move, typing   │  • CollaborationStore (Memory)  │
│  • Side-by-Side/Inline Diff │                                   │  • Debounced Save + Auto-Snap   │
└─────────────────────────────┘                                   └────────────────┬────────────────┘
                                                                                   │ Mongoose ODM
                                                                                   ▼
                                                                  ┌─────────────────────────────────┐
                                                                  │            MongoDB              │
                                                                  │  • users                        │
                                                                  │  • documents                    │
                                                                  │  • documentversions             │
                                                                  └─────────────────────────────────┘
```

---

## Project Structure

```text
├── package.json                 # Monorepo scripts (install:all, dev, build, start, check)
├── README.md
├── server/
│   ├── .env.example
│   ├── package.json
│   └── src/
│       ├── index.js             # HTTP server, Socket.io bootstrap, graceful shutdown
│       ├── app.js               # Express app, security middleware, routes, error handling
│       ├── config/              # env.js, db.js
│       ├── models/              # User.js, Document.js, DocumentVersion.js
│       ├── middleware/          # auth.js, validate.js, errorHandler.js
│       ├── controllers/         # authController.js, documentController.js, versionController.js
│       ├── routes/              # authRoutes.js, documentRoutes.js, versionRoutes.js
│       ├── services/            # collaborationStore.js (rooms, debounced DB sync, auto-snapshots)
│       ├── socket/              # socketHandler.js (JWT socket auth & real-time events)
│       └── utils/               # permissions.js, colors.js
└── client/
    ├── .env.example
    ├── package.json
    ├── vite.config.js           # Dev proxy for /api and /socket.io
    ├── tailwind.config.js
    └── src/
        ├── context/             # AuthContext.jsx
        ├── services/            # api.js, socket.js
        ├── utils/               # markdown.js, cursorSync.js, time.js
        ├── components/          # Navbar, MarkdownEditor, MarkdownPreview, MarkdownToolbar,
        │                        # CollaboratorAvatars, ShareModal, CheckpointModal,
        │                        # DiffViewer, VersionHistoryModal, ProtectedRoute
        └── pages/               # LoginPage, RegisterPage, DashboardPage, EditorPage, InviteJoinPage
```

---

## Prerequisites

- **Node.js** >= 18 (tested on Node 24)
- **npm** >= 9
- **MongoDB Atlas** cluster (or any MongoDB URI) — database and collections are initialized & seeded automatically on first boot

---

## Setup & Running Locally

### 1. Install all dependencies

```bash
npm run install:all
```

### 2. Configure environment variables

Copy the example `.env` files and update values as needed:

```bash
# Server environment
cp server/.env.example server/.env

# Client environment (optional in dev since Vite proxies /api and /socket.io)
cp client/.env.example client/.env
```

**`server/.env` variables:**
| Variable | Default | Description |
| :--- | :--- | :--- |
| `PORT` | `5000` | Express & Socket.io server port |
| `NODE_ENV` | `development` | Environment (`development` or `production`) |
| `MONGO_URI` | *(required)* | MongoDB Atlas SRV URI (e.g., `mongodb+srv://user:pass@cluster.mongodb.net/collabmd?retryWrites=true&w=majority`) |
| `JWT_SECRET` | *(set a strong secret)* | Secret key used to sign JWTs |
| `JWT_EXPIRES_IN` | `7d` | JWT expiration duration |
| `CLIENT_URL` | `http://localhost:5173` | Allowed CORS origin(s), comma-separated |

> **Auto-Seeding:** On first startup against an empty database, the server automatically creates the database/collections and inserts two demo accounts (`alice@collabmd.dev` and `bob@collabmd.dev`, password `password123`) plus a shared welcome document with `v1` and `v2` snapshots. Subsequent restarts skip seeding automatically.

### 3. Run in development mode (Backend + Frontend)

```bash
npm run dev
```

- Frontend runs on `http://localhost:5173`
- Backend runs on `http://localhost:5000`

### 4. Production build & syntax checks

```bash
# Build frontend (outputs to client/dist)
npm run build

# Run both server syntax check and frontend production build
npm run check

# Run automated multi-client Yjs CRDT concurrency & persistence test
npm run test:crdt

# Start production backend server
npm start
```

---

## API & Socket.io Overview

### REST Endpoints (`/api`)
- `GET /api/health` — Service health check
- `POST /api/auth/register` / `POST /api/auth/login` / `GET /api/auth/me`
- `GET /api/documents` / `POST /api/documents`
- `GET /api/documents/:id` / `PATCH /api/documents/:id` / `DELETE /api/documents/:id`
- `POST /api/documents/:id/share` — Invite collaborator by email (`editor` / `viewer`)
- `PATCH /api/documents/:id/collaborators/:userId` — Update collaborator role
- `DELETE /api/documents/:id/collaborators/:userId` — Remove collaborator
- `POST /api/documents/:id/invite-link` — Toggle, set role, or regenerate invite link
- `POST /api/documents/join/:token` — Join document using invite token
- `GET /api/documents/:id/versions` — List version snapshots
- `POST /api/documents/:id/versions` — Save manual checkpoint
- `GET /api/documents/:id/versions/:versionId` — Fetch full snapshot content
- `POST /api/documents/:id/versions/:versionId/rollback` — Restore version snapshot

### Socket.io Events
- **Client → Server:** `doc:join` (with `stateVector`), `doc:leave`, `doc:yjs-update` (binary CRDT delta), `doc:title`, `cursor:move`, `typing:start`, `typing:stop`
- **Server → Client:** `doc:joined` (with `yjsUpdate` & `serverStateVector`), `doc:yjs-update`, `doc:title-updated`, `presence:update`, `cursor:updated`, `typing:updated`, `doc:rolled-back`, `doc:permission-updated`, `doc:access-revoked`, `doc:deleted`, `doc:error`
