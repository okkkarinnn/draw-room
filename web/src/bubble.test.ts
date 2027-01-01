import assert from 'node:assert/strict'
import { test } from 'node:test'
import { boxFor, cleanText, keepInside, keepTail, layout, LEADING, LETTERS, ROOM, tailReach, wrap } from './bubble.ts'
import { HEIGHT, WIDTH, type BubbleKind } from './protocol.ts'
import type { Point } from './view.ts'

const measure = (text: string) => [...text].length * 0.55
const KINDS = Object.keys(ROOM) as BubbleKind[]
const TEXTS = ['Да', 'Ұйықтап қалдым, кешір!', 'Сәлем! Қалың қалай, әжеңнің үйі өте жақын ба?', 'я'.repeat(120), 'слово '.repeat(20)]

test('перенос не теряет буквы и не делает строки шире', () => {
  for (const text of TEXTS) {
    for (const width of [0.6, 3, 7]) {
      const lines = wrap(text, width, measure)
      assert.equal(lines.join('').replaceAll(' ', ''), text.replaceAll(' ', ''))
      for (const l of lines) assert.ok(measure(l) <= width || [...l].length === 1, l)
    }
  }
})

test('бабл под текст вмещает его обычными буквами', () => {
  for (const kind of KINDS) {
    for (const text of TEXTS) {
      const box = boxFor(kind, text, measure)
      assert.ok(box[0] <= WIDTH && box[1] <= HEIGHT)
      assert.equal(layout({ kind, box, text, fixed: false }, measure).size, LETTERS, `${kind}: ${text}`)
    }
  }
})

test('после изменения размера буквы подстраиваются и остаются внутри', () => {
  for (const kind of KINDS) {
    for (const text of TEXTS) {
      let last = 0
      for (const box of [[60, 40], [200, 130], [900, 600]] as Point[]) {
        const { lines, size } = layout({ kind, box, text, fixed: true }, measure)
        assert.ok(lines.length * size * LEADING <= box[1] * ROOM[kind][1] + 1e-6)
        for (const l of lines) assert.ok(measure(l) * size <= box[0] * ROOM[kind][0] + 1e-6)
        assert.ok(size > last, 'в большем бабле буквы крупнее')
        last = size
      }
    }
  }
})

test('хвостик не прячется под выросшим баблом', () => {
  const tail = keepTail('speech', [0, 90], [160, 100], [400, 300])
  assert.ok(tailReach(tail, [400, 300]) > 1.3)
  assert.deepEqual(keepTail('speech', [0, 400], [160, 100], [400, 300]), [0, 400])
  assert.deepEqual(keepTail('speech', [0, 0], [160, 100], [400, 300]), [0, 0], 'убранный хвостик не появляется')
})

test('бабл не выходит за лист', () => {
  for (const at of [[-50, -50], [WIDTH + 50, HEIGHT + 50], [800, 500]] as Point[]) {
    const [x, y] = keepInside(at, [300, 200])
    assert.ok(x >= 150 && x <= WIDTH - 150 && y >= 100 && y <= HEIGHT - 100)
  }
})

test('текст чистится, но разметка и казахские буквы остаются текстом', () => {
  assert.equal(cleanText('а\nб\u202eв'), 'а бв')
  assert.equal(cleanText('<b>әғқңөұүһі</b>'), '<b>әғқңөұүһі</b>')
  assert.equal([...cleanText('😀'.repeat(130))].length, 120)
})
