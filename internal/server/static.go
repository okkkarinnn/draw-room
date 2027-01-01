package server

import (
	"io/fs"
	"mime"
	"net/http"
)

func init() {
	// На Windows типы берутся из реестра, и .js может оказаться text/plain.
	mime.AddExtensionType(".js", "text/javascript; charset=utf-8")
	mime.AddExtensionType(".css", "text/css; charset=utf-8")
	mime.AddExtensionType(".svg", "image/svg+xml")
	mime.AddExtensionType(".woff2", "font/woff2")
}

const contentPolicy = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; " +
	"font-src 'self'; media-src blob:; connect-src 'self' ws: wss:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

// addStatic раздаёт собранный клиент. Главная и комната — одна страница,
// нужный экран клиент выбирает по адресу.
func addStatic(mux *http.ServeMux, dist fs.FS) {
	page := func(w http.ResponseWriter, r *http.Request) {
		html, err := fs.ReadFile(dist, "index.html")
		if err != nil {
			http.Error(w, "Клиент не собран. Выполните: npm --prefix web ci; npm --prefix web run build",
				http.StatusServiceUnavailable)
			return
		}
		h := w.Header()
		h.Set("Content-Type", "text/html; charset=utf-8")
		h.Set("Cache-Control", "no-cache")
		h.Set("Content-Security-Policy", contentPolicy)
		h.Set("Referrer-Policy", "same-origin")
		h.Set("X-Content-Type-Options", "nosniff")
		if r.PathValue("code") != "" {
			h.Set("X-Robots-Tag", "noindex") // ссылка на комнату — это доступ в неё
		}
		w.Write(html)
	}
	mux.HandleFunc("GET /{$}", page)
	mux.HandleFunc("GET /r/{code}", page)

	files := http.FileServerFS(dist)
	mux.HandleFunc("GET /assets/{file}", func(w http.ResponseWriter, r *http.Request) {
		// В именах файлов хеш содержимого, поэтому их можно хранить вечно.
		if _, err := fs.Stat(dist, "assets/"+r.PathValue("file")); err == nil {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		}
		w.Header().Set("X-Content-Type-Options", "nosniff")
		files.ServeHTTP(w, r)
	})
	mux.Handle("GET /favicon.svg", files)
	mux.Handle("GET /apple-touch-icon.png", files)
}
