import { MAX_NAME, randomId } from './protocol.ts'

/** Секрет участника. Свой у каждой вкладки, переживает перезагрузку. */
export function participantKey(): string {
  let key = sessionStorage.getItem('key')
  if (!key) {
    key = randomId()
    sessionStorage.setItem('key', key)
  }
  return key
}

const WHO = ['Ёж', 'Лис', 'Кот', 'Енот', 'Бобр', 'Барсук', 'Филин', 'Морж', 'Тюлень', 'Дятел', 'Хомяк', 'Краб']
const KIND = ['Рыжий', 'Тихий', 'Ловкий', 'Важный', 'Сонный', 'Смелый', 'Добрый', 'Быстрый', 'Хитрый', 'Весёлый']

export function randomName(random: () => number = Math.random): string {
  const pick = (list: string[]) => list[Math.floor(random() * list.length)]!
  return `${pick(KIND)} ${pick(WHO)}`
}

/** Обрезает так же, как сервер: по символам Unicode. */
export function trimName(name: string): string {
  return [...name.trim()].slice(0, MAX_NAME).join('').trim()
}

/**
 * Выбранное человеком имя помнит браузер. Случайное помнит только вкладка,
 * чтобы две вкладки одного браузера не назывались одинаково.
 */
export function loadName(): string {
  const chosen = localStorage.getItem('name')
  if (chosen) return chosen
  const name = sessionStorage.getItem('name') ?? randomName()
  sessionStorage.setItem('name', name)
  return name
}

export function saveName(name: string): void {
  localStorage.setItem('name', name)
}

/** Свой цвет, #rrggbb. Помнит браузер. */
export function loadColor(): string {
  const color = localStorage.getItem('color') ?? ''
  return /^#[0-9a-f]{6}$/i.test(color) ? color : '#f08bb8'
}

export function saveColor(color: string): void {
  localStorage.setItem('color', color)
}
