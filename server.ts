// server.ts
import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { requireAuth, type AuthRequest } from './src/middleware/auth.ts';
import { getOrCreateUser } from './src/db/users.ts';
import {
  clearCollection,
  deleteBatchByIds,
  deleteDocumentById,
  isValidCollectionName,
  listCollection,
  patchDocumentById,
  upsertBatch,
  upsertDocument,
} from './src/db/repository.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env['PORT'] || 3000);
const isProd = process.env['NODE_ENV'] === 'production';

async function startServer() {
  const app = express();

  app.use(express.json({ limit: '50mb' }));

  const syncedUserPromises = new Map<string, Promise<void>>();
  const ensureUserSynced = (uid: string, email: string): Promise<void> => {
    const key = `${uid}::${email}`;
    const existing = syncedUserPromises.get(key);
    if (existing) return existing;
    const p = getOrCreateUser(uid, email)
      .then(() => undefined)
      .catch((err) => {
        syncedUserPromises.delete(key);
        throw err;
      });
    syncedUserPromises.set(key, p);
    return p;
  };

  // Lightweight health endpoint (no eager DB query on startup)
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, engine: 'postgresql' });
  });

  // Sync authenticated Firebase user into PostgreSQL users table
  app.get('/api/auth/me', requireAuth, async (req: AuthRequest, res) => {
    try {
      const uid = req.user!.uid;
      const email = req.user!.email ?? '';
      const user = await getOrCreateUser(uid, email);
      res.json({ user });
    } catch (error: unknown) {
      console.error('Failed to sync user:', error);
      const message = error instanceof Error ? error.message : 'Failed to sync user';
      res.status(500).json({ error: message });
    }
  });

  // List all records in a collection
  app.get('/api/collections/:name', requireAuth, async (req: AuthRequest, res) => {
    const name = String(req.params.name || '');
    if (!isValidCollectionName(name)) {
      res.status(400).json({ error: 'Invalid collection name' });
      return;
    }
    try {
      await ensureUserSynced(req.user!.uid, req.user!.email ?? '');
      const items = await listCollection(name);
      res.json({ items });
    } catch (error: unknown) {
      console.error(`GET /api/collections/${name} failed:`, error);
      const message = error instanceof Error ? error.message : 'Failed to load collection';
      res.status(500).json({ error: message });
    }
  });

  // Batch upsert records into a collection
  app.put('/api/collections/:name', requireAuth, async (req: AuthRequest, res) => {
    const name = String(req.params.name || '');
    if (!isValidCollectionName(name)) {
      res.status(400).json({ error: 'Invalid collection name' });
      return;
    }
    const items = Array.isArray(req.body?.items) ? req.body.items : null;
    if (!items) {
      res.status(400).json({ error: 'Request body must include an items array' });
      return;
    }
    try {
      await ensureUserSynced(req.user!.uid, req.user!.email ?? '');
      const count = await upsertBatch(name, items);
      res.json({ ok: true, count });
    } catch (error: unknown) {
      console.error(`PUT /api/collections/${name} failed:`, error);
      const message = error instanceof Error ? error.message : 'Failed to save batch';
      res.status(500).json({ error: message });
    }
  });

  // Clear all records in a collection
  app.delete('/api/collections/:name', requireAuth, async (req: AuthRequest, res) => {
    const name = String(req.params.name || '');
    if (!isValidCollectionName(name)) {
      res.status(400).json({ error: 'Invalid collection name' });
      return;
    }
    try {
      await ensureUserSynced(req.user!.uid, req.user!.email ?? '');
      await clearCollection(name);
      res.json({ ok: true });
    } catch (error: unknown) {
      console.error(`DELETE /api/collections/${name} failed:`, error);
      const message = error instanceof Error ? error.message : 'Failed to clear collection';
      res.status(500).json({ error: message });
    }
  });

  // Batch delete by IDs
  app.post('/api/collections/:name/batch-delete', requireAuth, async (req: AuthRequest, res) => {
    const name = String(req.params.name || '');
    if (!isValidCollectionName(name)) {
      res.status(400).json({ error: 'Invalid collection name' });
      return;
    }
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(String) : null;
    if (!ids) {
      res.status(400).json({ error: 'Request body must include an ids array' });
      return;
    }
    try {
      await ensureUserSynced(req.user!.uid, req.user!.email ?? '');
      await deleteBatchByIds(name, ids);
      res.json({ ok: true });
    } catch (error: unknown) {
      console.error(`POST /api/collections/${name}/batch-delete failed:`, error);
      const message = error instanceof Error ? error.message : 'Failed to delete batch';
      res.status(500).json({ error: message });
    }
  });

  // Upsert a single record
  app.put('/api/collections/:name/:id', requireAuth, async (req: AuthRequest, res) => {
    const name = String(req.params.name || '');
    const id = String(req.params.id || '');
    if (!isValidCollectionName(name) || !id) {
      res.status(400).json({ error: 'Invalid collection name or document ID' });
      return;
    }
    const item = req.body?.item;
    if (!item || typeof item !== 'object') {
      res.status(400).json({ error: 'Request body must include an item object' });
      return;
    }
    try {
      await ensureUserSynced(req.user!.uid, req.user!.email ?? '');
      const saved = await upsertDocument(name, id, { ...item, id });
      res.json({ ok: true, item: saved });
    } catch (error: unknown) {
      console.error(`PUT /api/collections/${name}/${id} failed:`, error);
      const message = error instanceof Error ? error.message : 'Failed to save record';
      res.status(500).json({ error: message });
    }
  });

  // Patch a single record
  app.patch('/api/collections/:name/:id', requireAuth, async (req: AuthRequest, res) => {
    const name = String(req.params.name || '');
    const id = String(req.params.id || '');
    if (!isValidCollectionName(name) || !id) {
      res.status(400).json({ error: 'Invalid collection name or document ID' });
      return;
    }
    const partial = req.body?.partial;
    const fallback = req.body?.fallback;
    if (!partial || typeof partial !== 'object') {
      res.status(400).json({ error: 'Request body must include a partial object' });
      return;
    }
    try {
      await ensureUserSynced(req.user!.uid, req.user!.email ?? '');
      const saved = await patchDocumentById(name, id, partial, fallback);
      res.json({ ok: true, item: saved });
    } catch (error: unknown) {
      console.error(`PATCH /api/collections/${name}/${id} failed:`, error);
      const message = error instanceof Error ? error.message : 'Failed to update record';
      res.status(500).json({ error: message });
    }
  });

  // Delete a single record
  app.delete('/api/collections/:name/:id', requireAuth, async (req: AuthRequest, res) => {
    const name = String(req.params.name || '');
    const id = String(req.params.id || '');
    if (!isValidCollectionName(name) || !id) {
      res.status(400).json({ error: 'Invalid collection name or document ID' });
      return;
    }
    try {
      await ensureUserSynced(req.user!.uid, req.user!.email ?? '');
      await deleteDocumentById(name, id);
      res.json({ ok: true });
    } catch (error: unknown) {
      console.error(`DELETE /api/collections/${name}/${id} failed:`, error);
      const message = error instanceof Error ? error.message : 'Failed to delete record';
      res.status(500).json({ error: message });
    }
  });

  // Serve Vite dev middleware in development or built dist/ in production
  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Sweds Wood Enterprise server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
