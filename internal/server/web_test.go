package server

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/http/httputil"
	"net/url"
	"strings"
	"testing"
	"testing/fstest"

	"github.com/coder/websocket"
)

func TestSameOrigin(t *testing.T) {
	t.Parallel()
	for _, tt := range []struct {
		name, host, origin string
		want               bool
	}{
		{"этот компьютер", "localhost:8080", "http://localhost:8080", true},
		{"телефон по адресу компьютера", "192.168.1.5:8080", "http://192.168.1.5:8080", true},
		{"IPv6", "[fe80::1]:8080", "http://[fe80::1]:8080", true},
		{"имя компьютера, другой регистр", "My-PC:8080", "http://my-pc:8080", true},
		{"страница Vite через прокси", "localhost:5173", "http://localhost:5173", true},
		{"Vite с телефона", "192.168.1.5:5173", "http://192.168.1.5:5173", true},
		{"домен с HTTPS", "draw.example", "https://draw.example", true},

		{"чужой сайт", "localhost:8080", "https://evil.example", false},
		{"чужой сайт на адрес в сети", "192.168.1.5:8080", "http://evil.example", false},
		{"другой порт того же компьютера", "localhost:8080", "http://localhost:3000", false},
		{"другой компьютер в сети", "192.168.1.5:8080", "http://192.168.1.6:8080", false},
		{"похожее начало", "localhost:8080", "http://localhost:8080.evil.example", false},
		{"адрес в имени пользователя", "localhost:8080", "http://localhost:8080@evil.example", false},
		{"нет заголовка", "localhost:8080", "", false},
		{"null", "localhost:8080", "null", false},
		{"не http", "localhost:8080", "file://localhost:8080", false},
	} {
		t.Run(tt.name, func(t *testing.T) {
			r := httptest.NewRequest("GET", "/ws/x", nil)
			r.Host = tt.host
			if tt.origin != "" {
				r.Header.Set("Origin", tt.origin)
			}
			if got := New(testLimits()).sameOrigin(r); got != tt.want {
				t.Fatalf("Host %q, Origin %q: %v", tt.host, tt.origin, got)
			}
		})
	}
}

// Прокси с другим портом ведёт себя как Vite: Host остаётся от страницы.
func TestWebSocketThroughDevProxy(t *testing.T) {
	t.Parallel()
	e := newEnv(t, testLimits())
	target, _ := url.Parse(e.http.URL)
	proxy := httptest.NewServer(&httputil.ReverseProxy{Rewrite: func(r *httputil.ProxyRequest) {
		r.SetURL(target)
		r.Out.Host = r.In.Host
	}})
	defer proxy.Close()
	dial := func(origin string) (*websocket.Conn, *http.Response, error) {
		ctx, cancel := context.WithTimeout(context.Background(), waitLimit)
		defer cancel()
		return websocket.Dial(ctx, proxy.URL+"/ws/"+e.newRoom(), &websocket.DialOptions{
			HTTPHeader: http.Header{"Origin": {origin}},
		})
	}
	ws, _, err := dial(proxy.URL)
	if err != nil {
		t.Fatalf("страница за прокси отклонена: %v", err)
	}
	ws.CloseNow()
	if _, res, err := dial("http://evil.example"); err == nil || res == nil || res.StatusCode != http.StatusForbidden {
		t.Fatalf("чужой сайт через прокси: %v", err)
	}
}

func TestStatic(t *testing.T) {
	t.Parallel()
	get := func(dist fstest.MapFS, path string) (*http.Response, string) {
		w := httptest.NewRecorder()
		New(testLimits()).Handler(dist).ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		body, _ := io.ReadAll(w.Result().Body)
		return w.Result(), string(body)
	}
	dist := fstest.MapFS{
		"index.html":     {Data: []byte("<p>страница")},
		"assets/a-1.js":  {Data: []byte("1")},
		"assets/a-1.css": {Data: []byte("a{}")},
	}
	for _, path := range []string{"/", "/r/abcdefghjkmn"} {
		if res, body := get(dist, path); res.StatusCode != 200 || body != "<p>страница" || res.Header.Get("Content-Security-Policy") == "" {
			t.Fatalf("%s: %d %q", path, res.StatusCode, body)
		}
	}
	for path, typ := range map[string]string{"/assets/a-1.js": "text/javascript", "/assets/a-1.css": "text/css"} {
		if res, _ := get(dist, path); res.StatusCode != 200 || !strings.HasPrefix(res.Header.Get("Content-Type"), typ) {
			t.Fatalf("%s: %d %q", path, res.StatusCode, res.Header.Get("Content-Type"))
		}
	}
	for _, path := range []string{"/assets/none.js", "/nope", "/r/a/b"} {
		if res, _ := get(dist, path); res.StatusCode != 404 || res.Header.Get("Cache-Control") != "" {
			t.Fatalf("%s: %d", path, res.StatusCode)
		}
	}
	if res, body := get(fstest.MapFS{}, "/"); res.StatusCode != 503 || !strings.Contains(body, "npm") {
		t.Fatalf("без сборки: %d %q", res.StatusCode, body)
	}
}

func TestLanAddressOnlyForThisComputer(t *testing.T) {
	t.Parallel()
	h := New(testLimits()).Handler(fstest.MapFS{})
	r := httptest.NewRequest("GET", "/api/lan", nil)
	r.RemoteAddr = "127.0.0.1:5"
	r.Header.Set("X-Forwarded-For", "203.0.113.9")
	w := httptest.NewRecorder()
	if h.ServeHTTP(w, r); w.Code != 404 {
		t.Fatalf("адрес отдан через прокси: %d", w.Code)
	}
	for addr, want := range map[string]int{"127.0.0.1:5": 200, "[::1]:5": 200, "192.168.1.7:5": 404} {
		r := httptest.NewRequest("GET", "/api/lan", nil)
		r.RemoteAddr = addr
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Code != want {
			t.Fatalf("%s: %d, нужно %d", addr, w.Code, want)
		}
	}
}

// Прокси принимает HTTPS и обращается к серверу по внутреннему имени.
func TestOriginBehindHTTPSProxy(t *testing.T) {
	t.Parallel()
	for _, tt := range []struct {
		name                       string
		trust                      bool
		host, origin, fHost, proto string
		want                       int
	}{
		{"прокси сохраняет Host, настройка не нужна", false, "draw.example", "https://draw.example", "", "https", 101},
		{"прокси меняет Host, доверие включено", true, "app:8080", "https://draw.example", "draw.example", "https", 101},
		{"прокси меняет Host, доверие выключено", false, "app:8080", "https://draw.example", "draw.example", "https", 403},
		{"подделанный заголовок без доверия", false, "draw.example", "https://evil.example", "evil.example", "https", 403},
		{"чужой сайт при доверии", true, "app:8080", "https://evil.example", "draw.example", "https", 403},
		{"страница по http при https-сайте", true, "app:8080", "http://draw.example", "draw.example", "https", 403},
		{"цепочка прокси: верим ближайшему", true, "app:8080", "https://draw.example", "evil.example, draw.example", "http, https", 101},
		{"доверие включено, заголовков нет", true, "draw.example", "https://draw.example", "", "", 101},
	} {
		t.Run(tt.name, func(t *testing.T) {
			s := New(testLimits())
			s.TrustProxy = tt.trust
			srv := httptest.NewServer(s.Handler(fstest.MapFS{}))
			defer srv.Close()
			h := http.Header{"Origin": {tt.origin}}
			if tt.fHost != "" {
				h.Set("X-Forwarded-Host", tt.fHost)
			}
			if tt.proto != "" {
				h.Set("X-Forwarded-Proto", tt.proto)
			}
			ctx, cancel := context.WithTimeout(context.Background(), waitLimit)
			defer cancel()
			ws, res, err := websocket.Dial(ctx, srv.URL+"/ws/"+s.createRoom(defaultSheet), &websocket.DialOptions{HTTPHeader: h, Host: tt.host})
			if res == nil || res.StatusCode != tt.want {
				t.Fatalf("ответ %v, ошибка %v, нужно %d", res, err, tt.want)
			}
			if ws != nil {
				ws.CloseNow()
			}
			s.Shutdown(ctx)
		})
	}
}
