import 'dotenv/config';
import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { getOrFetch } from './server/cache.js';

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());
  app.use(express.urlencoded({ extended: true }));

  // API proxy route for Kryzox API with advanced stale-while-revalidate caching
  app.get('/api/kryzox/*', async (req, res) => {
    try {
      const endpointPath = req.originalUrl.replace(/^\/api\/kryzox/, '');
      if (!endpointPath || endpointPath === '/') {
        return res.status(400).json({ error: 'Missing target endpoint' });
      }

      const targetUrl = `https://api.kryzox.xyz${endpointPath}`;
      const cacheKey = `kryzox:${endpointPath}`;

      // Configurable Redis TTL of 24 hours (86400 seconds)
      const ttlSeconds = 24 * 60 * 60;
      // Stale threshold of 1 hour for normal metadata
      const staleThresholdMs = 1 * 60 * 60 * 1000;

      const data = await getOrFetch(
        cacheKey,
        async () => {
          const apiRes = await fetch(targetUrl);
          if (!apiRes.ok) {
            const err = new Error(`Kryzox API responded with status ${apiRes.status}`);
            (err as any).status = apiRes.status;
            throw err;
          }
          return await apiRes.json();
        },
        ttlSeconds,
        staleThresholdMs
      );

      return res.json(data);
    } catch (err: any) {
      const statusCode = err.status || 500;
      if (statusCode === 404) {
        console.warn(`[Kryzox Proxy Info] ${req.originalUrl}: Not found (404)`);
      } else {
        console.error(`[Kryzox Proxy Error] ${req.originalUrl}:`, err.message);
      }
      return res.status(statusCode).json({ error: err.message || 'Kryzox Proxy error' });
    }
  });

  // API proxy route for AnOvA backup Replit API with advanced stale-while-revalidate caching
  app.get('/api/anova/*', async (req, res) => {
    try {
      const endpointPath = req.originalUrl.replace(/^\/api\/anova/, '');
      if (!endpointPath || endpointPath === '/') {
        return res.status(400).json({ error: 'Missing target endpoint' });
      }

      const targetUrl = `https://backup--idplaypoinbdb.replit.app${endpointPath}`;
      const cacheKey = `anova_backup:${endpointPath}`;

      // Configurable Redis TTL of 24 hours (86400 seconds)
      const ttlSeconds = 24 * 60 * 60;
      // Stale threshold of 1 hour for normal metadata
      const staleThresholdMs = 1 * 60 * 60 * 1000;

      const data = await getOrFetch(
        cacheKey,
        async () => {
          const apiRes = await fetch(targetUrl);
          if (!apiRes.ok) {
            const err = new Error(`AnOvA backup API responded with status ${apiRes.status}`);
            (err as any).status = apiRes.status;
            throw err;
          }
          return await apiRes.json();
        },
        ttlSeconds,
        staleThresholdMs
      );

      return res.json(data);
    } catch (err: any) {
      const statusCode = err.status || 500;
      if (statusCode === 404) {
        console.warn(`[AnOvA Proxy Info] ${req.originalUrl}: Not found (404)`);
      } else {
        console.error(`[AnOvA Proxy Error] ${req.originalUrl}:`, err.message);
      }
      return res.status(statusCode).json({ error: err.message || 'AnOvA Proxy error' });
    }
  });

  // API Route to dynamically resolve AnOvA streams server-side to bypass CORS and DNS blockades with cache
  app.get('/api/resolve-anova-stream', async (req, res) => {
    try {
      const { id, season = '1', ep, isMovie } = req.query;

      if (!id) {
        return res.status(400).json({ error: 'Missing required parameter: id' });
      }

      const cacheKey = `anova_stream:${id}:S${season}:E${ep}:movie=${isMovie}`;
      const ttlSeconds = 24 * 60 * 60; // 24 Hours Redis TTL
      const staleThresholdMs = 4 * 60 * 60 * 1000; // 4 Hours Stale threshold for media links

      const result = await getOrFetch(
        cacheKey,
        async () => {
          let streamApiUrl = '';
          if (isMovie === 'true' || !ep) {
            streamApiUrl = `https://backup--idplaypoinbdb.replit.app/api/movie?id=${encodeURIComponent(id as string)}`;
          } else {
            streamApiUrl = `https://backup--idplaypoinbdb.replit.app/api/stream?id=${encodeURIComponent(id as string)}&season=${season}&ep=${ep}`;
          }

          console.log(`[Resolver] Fetching stream info from AnOvA: ${streamApiUrl}`);
          const apiRes = await fetch(streamApiUrl);
          if (!apiRes.ok) {
            if (apiRes.status === 404) {
              console.warn(`[Resolver] Stream not found (404) for id ${id} from AnOvA API`);
              const err = new Error('Stream not found from AnOvA source');
              (err as any).status = 404;
              throw err;
            }
            const err = new Error(`AnOvA API responded with status ${apiRes.status}`);
            (err as any).status = apiRes.status;
            throw err;
          }

          const apiData = (await apiRes.json()) as any;
          const results = apiData.results || [];
          
          // Find the server-type option (usually "options-0")
          const serverOption = results.find((r: any) => r.type === 'server');
          if (!serverOption || !serverOption.link) {
            const err = new Error('No server options found in AnOvA API response');
            (err as any).status = 404;
            throw err;
          }

          const embedUrl = serverOption.link; // e.g. "https://as-cdn21.top/video/8757150decbd89b0f5442ca3db4d0e0e"
          console.log(`[Resolver] Found server embed URL: ${embedUrl}`);

          // Parse host and video ID from embed URL
          const urlObj = new URL(embedUrl);
          const domain = urlObj.hostname; // e.g. "as-cdn21.top"
          const videoId = urlObj.pathname.split('/').pop(); // e.g. "8757150decbd89b0f5442ca3db4d0e0e"

          if (!videoId) {
            const err = new Error(`Could not parse video ID from link: ${embedUrl}`);
            (err as any).status = 400;
            throw err;
          }

          const postUrl = `https://${domain}/player/index.php?data=${videoId}&do=getVideo`;
          console.log(`[Resolver] POSTing to getVideo endpoint: ${postUrl}`);

          const postBody = new URLSearchParams();
          postBody.append('hash', videoId);
          postBody.append('r', `https://${domain}/`);

          const videoRes = await fetch(postUrl, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/x-www-form-urlencoded',
              'X-Requested-With': 'XMLHttpRequest',
              'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
              'Referer': `https://${domain}/video/${videoId}`
            },
            body: postBody.toString()
          });

          if (!videoRes.ok) {
            const err = new Error(`getVideo POST request failed with status ${videoRes.status}`);
            (err as any).status = videoRes.status;
            throw err;
          }

          const videoText = await videoRes.text();
          let videoData;
          try {
            videoData = JSON.parse(videoText);
          } catch (parseErr) {
            console.error(`[Resolver] Failed to parse player server response text: ${videoText}`);
            const err = new Error('Invalid JSON received from player server');
            (err as any).status = 502;
            throw err;
          }

          const playableUrl = videoData.securedLink || videoData.videoSource;
          if (!playableUrl) {
            const err = new Error('No direct playable source URL found in video player payload');
            (err as any).status = 404;
            throw err;
          }

          console.log(`[Resolver] Resolved direct stream URL: ${playableUrl}`);
          return {
            success: true,
            url: playableUrl,
            image: videoData.videoImage || '',
            originalEmbed: embedUrl
          };
        },
        ttlSeconds,
        staleThresholdMs
      );

      return res.json(result);
    } catch (err: any) {
      const statusCode = err.status || 500;
      if (statusCode === 404) {
        console.warn('[Resolver Info] Stream not found (404) in resolve-anova-stream:', err.message);
      } else {
        console.error('[Resolver Error] Error in resolve-anova-stream:', err);
      }
      return res.status(statusCode).json({
        success: false,
        error: err.message || 'Unknown stream resolution error'
      });
    }
  });

  // Vite integration
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[Full-Stack Server] Running on http://localhost:${PORT}`);
  });
}

startServer();
