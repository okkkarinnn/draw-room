// Package web встраивает собранный клиент в исполняемый файл.
package web

import (
	"embed"
	"io/fs"
)

//go:embed all:dist
var files embed.FS

// Dist возвращает содержимое web/dist.
func Dist() fs.FS {
	dist, err := fs.Sub(files, "dist")
	if err != nil {
		panic(err) // путь задан в коде
	}
	return dist
}
