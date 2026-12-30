import { defineConfig } from 'vitest/config';
import { assetDownsamplePlugin, coverImagePreloadPlugin } from './scripts/assetDownsamplePlugin';
import { resolveDevHttpsConfig } from './scripts/httpsCert';

export default defineConfig(({ command }) => {
  const enableHttps =
    command === 'serve' && !process.env.VITEST && process.env.DISABLE_HTTPS !== '1';
  const https = enableHttps ? resolveDevHttpsConfig() : undefined;

  return {
    base: '/skigame/',
    plugins: [assetDownsamplePlugin(), coverImagePreloadPlugin()],
    optimizeDeps: {
      exclude: ['jolt-physics'],
    },
    build: {
      rollupOptions: {
        output: {
          manualChunks(id: string): string | undefined {
            const normalized = id.replace(/\\/g, '/');
            if (normalized.includes('vite/preload-helper')) {
              return 'preload-helper';
            }
            if (normalized.includes('?url') || /\.wasm(?:\?|$)/i.test(normalized)) {
              return undefined;
            }
            if (normalized.includes('/node_modules/three/')) {
              return 'vendor-three';
            }
            if (normalized.includes('/node_modules/jolt-physics/')) {
              return 'vendor-jolt';
            }
            return undefined;
          },
        },
      },
    },
    ...(https
      ? {
          server: { https, host: true },
          preview: { https, host: true },
        }
      : {}),
    test: {
      environment: 'node',
      include: ['src/**/*.test.ts', 'scripts/**/*.test.ts'],
      setupFiles: ['./src/test/joltSetup.ts'],
    },
  };
});
