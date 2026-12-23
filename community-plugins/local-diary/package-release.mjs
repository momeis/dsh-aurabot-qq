import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { crc32 } from 'node:zlib'
import { buildDiary } from './build.mjs'

const fromPackage = path => new URL(path, import.meta.url)
const json = value => JSON.stringify(value, null, 2) + '\n'

// Store-only ZIP with fixed timestamps. The allowlist below controls every path.
function zip(files) {
  const locals = [], central = []
  const date = 33 // 1980-01-01 in DOS date format
  let offset = 0, centralSize = 0
  for (const [path, data] of files) {
    const name = Buffer.from(path)
    const checksum = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(date, 12)
    local.writeUInt32LE(checksum, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(name.length, 26)
    locals.push(local, name, data)

    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50)
    entry.writeUInt16LE(20, 4)
    entry.writeUInt16LE(20, 6)
    entry.writeUInt16LE(date, 14)
    entry.writeUInt32LE(checksum, 16)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(data.length, 24)
    entry.writeUInt16LE(name.length, 28)
    entry.writeUInt32LE(offset, 42)
    central.push(entry, name)
    offset += local.length + name.length + data.length
    centralSize += entry.length + name.length
  }
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, ...central, end])
}

export async function packageDiary({ ref = 'local-diary-market' } = {}) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(ref) || ref.includes('..')) {
    throw new Error('Use a GitHub branch name without slashes for market submission.')
  }
  await buildDiary()
  const pkg = JSON.parse(await readFile(fromPackage('package.json'), 'utf8'))
  const match = /^@([a-z0-9][a-z0-9-]*)\/([a-z0-9][a-z0-9-]{0,39})$/.exec(pkg.name)
  const repo = /^(https:\/\/github\.com\/([a-z0-9][a-z0-9-]*)\/[a-zA-Z0-9_.-]+)\.git$/.exec(pkg.repository.url)
  if (!match || !repo || repo[2] !== match[1]) throw new Error('Package scope must match the GitHub owner.')
  if (!/^\d+\.\d+\.\d+$/.test(pkg.version)) throw new Error('Expected a stable plugin version.')

  const [, owner, name] = match
  const id = `${owner}/${name}`
  const tag = `${name}-v${pkg.version}`
  const file = `${owner}-${tag}.zip`
  const paths = ['package.json', 'lib/index.js', 'dist/panel.js', 'README.md']
  const files = await Promise.all(paths.map(async path => [path, await readFile(fromPackage(path))]))
  files.push(['LICENSE', await readFile(fromPackage('../../LICENSE'))])
  const bytes = zip(files)
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  const artifact = { url: `${repo[1]}/releases/download/${tag}/${file}`, size: bytes.length, sha256 }
  const source = `${repo[1]}/blob/${ref}/${pkg.repository.directory}/package.json`
  const version = { version: pkg.version, artifact }
  const mirror = `artifacts/${sha256}.zip`
  const market = {
    schema: 2,
    generatedAt: new Date().toISOString(),
    entries: [{
      id, owner, name, packageName: pkg.name, version: pkg.version, source,
      displayName: pkg.aurabot.displayName,
      minPluginVersion: pkg.aurabot.minPluginVersion,
      api: pkg.aurabot.api,
      artifact: { ...artifact, mirror },
    }],
  }
  await mkdir(fromPackage('dist/local-market/artifacts/'), { recursive: true })
  await mkdir(fromPackage('dist/release-preview/.aurabot/'), { recursive: true })
  await Promise.all([
    writeFile(fromPackage(`dist/${file}`), bytes),
    writeFile(fromPackage(`dist/local-market/${mirror}`), bytes),
    writeFile(fromPackage('dist/local-market/market.json'), json(market)),
    writeFile(fromPackage('dist/release-preview/.aurabot/versions.json'), json({ [pkg.name]: version })),
    writeFile(fromPackage('dist/release-preview/registry.jsonl'), JSON.stringify(source) + '\n'),
    writeFile(fromPackage('dist/release.json'), json({ tag, file, packageName: pkg.name, ...version })),
  ])
  return { tag, file, packageName: pkg.name, ...version }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const result = await packageDiary({ ref: process.argv[2] })
  process.stdout.write(json(result))
}
