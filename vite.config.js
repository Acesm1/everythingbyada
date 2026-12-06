import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  return {
    plugins: [react()],
    // Expose only the hosted project's public URL and publishable key.
    define: {
      'import.meta.env.VITE_HOSTED_SUPABASE_URL': JSON.stringify(env.SUPABASE_URL || env.VITE_HOSTED_SUPABASE_URL || ''),
      'import.meta.env.VITE_HOSTED_SUPABASE_ANON_KEY': JSON.stringify(
        env.SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY || env.VITE_HOSTED_SUPABASE_ANON_KEY || '',
      ),
    },
    server: {
      host: '0.0.0.0',
      port: 3000,
      proxy: {
        '/api': {
          target: 'http://localhost:4000',
          changeOrigin: true,
        },
      },
    },
    preview: {
      host: '0.0.0.0',
      port: 4173,
    },
  };
});
