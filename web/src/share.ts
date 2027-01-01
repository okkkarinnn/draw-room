/** Копирует ссылку, а где Clipboard API недоступен, показывает её выделенной. */
export async function shareLink(notify: (text: string) => void): Promise<void> {
  const { url, note } = await roomLink()
  try {
    await navigator.clipboard.writeText(url) // по HTTP в локальной сети clipboard нет
    notify(`Ссылка скопирована. ${note}`.trim())
  } catch {
    showLink(url, note)
  }
}

/** Ссылка с localhost работает только здесь, поэтому берём адрес компьютера в сети. */
async function roomLink(): Promise<{ url: string; note: string }> {
  if (!['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) return { url: location.href, note: '' }
  try {
    const { ip } = (await (await fetch('/api/lan')).json()) as { ip: string }
    if (ip) {
      const url = new URL(location.href)
      url.hostname = ip
      return { url: url.href, note: 'Её можно открыть на телефоне в той же сети.' }
    }
  } catch {
    // Адрес не узнали: отдаём обычную ссылку с предупреждением.
  }
  return { url: location.href, note: 'Она откроется только на этом компьютере.' }
}

function showLink(url: string, note: string): void {
  const dialog = document.createElement('dialog')
  dialog.className = 'share'
  dialog.innerHTML = `
    <form method="dialog">
      <label>Скопируй ссылку<input type="text" readonly /></label>
      <p></p>
      <button class="primary">Готово</button>
    </form>`
  const input = dialog.querySelector('input')!
  input.value = url
  dialog.querySelector('p')!.textContent = note
  dialog.addEventListener('close', () => dialog.remove())
  input.addEventListener('focus', () => input.select())
  document.body.append(dialog)
  dialog.showModal()
  input.focus()
  input.setSelectionRange(0, input.value.length) // iOS не выделяет через select()
}
