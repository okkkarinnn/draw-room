// Package server хранит комнаты и обслуживает протокол из docs/protocol.md.
package server

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"

	"github.com/coder/websocket"
)

const (
	codeAlphabet = "abcdefghjkmnpqrstuvwxyz23456789"
	codeLength   = 12
	createBytes  = 1 << 10 // тело POST /api/rooms
)

// Server — все комнаты процесса.
type Server struct {
	lim Limits

	// TrustProxy разрешает брать адрес сайта из X-Forwarded-Host и
	// X-Forwarded-Proto. Включать, только если сервер доступен лишь через прокси,
	// который сам задаёт эти заголовки: иначе их подставит кто угодно.
	// Задаётся до вызова Handler.
	TrustProxy bool

	mu     sync.Mutex
	rooms  map[string]*room
	closed bool
	wg     sync.WaitGroup // комнаты и соединения; Add только под mu и до closed
}

func New(lim Limits) *Server {
	return &Server{lim: lim, rooms: map[string]*room{}}
}

// Handler обслуживает протокол и раздаёт собранный клиент из dist.
func (s *Server) Handler(dist fs.FS) http.Handler {
	mux := http.NewServeMux()
	addStatic(mux, dist)
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) {
		w.Write([]byte("ok"))
	})
	mux.HandleFunc("POST /api/rooms", s.handleCreate)
	mux.HandleFunc("GET /api/lan", handleLan)
	mux.HandleFunc("GET /ws/{code}", s.handleWS)
	if !s.TrustProxy {
		return mux
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// Прокси мог заменить Host на внутренний. Дальше по коду везде нужен внешний.
		if host := lastValue(r.Header, "X-Forwarded-Host"); host != "" {
			r.Host = host
		}
		mux.ServeHTTP(w, r)
	})
}

// lastValue — значение от ближайшего прокси, если их было несколько.
func lastValue(h http.Header, name string) string {
	all := strings.Split(strings.Join(h.Values(name), ","), ",")
	return strings.TrimSpace(all[len(all)-1])
}

// Shutdown отключает всех с кодом 1001 и ждёт завершения, пока жив ctx.
func (s *Server) Shutdown(ctx context.Context) error {
	s.mu.Lock()
	if !s.closed {
		s.closed = true
		for _, r := range s.rooms {
			close(r.quit)
		}
	}
	s.mu.Unlock()

	done := make(chan struct{})
	go func() {
		s.wg.Wait()
		close(done)
	}()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// createRoom возвращает пустой код, если места нет или сервер завершается.
func (s *Server) createRoom(sheet string) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed || len(s.rooms) >= s.lim.Rooms {
		return ""
	}
	code := newCode()
	for s.rooms[code] != nil {
		code = newCode()
	}
	r := newRoom(&s.lim, sheet)
	s.rooms[code] = r
	s.wg.Go(func() {
		r.run()
		s.mu.Lock()
		delete(s.rooms, code)
		s.mu.Unlock()
	})
	return code
}

func (s *Server) room(code string) *room {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.rooms[code]
}

func (s *Server) track() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.closed {
		return false
	}
	s.wg.Add(1)
	return true
}

func newCode() string {
	out := make([]byte, 0, codeLength)
	var buf [32]byte
	for {
		rand.Read(buf[:])
		for _, b := range buf {
			// Отбрасываем хвост диапазона, чтобы символы были равновероятны.
			if int(b) >= 256-256%len(codeAlphabet) {
				continue
			}
			if out = append(out, codeAlphabet[int(b)%len(codeAlphabet)]); len(out) == codeLength {
				return string(out)
			}
		}
	}
}

// sameOrigin пропускает только страницы, открытые с того же адреса, по которому
// пришёл запрос: localhost, адрес в локальной сети или домен. Список адресов
// не нужен. Прокси Vite сохраняет Host страницы, поэтому работает и он.
func (s *Server) sameOrigin(r *http.Request) bool {
	u, err := url.Parse(r.Header.Get("Origin"))
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || !strings.EqualFold(u.Host, r.Host) {
		return false
	}
	if proto := lastValue(r.Header, "X-Forwarded-Proto"); s.TrustProxy && proto != "" {
		return strings.EqualFold(u.Scheme, proto)
	}
	return true
}

func (s *Server) handleCreate(w http.ResponseWriter, r *http.Request) {
	if !s.sameOrigin(r) {
		http.Error(w, "forbidden origin", http.StatusForbidden)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	body := struct {
		Sheet string `json:"sheet"`
	}{defaultSheet}
	data, err := io.ReadAll(http.MaxBytesReader(w, r.Body, createBytes))
	if err == nil && len(data) > 0 {
		err = json.Unmarshal(data, &body)
	}
	if _, known := sheets[body.Sheet]; err != nil || !known {
		w.WriteHeader(http.StatusBadRequest)
		w.Write([]byte(`{"error":"bad_request"}`))
		return
	}
	code := s.createRoom(body.Sheet)
	if code == "" {
		w.WriteHeader(http.StatusServiceUnavailable)
		w.Write([]byte(`{"error":"too_many_rooms"}`))
		return
	}
	w.WriteHeader(http.StatusCreated)
	json.NewEncoder(w).Encode(map[string]string{"code": code})
}

func (s *Server) handleWS(w http.ResponseWriter, r *http.Request) {
	if !s.sameOrigin(r) {
		http.Error(w, "forbidden origin", http.StatusForbidden)
		return
	}
	if !s.track() {
		http.Error(w, "shutting down", http.StatusServiceUnavailable)
		return
	}
	defer s.wg.Done()
	ws, err := websocket.Accept(w, r, nil)
	if err != nil {
		return // Accept уже ответил
	}
	defer ws.CloseNow()
	ws.SetReadLimit(s.lim.MessageBytes)

	room := s.room(r.PathValue("code"))
	if room == nil {
		ws.Close(closeNoRoom, "")
		return
	}
	h, code := s.readHello(ws, room)
	if code != 0 {
		ws.Close(code, "")
		return
	}
	c := newClient(ws, &s.lim, h.Key, h.Name)
	defer c.cancel()
	snap, code := room.join(c)
	if code != 0 {
		ws.Close(code, "")
		return
	}
	defer room.leave(c)
	c.run(room, snap)
}

func (s *Server) readHello(ws *websocket.Conn, room *room) (h hello, code websocket.StatusCode) {
	got := make(chan struct{})
	defer close(got)
	go func() {
		t := time.NewTimer(s.lim.HelloTimeout)
		defer t.Stop()
		select {
		case <-got:
		case <-t.C:
			ws.Close(closeBadMessage, "")
		case <-room.stopped:
			ws.Close(closeShutdown, "")
		}
	}()
	typ, data, err := ws.Read(context.Background())
	if err != nil || typ != websocket.MessageText || json.Unmarshal(data, &h) != nil || h.T != "hello" {
		return h, closeBadMessage
	}
	if h.V != protocolVersion {
		return h, closeVersion
	}
	if !isHexID(h.Key) {
		return h, closeBadMessage
	}
	return h, 0
}
