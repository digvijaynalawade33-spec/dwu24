import express from 'express';
import { createServer as createViteServer } from 'vite';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import { mountDwuApi, startBackgroundEngine, startLiveScoreEngine } from './src/server/dwuApi';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT || 3000);

  app.set('trust proxy', 1);
  app.use(express.json());

  // Serve PWA manifest, service worker, and public assets cleanly
  const publicDir = path.resolve(__dirname, 'public');
  app.get('/manifest.webmanifest', (_req, res) => {
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.sendFile(path.join(publicDir, 'manifest.webmanifest'));
  });
  app.get('/sw.js', (_req, res) => {
    res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
    res.setHeader('Service-Worker-Allowed', '/');
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.sendFile(path.join(publicDir, 'sw.js'));
  });
  app.use(express.static(publicDir, { maxAge: '1d' }));

  // Mount Unified DWU24 Backend: /api/public/*, /sitemap.xml, /robots.txt, /api/ai/*, /api/rss, /api/engine/*
  app.use('/api', (_req, res, next) => {
    res.setHeader('Link', '<https://dwu24.com/source>');
    next();
  });
  mountDwuApi(app);

  // Start 24/7 Background Engine + 30s Live Score Engine
  startBackgroundEngine();
  startLiveScoreEngine();

  if (process.env.NODE_ENV === 'production') {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir, { maxAge: '1d' }));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });

    app.use(vite.middlewares);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`DWU24 Full-Stack server running on http://localhost:${PORT}`);
    // 24/7 Always-Live Keep-Alive Ping every 5 minutes
    setInterval(async () => {
      try {
        await fetch(`http://127.0.0.1:${PORT}/api/health`);
      } catch {}
    }, 5 * 60 * 1000);
  });
}

startServer();

