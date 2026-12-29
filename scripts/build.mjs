import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { applyPatch } from 'diff'
import { build } from 'esbuild'
import pkg from '../package.json' with { type: 'json' }

// 原生 QueueDock 没有公开编辑入口。只在构建时给锁定版本加上外部编辑回调。
const conversation = '@deepseek-ai/dsh-client-ui-conversation'
const queue = fileURLToPath(import.meta.resolve(conversation + '/src/client/queue/QueueDock.tsx'))
const patch = await readFile(new URL('queue.patch', import.meta.url), 'utf8')
const contents = applyPatch(await readFile(queue, 'utf8'), patch)
if (contents === false) throw new Error('无法应用 DSH QueueDock 补丁')
const licenses = await Promise.all([[conversation, 'LICENSE'], ['idb-keyval', 'LICENCE']].map(async ([name, file]) => {
  const text = await readFile(new URL(file, import.meta.resolve(name + '/package.json')), 'utf8')
  return `/*! ${name}\n${text.trim()} */`
}))

await mkdir(new URL('../dist/', import.meta.url), { recursive: true })
const result = await build({
  absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
  entryPoints: ['src/client.js'],
  outfile: 'dist/client.js',
  bundle: true,
  write: false,
  jsx: 'automatic',
  format: 'cjs',
  platform: 'browser',
  external: pkg.dsh.client.external,
  loader: { '.css': 'text', '.module.css': 'local-css' },
  plugins: [{
    name: 'queue-dock',
    setup(builder) {
      builder.onLoad({ filter: /QueueDock\.tsx$/ }, ({ path }) => path === queue ? { contents, loader: 'tsx' } : undefined)
    },
  }],
  banner: {
    js: `${licenses.join('\n')}\nwindow.__ModuleLoader__.load({ id: ${JSON.stringify(pkg.name)}, factory: (require) => { const module = { exports: {} };`,
  },
  footer: { js: 'return module.exports; }' },
})
// 队列使用 DSH 原组件自带的 CSS Modules，由宿主负责装卸。
const client = result.outputFiles.find(file => file.path.endsWith('.js'))
const styles = result.outputFiles.find(file => file.path.endsWith('.css'))
await writeFile(client.path, `${client.text.trimEnd()}, meta: () => ({ stylesheets: { 'client.css': { text: () => ${JSON.stringify(styles.text)} } } }) });\n`)
