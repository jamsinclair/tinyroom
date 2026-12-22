import {gzipSync} from 'node:zlib'
import {build} from 'tsdown'

// Includes TinyPeer.
const limit = 8500

const {bundles} = await build({
  config: false,
  entry: 'src/index.ts',
  dts: false,
  minify: true,
  platform: 'neutral',
  deps: {alwaysBundle: ['tinypeer']},
  target: 'es2024',
  // Bundlers drop comments when they minify an app.
  outputOptions: {comments: false},
  write: false,
  // Otherwise this empties dist.
  clean: false,
  logLevel: 'silent'
})
const code = bundles
  .flatMap(({chunks}) => chunks)
  .map(chunk => (chunk.type === 'chunk' ? chunk.code : ''))
  .join('')
const size = gzipSync(code, {level: 9}).length

console.log(
  `Bundle: ${code.length} bytes minified, ${size} bytes gzipped (limit ${limit})`
)

if (size > limit) {
  process.exitCode = 1
}
