package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"github.com/coder/websocket"
)

const waitLimit = 20 * time.Second

// testLimits — рабочие лимиты без ограничения частоты: тесты шлют быстрее человека.
func testLimits() Limits {
	l := DefaultLimits()
	l.MessageRate, l.MessageBurst = 1e9, 1e9
	return l
}

type env struct {
	t    *testing.T
	s    *Server
	http *httptest.Server
}

func newEnv(t *testing.T, lim Limits) *env {
	t.Helper()
	e := &env{t: t, s: New(lim)}
	e.http = httptest.NewServer(e.s.Handler(fstest.MapFS{}))
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), waitLimit)
		defer cancel()
		if err := e.s.Shutdown(ctx); err != nil {
			t.Errorf("сервер не остановился: %v", err)
		}
		e.http.Close()
	})
	return e
}

func (e *env) newRoom() string { return e.newSheet(defaultSheet) }

func (e *env) newSheet(sheet string) string {
	e.t.Helper()
	code := e.s.createRoom(sheet)
	if code == "" {
		e.t.Fatal("комната не создана")
	}
	return code
}

// serverStrokes — список штрихов в том виде, в каком его видел бы новичок.
func (e *env) serverStrokes(code string) []mStroke {
	e.t.Helper()
	got := make(chan []byte, 1)
	r := e.s.room(code)
	if r == nil || !r.do(func() {
		views := make([]strokeView, len(r.strokes))
		for i, s := range r.strokes {
			views[i] = s.strokeView
		}
		got <- encode(views)
	}) {
		e.t.Fatal("комнаты нет")
	}
	var list []mStroke
	if err := json.Unmarshal(<-got, &list); err != nil {
		e.t.Fatal(err)
	}
	return list
}

type mStroke struct {
	N     int       `json:"n"`
	ID    string    `json:"id"`
	User  int       `json:"user"`
	Tool  string    `json:"tool"`
	Color int       `json:"color"`
	Size  int       `json:"size"`
	Frame int       `json:"frame"`
	Done  bool      `json:"done"`
	Pts   []float64 `json:"pts"`
	W     []int     `json:"w"`
}

// mBubble — бабл глазами клиента.
type mBubble struct {
	N       int       `json:"n"`
	ID      string    `json:"id"`
	Author  int       `json:"author"`
	Kind    string    `json:"kind"`
	At      []float64 `json:"at"`
	Box     []float64 `json:"box"`
	Tail    []float64 `json:"tail"`
	Text    string    `json:"text"`
	By      int       `json:"by"`
	Lock    int       `json:"lock"`
	Fixed   bool      `json:"fixed"`
	Touched bool      `json:"touched"`
}

// serverBubbles — баблы в том виде, в каком их видел бы новичок.
func (e *env) serverBubbles(code string) []mBubble {
	e.t.Helper()
	got := make(chan []byte, 1)
	r := e.s.room(code)
	if r == nil || !r.do(func() { got <- encode(r.bubblesMsg().List) }) {
		e.t.Fatal("комнаты нет")
	}
	list := []mBubble{}
	if err := json.Unmarshal(<-got, &list); err != nil {
		e.t.Fatal(err)
	}
	return list
}

type serverMsg struct {
	mStroke
	T      string     `json:"t"`
	Seq    int        `json:"seq"`
	You    int        `json:"you"`
	Count  int        `json:"count"`
	Users  []userInfo `json:"users"`
	List   []mStroke  `json:"list"`
	From   int        `json:"from"`
	Name   string     `json:"name"`
	Hue    int        `json:"hue"`
	Op     string     `json:"op"`
	Reason string     `json:"reason"`
	At     []float64  `json:"at"`
	Sheet  string     `json:"sheet"`
}

// tc — тестовый клиент. Повторяет правила настоящего: проверяет seq и from.
type tc struct {
	t  *testing.T
	ws *websocket.Conn

	mu      sync.Mutex
	ready   bool
	you     int
	seq     int
	count   int
	parts   int
	maxPart int
	strokes map[string]*mStroke
	bubbles map[string]*mBubble
	sheet   string
	users   map[int]userInfo
	cursors map[int][]float64
	rejects []string // "op:reason"
	pongs   int
	raw     strings.Builder
	keepRaw bool
	closed  websocket.StatusCode // 0 — открыт, -1 — обрыв без кода
}

func (e *env) dial(code string) *websocket.Conn {
	e.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), waitLimit)
	defer cancel()
	ws, _, err := websocket.Dial(ctx, e.http.URL+"/ws/"+code, &websocket.DialOptions{
		HTTPHeader: http.Header{"Origin": {e.http.URL}},
	})
	if err != nil {
		e.t.Fatal(err)
	}
	ws.SetReadLimit(1 << 20)
	e.t.Cleanup(func() { ws.CloseNow() })
	return ws
}

// connect здоровается, но ничего не читает, пока не вызван start.
func (e *env) connect(code, key, name string) *tc {
	e.t.Helper()
	c := &tc{t: e.t, ws: e.dial(code), strokes: map[string]*mStroke{}, bubbles: map[string]*mBubble{}, users: map[int]userInfo{}, cursors: map[int][]float64{}}
	c.send(map[string]any{"t": "hello", "v": protocolVersion, "key": key, "name": name})
	return c
}

func (c *tc) start() *tc { go c.pump(); return c }

// join входит и ждёт ready.
func (e *env) join(code, key, name string) *tc {
	e.t.Helper()
	c := e.connect(code, key, name).start()
	c.wait("ready", func() bool { return c.ready })
	return c
}

func (c *tc) pump() {
	for {
		_, data, err := c.ws.Read(context.Background())
		c.mu.Lock()
		if err != nil {
			c.closed = websocket.CloseStatus(err)
			if c.closed == 0 {
				c.closed = -1
			}
			c.mu.Unlock()
			return
		}
		c.apply(data)
		c.mu.Unlock()
	}
}

func (c *tc) apply(data []byte) {
	if c.keepRaw {
		c.raw.Write(data)
	}
	var m serverMsg
	if err := json.Unmarshal(data, &m); err != nil {
		c.t.Errorf("плохой JSON: %v", err)
		return
	}
	switch m.T {
	case "begin", "append", "end", "undo", "join", "leave", "rename",
		"bubble", "restore", "place", "lock", "text", "remove":
		if !c.ready {
			c.t.Errorf("%s пришёл до ready", m.T)
		}
		if m.Seq != c.seq+1 {
			c.t.Errorf("%s: seq %d после %d", m.T, m.Seq, c.seq)
		}
		c.seq = m.Seq
	}
	if c.applyBubble(m, data) {
		return
	}
	s := c.strokes[m.ID]
	switch m.T {
	case "append", "end", "undo":
		if s == nil {
			c.t.Errorf("%s для неизвестного штриха", m.T)
			return
		}
	}
	switch m.T {
	case "welcome":
		c.you, c.seq, c.count, c.sheet = m.You, m.Seq, m.Count, m.Sheet
		for _, u := range m.Users {
			c.users[u.User] = u
		}
	case "strokes":
		c.parts++
		c.maxPart = max(c.maxPart, len(data))
		for _, s := range m.List {
			if c.strokes[s.ID] != nil {
				c.t.Errorf("штрих %s дважды в снимке", s.ID)
			}
			c.strokes[s.ID] = &s
		}
	case "ready":
		if len(c.strokes) != c.count {
			c.t.Errorf("в снимке %d штрихов, обещано %d", len(c.strokes), c.count)
		}
		c.ready = true
	case "begin":
		if s != nil {
			c.t.Errorf("второй begin для %s", m.ID)
		}
		c.strokes[m.ID] = &m.mStroke
	case "append":
		if m.From != len(s.Pts)/2 {
			c.t.Errorf("append from %d, есть %d", m.From, len(s.Pts)/2)
		}
		s.Pts = append(s.Pts, m.Pts...)
		s.W = append(s.W, m.W...)
	case "end":
		s.Done = true
	case "undo":
		delete(c.strokes, m.ID)
	case "join":
		c.users[m.User] = userInfo{m.User, m.Name, m.Hue}
	case "leave":
		delete(c.users, m.User)
	case "rename":
		u := c.users[m.User]
		u.Name = m.Name
		c.users[m.User] = u
	case "cursor":
		c.cursors[m.User] = m.At
	case "reject":
		c.rejects = append(c.rejects, m.Op+":"+m.Reason)
	case "pong":
		c.pongs++
	case "tick":
		if m.Seq != c.seq {
			c.t.Errorf("tick %d, а seq %d", m.Seq, c.seq)
		}
	}
}

// applyBubble применяет события баблов по правилам протокола. false — сообщение не о них.
func (c *tc) applyBubble(m serverMsg, data []byte) bool {
	c.t.Helper()
	b := c.bubbles[m.ID]
	switch m.T {
	case "bubbles":
		var all struct{ List []*mBubble }
		if err := json.Unmarshal(data, &all); err != nil {
			c.t.Error(err)
		}
		for _, b := range all.List {
			c.bubbles[b.ID] = b
		}
		return true
	case "bubble", "restore":
		if b != nil {
			c.t.Errorf("второй %s для %s", m.T, m.ID)
		}
		b = new(mBubble)
		if err := json.Unmarshal(data, b); err != nil {
			c.t.Error(err)
		}
		c.bubbles[m.ID] = b
		return true
	case "undo", "remove":
		if b == nil {
			return m.T == "remove"
		}
		delete(c.bubbles, m.ID)
		return true
	case "place", "lock", "text":
	default:
		return false
	}
	if b == nil {
		c.t.Errorf("%s для неизвестного бабла", m.T)
		return true
	}
	var change struct {
		At, Box, Tail []float64
		Text          string
	}
	if err := json.Unmarshal(data, &change); err != nil {
		c.t.Error(err)
	}
	if m.User != 0 && m.User != b.Author {
		b.Touched = true
	}
	if change.At != nil {
		b.At = change.At
	}
	if change.Tail != nil {
		b.Tail = change.Tail
	}
	if change.Box != nil {
		b.Box = change.Box
		b.Fixed = b.Fixed || m.T == "place"
	}
	if m.T == "lock" {
		b.Lock = m.User
	}
	if m.T == "text" {
		b.Text, b.By = change.Text, m.User
	}
	return true
}

func (c *tc) bubbleList() []mBubble {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]mBubble, 0, len(c.bubbles))
	for _, b := range c.bubbles {
		out = append(out, *b)
	}
	slices.SortFunc(out, func(a, b mBubble) int { return a.N - b.N })
	return out
}

// wait ждёт условия; оно проверяется под mu.
func (c *tc) wait(what string, cond func() bool) {
	c.t.Helper()
	for deadline := time.Now().Add(waitLimit); time.Now().Before(deadline); time.Sleep(time.Millisecond) {
		c.mu.Lock()
		ok := cond()
		c.mu.Unlock()
		if ok {
			return
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.t.Fatalf("не дождались: %s (закрыт: %d, отказы: %v)", what, c.closed, c.rejects)
}

func (c *tc) waitClosed(code websocket.StatusCode) {
	c.t.Helper()
	c.wait(fmt.Sprintf("закрытие %d", code), func() bool { return c.closed != 0 })
	if c.closed != code {
		c.t.Fatalf("код закрытия %d, нужен %d", c.closed, code)
	}
}

func (c *tc) waitReject(want string) {
	c.t.Helper()
	c.wait("отказ "+want, func() bool { return len(c.rejects) > 0 })
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.rejects[0] != want {
		c.t.Fatalf("отказ %s, нужен %s", c.rejects[0], want)
	}
	c.rejects = c.rejects[1:]
}

func (c *tc) list() []mStroke {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]mStroke, 0, len(c.strokes))
	for _, s := range c.strokes {
		cp := *s
		cp.Pts, cp.W = slices.Clone(s.Pts), slices.Clone(s.W)
		out = append(out, cp)
	}
	slices.SortFunc(out, func(a, b mStroke) int { return a.N - b.N })
	return out
}

func (c *tc) sendRaw(typ websocket.MessageType, b []byte) error {
	ctx, cancel := context.WithTimeout(context.Background(), waitLimit)
	defer cancel()
	return c.ws.Write(ctx, typ, b)
}

func (c *tc) send(v any) {
	c.t.Helper()
	if err := c.sendRaw(websocket.MessageText, encode(v)); err != nil {
		c.t.Errorf("отправка: %v", err)
	}
}

func (c *tc) begin(id string, pts ...float64) {
	c.t.Helper()
	c.send(map[string]any{"t": "begin", "id": id, "tool": "pen", "color": 0xff7a2f, "size": 1, "pts": pts, "w": widthsOf(pts)})
}

func (c *tc) append(id string, from int, pts ...float64) {
	c.t.Helper()
	c.send(map[string]any{"t": "append", "id": id, "from": from, "pts": pts, "w": widthsOf(pts)})
}

// bubble ставит бабл и ждёт подтверждения.
func (c *tc) bubble(id, text string) {
	c.t.Helper()
	c.send(map[string]any{"t": "bubble", "id": id, "kind": "speech", "at": []float64{400, 300}, "box": []float64{120, 80}, "tail": []float64{-60.5, 90}, "text": text})
	c.wait("бабл", func() bool { return c.bubbles[id] != nil })
}

func (c *tc) text(id, text string) {
	c.t.Helper()
	c.send(map[string]any{"t": "text", "id": id, "text": text, "box": []float64{200, 100}})
}

func (c *tc) op(t, id string) {
	c.t.Helper()
	c.send(map[string]any{"t": t, "id": id})
}

// draw рисует законченный штрих и ждёт подтверждения.
func (c *tc) draw(id string, pts ...float64) {
	c.t.Helper()
	c.begin(id, pts...)
	c.op("end", id)
	c.wait("подтверждение штриха", func() bool { return c.strokes[id] != nil && c.strokes[id].Done })
}

// hex делает предсказуемый id или key.
func hex(n int) string { return fmt.Sprintf("%032x", n) }

// line — n точек, разных для разных seed.
func line(seed, n int) []float64 {
	pts := make([]float64, 0, n*2)
	for i := range n {
		pts = append(pts, float64((seed*131+i*37)%16000)/10, float64((seed*17+i*53)%10000)/10)
	}
	return pts
}

// widthsOf — толщина, которую легко проверить: она зависит только от точки.
func widthsOf(pts []float64) []int {
	w := make([]int, len(pts)/2)
	for i := range w {
		w[i] = int(pts[i*2]) % (maxWidth + 1)
	}
	return w
}

func mustEqual(t *testing.T, what string, got, want any) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("%s:\n получили %.600s\n нужно    %.600s", what, fmt.Sprint(got), fmt.Sprint(want))
	}
}

// converge ждёт, пока клиенты дойдут до последнего seq, и сравнивает списки.
func (e *env) converge(code string, clients ...*tc) {
	e.t.Helper()
	got := make(chan int, 1)
	r := e.s.room(code)
	if r == nil || !r.do(func() { got <- r.seq }) {
		e.t.Fatal("комнаты нет")
	}
	seq := <-got
	want, bubbles := e.serverStrokes(code), e.serverBubbles(code)
	for i, c := range clients {
		c.wait("последний seq", func() bool { return c.seq >= seq })
		mustEqual(e.t, fmt.Sprintf("список клиента %d", i), c.list(), want)
		mustEqual(e.t, fmt.Sprintf("баблы клиента %d", i), c.bubbleList(), bubbles)
	}
}
