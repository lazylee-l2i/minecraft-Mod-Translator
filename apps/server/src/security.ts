import type { FastifyInstance } from 'fastify';
import type { AppConfig } from './config';

const DEV_PORT = 5173;
const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function allowedHosts(cfg: Pick<AppConfig, 'port' | 'devOrigins'>, port = cfg.port): Set<string> {
  const ports = [port, ...(cfg.devOrigins ? [DEV_PORT] : [])];
  const out = new Set<string>();
  for (const h of LOCAL_HOSTS) for (const p of ports) out.add(`${h}:${p}`);
  return out;
}

export function allowedOrigins(cfg: Pick<AppConfig, 'port' | 'devOrigins'>, port = cfg.port): Set<string> {
  return new Set([...allowedHosts(cfg, port)].map((h) => `http://${h}`));
}

/**
 * - Host header must be loopback (DNS rebinding defence)
 * - state-changing requests: Origin (when present) must be ourselves or the Vite dev server;
 *   browser cross-site requests (Sec-Fetch-Site) and `Origin: null` are refused.
 */
export function registerSecurity(app: FastifyInstance, cfg: AppConfig, getPort: () => number): void {
  app.addHook('onRequest', async (req, reply) => {
    const port = getPort();
    const host = (req.headers.host ?? '').toLowerCase();
    if (!allowedHosts(cfg, port).has(host)) {
      return reply.code(403).send({ error: 'forbidden_host', message: '허용되지 않은 Host 헤더입니다.' });
    }
    if (!SAFE_METHODS.has(req.method)) {
      const origin = req.headers.origin;
      if (origin !== undefined && !allowedOrigins(cfg, port).has(origin.toLowerCase())) {
        return reply.code(403).send({ error: 'forbidden_origin', message: '허용되지 않은 Origin입니다.' });
      }
      const site = req.headers['sec-fetch-site'];
      if (origin === undefined && (site === 'cross-site' || site === 'same-site')) {
        return reply.code(403).send({ error: 'forbidden_origin', message: '교차 사이트 요청은 허용되지 않습니다.' });
      }
    }
  });
}
