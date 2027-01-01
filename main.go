package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strconv"
	"syscall"

	"draw-room/internal/server"
	"draw-room/web"
)

func main() {
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	ln, err := net.Listen("tcp", ":"+port)
	if err != nil {
		return err
	}
	lim := server.DefaultLimits()
	rooms := server.New(lim)
	if v := os.Getenv("TRUST_PROXY"); v != "" {
		if rooms.TrustProxy, err = strconv.ParseBool(v); err != nil {
			return fmt.Errorf("TRUST_PROXY: нужно 1 или 0, а не %q", v)
		}
	}
	srv := &http.Server{
		Handler:           rooms.Handler(web.Dist()),
		ReadHeaderTimeout: lim.HeaderTimeout,
		IdleTimeout:       lim.IdleTimeout,
	}
	failed := make(chan error, 1)
	go func() { failed <- srv.Serve(ln) }()
	log.Printf("На этом компьютере: http://localhost:%s", port)
	if rooms.TrustProxy {
		log.Print("Доверяю заголовкам прокси X-Forwarded-Host и X-Forwarded-Proto")
	} else if ip := server.LanIP(); ip != "" {
		log.Printf("В той же сети:      http://%s:%s", ip, port)
	}

	select {
	case err := <-failed:
		return err
	case <-ctx.Done():
	}
	stop() // второй Ctrl+C завершит процесс сразу
	log.Print("Завершаю работу")
	deadline, cancel := context.WithTimeout(context.Background(), lim.ShutdownTimeout)
	defer cancel()
	// Shutdown из net/http не ждёт WebSocket, поэтому комнаты закрываются отдельно.
	return errors.Join(rooms.Shutdown(deadline), srv.Shutdown(deadline))
}
