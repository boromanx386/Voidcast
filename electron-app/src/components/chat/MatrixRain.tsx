import { useEffect, useRef } from 'react'

const GLYPHS = Array.from('ｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ0123456789:=*+<>')
/** Caps very fast displays near 120 fps. */
const MIN_FRAME_MS = 7.5
/** Glyph changes per second in each column. */
const MUTATIONS = 4
/** Cell size in px, opacity, and speed in rows per second per depth layer, far to near. */
const LAYERS = [
  { cell: 11, alpha: 0.35, speed: 7, spacing: 1.6 },
  { cell: 17, alpha: 1, speed: 11, spacing: 1.5 },
]

/** `y` is the leading edge and `length` the trail, both in rows. */
type Drop = { y: number; speed: number; length: number }

function makeDrop(rows: number, speed: number, scattered: boolean): Drop {
  const length = 8 + Math.random() * 22
  return {
    // The first fill starts mid-fall, so the screen is never empty after opening.
    y: scattered ? Math.random() * (rows + length) : -Math.random() * rows * 0.6,
    speed: speed * (0.6 + Math.random() * 0.8),
    length,
  }
}

function makeCanvas(width: number, height: number) {
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, width)
  canvas.height = Math.max(1, height)
  return { canvas, ctx: canvas.getContext('2d') }
}

/** One vertical beam, stretched per drop: a faded green tail ending in a pale head. */
function makeBeam(): HTMLCanvasElement {
  const { canvas, ctx } = makeCanvas(1, 256)
  if (!ctx) return canvas
  const gradient = ctx.createLinearGradient(0, 0, 0, 256)
  gradient.addColorStop(0, 'rgba(31, 216, 90, 0)')
  gradient.addColorStop(0.5, 'rgba(31, 216, 90, 0.3)')
  gradient.addColorStop(0.9, 'rgba(31, 216, 90, 0.8)')
  gradient.addColorStop(0.95, 'rgba(220, 255, 228, 1)')
  gradient.addColorStop(1, 'rgba(220, 255, 228, 0)')
  ctx.fillStyle = gradient
  ctx.fillRect(0, 0, 1, 256)
  return canvas
}

/**
 * Two-layer code rain behind the Matrix theme. `active` (an agent is working) speeds it up.
 *
 * Glyphs sit still in a grid and beams of light slide over them: each frame paints one beam
 * per column, then cuts the result to the glyph shapes in a single blit. Motion is smooth to
 * the pixel, and the cost does not grow with the number of visible glyphs.
 */
export function MatrixRain({ active = false }: { active?: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const activeRef = useRef(active)

  useEffect(() => {
    activeRef.current = active
  }, [active])

  useEffect(() => {
    const canvas = canvasRef.current
    const parent = canvas?.parentElement
    const ctx = canvas?.getContext('2d')
    if (!canvas || !parent || !ctx) return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return

    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const beam = makeBeam()
    const layers = LAYERS.map((layer) => ({
      ...layer,
      size: Math.ceil(layer.cell * dpr),
      pitch: Math.round(layer.cell * layer.spacing * dpr),
      rows: 0,
      drops: [] as Drop[],
      glyphs: makeCanvas(1, 1),
      buffer: makeCanvas(1, 1),
    }))
    let width = 0
    let height = 0
    let raf = 0
    let last = 0
    let boost = 1

    const putGlyph = (layer: (typeof layers)[number], column: number, row: number) => {
      const target = layer.glyphs.ctx
      if (!target) return
      const { size, pitch } = layer
      target.clearRect(column * pitch, row * size, size, size)
      // Mirrored, as code rain traditionally is.
      target.setTransform(-1, 0, 0, 1, column * pitch + size / 2, (row + 0.5) * size)
      target.fillText(GLYPHS[(Math.random() * GLYPHS.length) | 0] ?? '0', 0, 0)
      target.setTransform(1, 0, 0, 1, 0, 0)
    }

    const resize = () => {
      width = Math.floor(parent.clientWidth * dpr)
      height = Math.floor(parent.clientHeight * dpr)
      // Zero while this screen is hidden behind Options; draw() idles until it returns.
      if (!width || !height || (canvas.width === width && canvas.height === height)) return
      canvas.width = width
      canvas.height = height
      for (const layer of layers) {
        layer.rows = Math.ceil(height / layer.size)
        const columns = Math.ceil(width / layer.pitch)
        layer.drops.length = Math.min(layer.drops.length, columns)
        while (layer.drops.length < columns) {
          layer.drops.push(makeDrop(layer.rows, layer.speed, true))
        }
        layer.buffer = makeCanvas(width, height)
        layer.glyphs = makeCanvas(width, height)
        const target = layer.glyphs.ctx
        if (!target) continue
        target.font = `${Math.floor(layer.size * 0.9)}px 'MS Gothic', 'Noto Sans Mono CJK JP', monospace`
        target.textAlign = 'center'
        target.textBaseline = 'middle'
        for (let column = 0; column < columns; column++) {
          for (let row = 0; row < layer.rows; row++) putGlyph(layer, column, row)
        }
      }
    }

    const draw = (now: number) => {
      raf = requestAnimationFrame(draw)
      if (now - last < MIN_FRAME_MS || !width || !height) return
      // Clamped, so the rain resumes instead of leaping after the window was hidden.
      const dt = Math.min(now - last, 100) / 1000
      last = now
      // Ease between calm and busy instead of jumping.
      boost += ((activeRef.current ? 2.2 : 1) - boost) * (1 - Math.exp(-dt * 1.5))
      ctx.clearRect(0, 0, width, height)

      for (const layer of layers) {
        const { size, pitch, rows, drops, glyphs } = layer
        const paint = layer.buffer.ctx
        if (!paint) continue
        paint.globalCompositeOperation = 'source-over'
        paint.clearRect(0, 0, width, height)
        drops.forEach((drop, column) => {
          drop.y += drop.speed * boost * dt
          const top = (drop.y - drop.length) * size
          paint.drawImage(beam, column * pitch, top, size, drop.length * size)
          if (Math.random() < dt * MUTATIONS) {
            const row = Math.floor(drop.y - Math.random() * drop.length)
            if (row >= 0 && row < rows) putGlyph(layer, column, row)
          }
          if (drop.y - drop.length > rows) drops[column] = makeDrop(rows, layer.speed, false)
        })
        paint.globalCompositeOperation = 'destination-in'
        paint.drawImage(glyphs.canvas, 0, 0)
        ctx.globalAlpha = layer.alpha
        ctx.drawImage(layer.buffer.canvas, 0, 0)
      }
    }

    resize()
    raf = requestAnimationFrame(draw)
    const observer = new ResizeObserver(resize)
    observer.observe(parent)
    return () => {
      cancelAnimationFrame(raf)
      observer.disconnect()
    }
  }, [])

  return <canvas ref={canvasRef} className="matrix-rain" aria-hidden="true" />
}
