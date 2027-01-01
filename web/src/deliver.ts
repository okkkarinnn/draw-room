/** Отдаёт готовый файл: на телефоне через системное меню, иначе загрузкой. */
export async function deliver(blob: Blob, name: string, extension: string): Promise<void> {
  const day = new Date().toLocaleDateString('sv') // 2026-12-31
  const file = new File([blob], `${name}-${day}.${extension}`, { type: blob.type })
  // Системное меню есть только на телефонах и только по HTTPS.
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] })
      return
    } catch (e) {
      if ((e as DOMException).name === 'AbortError') return // человек закрыл меню
    }
  }
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = file.name
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
}
