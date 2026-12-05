import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  // Vercel's Supabase integration provides these names without VITE_. Map only
  // the public endpoint and publishable key into Vite for the browser fallback.
  // Never expose SUPABASE_SECRET_KEY or SUPABASE_SERVICE_ROLE_KEY here.
  define: {
    'import.meta.env.VITE_HOSTED_SUPABASE_URL': JSON.stringify(process.env.SUPABASE_URL || ''),
    'import.meta.env.VITE_HOSTED_SUPABASE_ANON_KEY': JSON.stringify(process.env.SUPABASE_PUBLISHABLE_KEY || ''),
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
});
