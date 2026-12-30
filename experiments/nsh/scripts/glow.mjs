// Two frames of features/session/new-session/glow-shader.ts, evaluated at
// build time. No WebGL context, display timer or per-frame JS in the native app.
import { Buffer } from 'node:buffer'
import { URL } from 'node:url'
import { readFile, writeFile } from 'node:fs/promises'
import { crc32, deflateSync } from 'node:zlib'
import ts from 'typescript'

const fract = (x) => x - Math.floor(x)
const smooth = (a, b, x) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}
const mix = (a, b, u) => a + u * (b - a)
function noise(x, y, z) {
  const i = Math.floor(x),
    j = Math.floor(y),
    k = Math.floor(z)
  x -= i
  y -= j
  z -= k
  function corner(a, b, c) {
    const l = i + a,
      m = j + b,
      n = k + c
    const grad = (t) => 2 * fract(Math.sin(t) * 43758.5453) - 1
    return (
      grad(l * 127.1 + m * 311.7 + n * 74.7) * (x - a) +
      grad(l * 269.5 + m * 183.3 + n * 246.1) * (y - b) +
      grad(l * 113.5 + m * 271.9 + n * 124.6) * (z - c)
    )
  }
  const curve = (t) => t * t * t * (t * (t * 6 - 15) + 10)
  const line = (b, c) => mix(corner(0, b, c), corner(1, b, c), curve(x))
  const plane = (c) => mix(line(0, c), line(1, c), curve(y))
  return mix(plane(0), plane(1), curve(z))
}
function pixel(x, y, t) {
  const swell = noise(x / 330, y / 330, t * 0.5) + 0.3 * noise(x / 170, y / 170, t * 0.7 + 5)
  const reach = Math.max(44, 104 + 105 * swell)
  const dx = Math.max(0, Math.abs(x) - 320 + 16)
  const dy = Math.max(0, Math.abs(y) - 69 + 16)
  const edge = Math.exp(-Math.pow(Math.max(0, Math.hypot(dx, dy) - 16) / reach, 1.1))
  const haze = Math.exp(-1.6 * ((x / 560) ** 2 + (y / 330) ** 2))
  const shade = mix(1, 0.62, smooth(40, 150, y) * smooth(620, 120, Math.abs(x)))
  const alpha = (edge * 0.36 + haze * 0.1) * shade
  const angle = 0.35 * Math.sin(t * 0.35) + 0.25
  const along =
    (x / 400) * Math.cos(angle) +
    (y / 260) * Math.sin(angle) +
    0.75 * noise(x / 420, y / 420, t * 0.4 + 11)
  const mixAt = smooth(-1.15, 1.15, along)
  const low = mixAt < 0.4 ? 0 : mixAt < 0.72 ? 1 : 2
  const stops = [0, 0.4, 0.72, 1]
  return [low, smooth(stops[low], stops[low + 1], mixAt), alpha]
}

// PNG scanlines are straight RGBA, not the premultiplied WebGL output.
function png(w, h, rgba) {
  const u32 = (n) => {
    const b = Buffer.alloc(4)
    b.writeUInt32BE(n)
    return b
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data])
    return Buffer.concat([u32(data.length), body, u32(crc32(body))])
  }
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', Buffer.concat([u32(w), u32(h), Buffer.from([8, 6, 0, 0, 0])])),
    chunk('IDAT', deflateSync(rgba)),
    chunk('IEND', Buffer.alloc(0)),
  ])
}
export async function glow(root, worker, colors) {
  const css = await readFile(
    new URL('src/renderer/src/styles/affect/new-session.css', root),
    'utf8',
  )
  const tokens = [
    ...css.matchAll(
      /--start-glow-\d: oklch\(from var\(--([\w-]+)\) ([.\d]+) ([.\d]+) (?:calc\()?h(?: ([+-]) (\d+))?\)?\);/g,
    ),
  ]
  const strengths = [...css.matchAll(/--start-glow-strength: ([\d.]+);/g)].map((m) => Number(m[1]))
  if (tokens.length !== 8 || strengths.length !== 2) throw new Error('Review glow palette')
  const code = await readFile(new URL('src/shared/code-contrast.ts', root), 'utf8')
  const functions = code.slice(code.indexOf('function clamp01'), code.indexOf('/**\n * Adjusts'))
  const mod = new URL('../out/oklch.mjs', import.meta.url)
  await writeFile(
    mod,
    ts.transpileModule(functions + '\nexport {rgbToOklch,oklchToRgb}', {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    }).outputText,
  )
  const { rgbToOklch, oklchToRgb } = await import(mod.href)
  const palettes = [0, 1].map((index) =>
    tokens.slice(index * 4, index * 4 + 4).map(([, name, l, c, sign, turn]) => {
      const [r, g, b] = colors[name][index]
        .slice(1)
        .match(/../g)
        .map((s) => parseInt(s, 16) / 255)
      const angle =
        rgbToOklch({ r, g, b, a: 1 }).h +
        (Number(turn ?? 0) * (sign === '-' ? -1 : 1) * Math.PI) / 180
      const col = oklchToRgb(Number(l), Number(c), angle, 1)
      return [col.r, col.g, col.b]
    }),
  )
  const animation = await readFile(
    new URL('src/renderer/src/features/session/new-session/glow.ts', root),
    'utf8',
  )
  const value = (k) => Number(animation.match(new RegExp('const ' + k + ' = ([.0-9]+)'))[1])
  const timing = {
    start: value('START_TIME'),
    driftSeconds: 9,
    quiet: value('QUIET'),
    pace: value('QUIET_PACE'),
    rate: Math.floor(1000 / value('FRAME_MS')),
  }
  const themes = palettes.map(([a, b, c, d], i) => ({
    cool: [...a, 1],
    violet: [...b, 1],
    rose: [...c, 1],
    warm: [...d, 1],
    strength: strengths[i],
  }))
  await writeFile(
    new URL('../generated/glow.ts', worker),
    'export const timing = ' +
      JSON.stringify(timing) +
      '\nexport const themes = ' +
      JSON.stringify(themes) +
      ' as const\n',
  )
  const width = 600,
    height = 400,
    stride = 1 + width * 4
  for (const [phase, suffix] of ['', '-alt'].entries()) {
    const images = palettes.map(() => Buffer.alloc(stride * height))
    for (let j = 0; j < height; j++)
      for (let i = 0; i < width; i++) {
        const [low, u, alpha] = pixel(
          (i + 0.5 - width / 2) * 3,
          (j + 0.5 - height / 2) * 3,
          (timing.start + phase * timing.driftSeconds) * 0.32,
        )
        const start = stride * j + 1 + 4 * i
        images.forEach((buf, index) => {
          const palette = palettes[index]
          for (let k = 0; k < 3; k++)
            buf[start + k] = Math.round(255 * mix(palette[low][k], palette[low + 1][k], u))
          buf[start + 3] = Math.round(255 * alpha * strengths[index])
        })
      }
    for (const [i, name] of ['light', 'dark'].entries()) {
      await writeFile(
        new URL('glow-' + name + suffix + '.png', worker),
        png(width, height, images[i]),
      )
    }
  }
}
