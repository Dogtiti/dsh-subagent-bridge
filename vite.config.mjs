import { defineConfig } from 'vite'

// DSH evaluates a single synchronous factory. React belongs to its module
// loader. Keep the scoped stylesheet in the factory, not a global CSS asset.
export default defineConfig({
  publicDir: false,
  esbuild: { jsx: 'automatic' },
  build: {
    outDir: 'dist',
    cssCodeSplit: false,
    lib: { entry: 'ui/client.tsx', formats: ['cjs'], fileName: () => 'client.js' },
    rollupOptions: {
      external: ['react', 'react-dom', 'react/jsx-runtime'],
      output: { exports: 'named', inlineDynamicImports: true },
    },
  },
  plugins: [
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
