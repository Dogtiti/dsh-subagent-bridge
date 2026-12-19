import { defineConfig } from 'vite'
import tailwindcss from '@tailwindcss/vite'
import { basename } from 'node:path'
import { fileURLToPath } from 'node:url'

// DSH evaluates a single synchronous factory. React belongs to its module
// loader. Keep the scoped stylesheet in the factory, not a global CSS asset.
export default defineConfig({
  publicDir: false,
  // check:ui enforces unique module names across all features.
  css: {
    modules: {
      generateScopedName: (local, file) => `dsb_${basename(file, '.module.css')}_${local}`,
    },
  },
  resolve: { alias: { '@': fileURLToPath(new URL('./ui', import.meta.url)) } },
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
  esbuild: { jsx: 'automatic' },
  build: {
    outDir: 'dist',
    cssCodeSplit: false,
    lib: { entry: 'ui/client.tsx', formats: ['cjs'], fileName: () => 'client.js' },
    rollupOptions: {
      onwarn(warning, report) {
        // DSH only loads this code in the browser, never on a React server.
        if (warning.code === 'MODULE_LEVEL_DIRECTIVE' && warning.message.includes('use client')) return
        report(warning)
      },
      external: ['react', 'react-dom', 'react/jsx-runtime'],
      output: { exports: 'named', inlineDynamicImports: true },
    },
  },
  plugins: [
    tailwindcss(),
    {
      name: 'dsh-native-client',
      enforce: 'post',
      generateBundle(_, bundle) {
        const css = Object.values(bundle).find((file) => file.fileName.endsWith('.css'))
        const entry = bundle['client.js']
        if (!css || !entry || !entry.code.includes('__STUDIO_CSS__')) this.error('Incomplete Studio client')
        delete bundle[css.fileName]
        entry.code =
          'window.__ModuleLoader__.load({id:"dsh-subagent-bridge",factory(require){const exports={};\n' +
          entry.code.replace('__STUDIO_CSS__', () => JSON.stringify(css.source)) +
          '\nreturn exports}});\n'
      },
    },
  ],
})
