import { defineConfig } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { reactRouter } from "@react-router/dev/vite";

export default defineConfig({
  plugins: [cloudflare({ ...(process.env.ERP_WRANGLER_CONFIG?{configPath:process.env.ERP_WRANGLER_CONFIG}:{}),viteEnvironment: { name: "ssr" } }), reactRouter()],
});
