import { buildApp } from './app';

const { app, cfg } = await buildApp({}, { logger: true });
try {
  await app.listen({ host: '127.0.0.1', port: cfg.port });
} catch (e) {
  console.error(`서버 시작 실패: ${(e as Error).message}`);
  process.exit(1);
}
console.log(`MC Mod Translator: http://127.0.0.1:${cfg.port}  (데이터: ${cfg.dataDir})${cfg.webDist ? '' : '  [web 빌드 없음: API만 제공]'}`);

const stop = () => {
  app.close().finally(() => process.exit(0));
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
