import { cp, mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import { build } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {
    build: { externalizeDeps: false },
    plugins: [{
      name: 'deck-resources',
      async buildStart() {
        for (const file of ['index', 'dom', 'editor', 'geometry', 'inspect', 'manipulate', 'selection']) this.addWatchFile(resolve('src/agent/' + file + '.ts'))
        await build({
          configFile: false,
          build: {
            outDir: 'out/resources/editor',
            lib: { entry: 'src/agent/index.ts', name: 'SlidewrightAgent', formats: ['iife'], fileName: () => 'agent.js' }
          }
        })
        this.addWatchFile(resolve('src/agent/presentation.ts'))
        await build({
          configFile: false,
          build: {
            outDir: 'out/resources/present',
            lib: { entry: 'src/agent/presentation.ts', name: 'SlidewrightPresentation', formats: ['iife'], fileName: () => 'control.js' }
          }
        })
        // Build the isolated renderer in dev as well. It only loads bundled app files.
        const pdf = resolve('out/resources/pdf')
        this.addWatchFile(resolve('src/pdf/render.ts'))
        this.addWatchFile(resolve('src/pdf/index.html'))
        await build({
          configFile: false, root: resolve('src/pdf'),
          build: {
            outDir: pdf, emptyOutDir: true,
            rolldownOptions: { input: resolve('src/pdf/index.html'), external: ['pdfjs-dist'],
              output: { paths: { 'pdfjs-dist': '/pdf.mjs' } } }
          }
        })
        const library = resolve('node_modules/pdfjs-dist')
        await Promise.all([
          ...['cmaps', 'standard_fonts', 'wasm', 'iccs'].map(dir => cp(resolve(library, dir), resolve(pdf, dir), { recursive: true })),
          cp(resolve(library, 'build/pdf.min.mjs'), resolve(pdf, 'pdf.mjs')),
          cp(resolve(library, 'build/pdf.worker.min.mjs'), resolve(pdf, 'pdf.worker.mjs')),
          cp(resolve(library, 'LICENSE'), resolve(pdf, 'LICENSE'))
        ])
        const resources = resolve('out/resources')
        await mkdir(resources + '/runtime', { recursive: true })
        await Promise.all([
          cp('src/main/features/claude/guard.cjs', resources + '/claude-guard.cjs'),
          cp('../../packages/runtime/src', resources + '/runtime', { recursive: true }),
          cp('../../packages/runtime/themes', resources + '/runtime/themes', { recursive: true }),
          cp('../../examples/tour', resources + '/tour', { recursive: true, filter: p => !p.endsWith('/.slidewright') })
        ])
      }
    }]
  },
  preload: { build: { rolldownOptions: {
    input: { index: resolve('src/preload/index.ts'), pdf: resolve('src/preload/pdf.ts') },
    output: { format: 'cjs', entryFileNames: '[name].cjs' }
  } } },
  renderer: { plugins: [react()] }
})
