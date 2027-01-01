import { HUES, MAX_NAME, type User } from './protocol.ts'
import { trimName } from './identity.ts'

/** Участники кружками, первым — я. Нажатие открывает список с именами. */
export class People {
  private readonly users = new Map<number, User>()
  private you = 0
  private name: string
  private readonly faces: HTMLButtonElement
  private readonly card: HTMLElement
  private readonly input: HTMLInputElement
  private readonly others: HTMLElement
  private readonly renamed: (name: string) => void

  constructor(root: HTMLElement, name: string, renamed: (name: string) => void) {
    this.name = name
    this.renamed = renamed
    root.innerHTML = `
      <button type="button" class="me" aria-expanded="false" title="Кто в комнате и твоё имя"></button>
      <div class="names" hidden>
        <label>Твоё имя<input class="rename" type="text" enterkeyhint="done" autocomplete="off" /></label>
        <ul aria-label="Остальные участники"></ul>
      </div>`
    this.faces = root.querySelector('button')!
    this.card = root.querySelector('.names')!
    this.input = root.querySelector('input')!
    this.input.maxLength = MAX_NAME
    this.others = root.querySelector('ul')!
    this.faces.addEventListener('click', () => this.toggle(this.card.hidden === true))
    this.input.addEventListener('change', () => this.save())
    this.input.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.isComposing) return
      this.save()
      this.toggle(false)
    })
    root.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || this.card.hidden) return
      this.input.value = this.name
      this.toggle(false)
      this.faces.focus()
    })
    document.addEventListener('pointerdown', (e) => {
      if (!this.card.hidden && !root.contains(e.target as Node)) {
        this.save()
        this.toggle(false)
      }
    })
    this.render()
  }

  load(you: number, users: User[]): void {
    this.you = you
    this.users.clear()
    for (const u of users) this.users.set(u.user, u)
    this.name = this.users.get(you)?.name ?? this.name
    this.render()
  }

  get(user: number): User | undefined {
    return this.users.get(user)
  }

  set(u: User): void {
    this.users.set(u.user, u)
    if (u.user === this.you) this.name = u.name
    this.render()
  }

  delete(user: number): void {
    this.users.delete(user)
    this.render()
  }

  private render(): void {
    const others = [...this.users.values()].filter((u) => u.user !== this.you)
    this.faces.replaceChildren(face(this.name, this.users.get(this.you)?.hue), ...others.map((u) => face(u.name, u.hue)))
    this.faces.setAttribute('aria-label', `В комнате: ${[`${this.name} (ты)`, ...others.map((u) => u.name)].join(', ')}`)
    if (document.activeElement !== this.input) this.input.value = this.name
    this.others.replaceChildren(
      ...others.map((u) => {
        const li = document.createElement('li')
        const name = document.createElement('span')
        name.textContent = u.name
        li.append(face(u.name, u.hue), name)
        return li
      }),
    )
  }

  private toggle(open: boolean): void {
    this.card.hidden = !open
    this.faces.setAttribute('aria-expanded', String(open))
    // На телефоне клавиатура закрыла бы список, поэтому её открывает сам человек.
    if (open && !matchMedia('(pointer: coarse)').matches) this.input.select()
  }

  private save(): void {
    const name = trimName(this.input.value)
    if (name && name !== this.name) {
      this.name = name
      this.renamed(name)
    }
    this.input.value = this.name
    this.render()
  }
}

/** Первая буква или цифра имени. */
export function initial(name: string): string {
  return (name.match(/[\p{L}\p{N}]/u)?.[0] ?? [...name][0] ?? '?').toUpperCase()
}

function face(name: string, hue: number | undefined): HTMLElement {
  const el = document.createElement('i')
  el.className = 'face'
  el.textContent = initial(name)
  if (hue !== undefined) {
    const { hex, ink } = HUES[hue % HUES.length]!
    el.style.setProperty('--hue', hex)
    el.classList.toggle('dark', !ink)
  }
  return el
}
