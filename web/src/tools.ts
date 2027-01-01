import { paint } from './paint.ts'
import { PAPER, type BubbleKind, type Tool } from './protocol.ts'

// Инструменты стоят в пенале остриём вверх. Цветные части берут --pen.
// Всё нарисовано одинаково: плоская заливка и контур тушью.
const BODY: Record<Tool, string> = {
  pen: `
    <path fill="#ff7a2f" d="M11 46h10l1 50H10z"/>
    <path fill="#ffc93c" d="M10 38h12v10H10z"/>
    <path fill="#fff3dc" d="M16 4l7 22q1 8-4 12h-6q-5-4-4-12z"/>
    <path class="tint" d="M16 4l4.2 13.5h-8.4z"/>
    <path fill="none" d="M16 17v9"/><circle class="solid" cx="16" cy="28" r="1.6"/>`,
  marker: `
    <path class="tint" d="M11 13l10-7v18H11z"/>
    <path fill="#8fa3c7" d="M9 23h14v9H9z"/>
    <rect fill="#fff3dc" x="5" y="31" width="22" height="66" rx="3"/>
    <path class="tint" d="M5 40h22v9H5z"/>`,
  hatch: `
    <path fill="none" d="M9 7v18M16 4v21M23 7v18"/>
    <path class="tint" d="M5 24h22l-4 13H9z"/>
    <path fill="#8fa3c7" d="M10 37h12v8H10z"/>
    <path fill="#d7263d" d="M10 45h12l-1 52H11z"/>`,
  eraser: `
    <rect fill="#fff3dc" x="5" y="13" width="22" height="40" rx="7"/>
    <path fill="#2f6fde" d="M4 36h24v61H4z"/>
    <path fill="#fff3dc" d="M4 42h24v6H4z"/>`,
}

export const TOOLS: { tool: Tool; name: string }[] = [
  { tool: 'pen', name: 'Перо' },
  { tool: 'marker', name: 'Маркер' },
  { tool: 'hatch', name: 'Штриховка' },
  { tool: 'eraser', name: 'Ластик' },
]

/** Кнопки баблов: те же формы, что и на листе. */
export const BUBBLES: { kind: BubbleKind; name: string; shape: string }[] = [
  { kind: 'speech', name: 'Речь', shape: '<path d="M20 5c9 0 15 4 15 10s-6 10-15 10l-9 7 2-8C8 22 5 19 5 15 5 9 11 5 20 5z"/>' },
  { kind: 'thought', name: 'Мысль', shape: '<path d="M11 24a6 6 0 0 1-3-10 6 6 0 0 1 7-7 7 7 0 0 1 11 0 6 6 0 0 1 7 7 6 6 0 0 1-4 10 7 7 0 0 1-9 1 7 7 0 0 1-9-1z"/><circle cx="12" cy="30" r="2.400"/><circle cx="7" cy="33.500" r="1.400"/>' },
  { kind: 'shout', name: 'Крик', shape: '<path d="M20 3l3 6 7-4-1 7 8 1-6 5 5 6-8-1 0 7-6-4-10 8 3-10-9 0 6-6-6-5 8-1-1-7 6 4z"/>' },
]
export const drawKind = (shape: string): string => `<svg class="balloon" viewBox="0 0 40 36" aria-hidden="true">${shape}</svg>`

export const drawTool = (tool: Tool): string =>
  `<svg class="object" viewBox="0 0 32 96" aria-hidden="true">${BODY[tool]}</svg>`

/** Мазок выбранной кистью в том же масштабе, что и на листе. */
export function drawSample(canvas: HTMLCanvasElement, tool: Tool, color: number, size: number, k: number): void {
  const dpr = Math.min(devicePixelRatio, 2)
  const width = canvas.clientWidth, height = canvas.clientHeight
  if (!width) return
  canvas.width = width * dpr
  canvas.height = height * dpr
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = PAPER
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.scale(k * dpr, k * dpr)
  const w = width / k, h = height / k
  const pts: number[] = [], thick: number[] = []
  const bend = tool === 'hatch' ? 0.02 : 0.2 // штриховка нагляднее на ровном мазке
  for (let i = 0; i <= 32; i++) {
    const t = i / 32
    pts.push(w * (0.12 + 0.76 * t), h * (0.5 - bend * Math.sin(t * Math.PI * 2)))
    thick.push(Math.round(95 - 45 * Math.sin(t * Math.PI)))
  }
  // Ластик на чистой бумаге не виден, поэтому под ним штриховка.
  if (tool === 'eraser') {
    paint(ctx, { id: '5eed5eed', tool: 'hatch', color: 0x14213d, size: 2, pts: [0, h / 2, w, h / 2], w: [] })
  }
  paint(ctx, { id: '5eed5eed', tool, color, size, pts, w: thick })
}
