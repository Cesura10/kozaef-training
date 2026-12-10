import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Salida de compilación de Cloudflare/OpenNext y repositorio privado: no es código del proyecto.
    ".open-next/**",
    ".wrangler/**",
    "docs/privado/**",
    // Proyecto independiente con su propio package.json.
    "agente-whatsapp/**",
  ]),
]);

export default eslintConfig;
